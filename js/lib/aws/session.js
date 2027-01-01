// The only AWS-side file that knows how sign-in works. To change
// identity provider, change this file and aws/api/lib/auth.mjs.

import { db } from "../../supabase.js";

export const isDemo = user => user?.app_metadata?.demo === true;

// A current access token; supabase-js renews it when it's about to expire.
export async function accessToken({ renew = false } = {}) {
  const { data } = renew ? await db.auth.refreshSession() : await db.auth.getSession();
  return data?.session?.access_token || null;
}
