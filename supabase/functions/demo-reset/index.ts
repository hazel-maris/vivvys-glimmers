// demo-reset — runs every night (pg_cron -> pg_net, see
// supabase/demo/schedule-nightly-reset.sql).
//   1. Removes photo files that visitors uploaded to the demo account.
//      The starter files in <demo id>/seed/ stay.
//   2. Calls public.demo_reset_rows(), which clears the demo account's
//      glimmers, photos and videos and puts the starter data back.
// It touches only accounts whose app_metadata has "demo": true.
// Callers must send the shared secret in the x-demo-reset-secret header.
// The secret lives only in the database (Vault), which checks it through
// public.demo_reset_secret_ok().

import { createClient } from "npm:@supabase/supabase-js@2";

const BUCKET = "vivvy-photos";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "Use POST." }, 405);

  const given = req.headers.get("x-demo-reset-secret") ?? "";
  if (given.length < 32 || given.length > 256) {
    return json({ error: "Forbidden." }, 403);
  }

  const db = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );

  const { data: allowed, error: checkError } = await db.rpc("demo_reset_secret_ok", { given });
  if (checkError || allowed !== true) {
    return json({ error: "Forbidden." }, 403);
  }

  const { data: files, error: listError } = await db.rpc("demo_uploaded_files");
  if (listError) {
    console.error("Couldn't list demo uploads:", listError.message);
    return json({ error: "Couldn't list demo uploads." }, 500);
  }

  const names = (files ?? []).map((f: { name: string }) => f.name);
  let removed = 0;
  for (let i = 0; i < names.length; i += 100) {
    const batch = names.slice(i, i + 100);
    const { data, error } = await db.storage.from(BUCKET).remove(batch);
    if (error) {
      console.error("Couldn't remove demo uploads:", error.message);
      return json({ error: "Couldn't remove demo uploads.", removed }, 500);
    }
    removed += data?.length ?? 0;
  }

  const { data: accounts, error: resetError } = await db.rpc("demo_reset_rows");
  if (resetError) {
    console.error("Couldn't reset demo rows:", resetError.message);
    return json({ error: "Couldn't reset demo data.", removed }, 500);
  }

  console.log(`Demo reset: ${accounts} account(s), ${removed} uploaded file(s) removed.`);
  return json({ accounts, removed });
});
