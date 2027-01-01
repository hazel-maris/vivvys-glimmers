// Replaces supabase-js in local browser tests: the few calls the app makes,
// answered by tests/aws/server.mjs.
(() => {
  const post = async (path, body) => {
    const session = JSON.parse(localStorage.getItem("stub-session") || "null");
    const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json", authorization: session ? `Bearer ${session.access_token}` : "" }, body: JSON.stringify(body) });
    return r.json();
  };
  const user = () => JSON.parse(localStorage.getItem("stub-session") || "null")?.user || null;
  function from(table) {
    const q = { table, op: "select", filters: [], orders: [] };
    const api = {
      select(columns) { if (q.op === "select") q.columns = columns; return api; },
      insert(row) { q.op = "insert"; q.row = row; return api; },
      update(row) { q.op = "update"; q.row = row; return api; },
      delete() { q.op = "delete"; return api; },
      eq(c, v) { q.filters.push([c, [v]]); return api; },
      in(c, v) { q.filters.push([c, v]); return api; },
      order(c, o) { q.orders.push([c, o?.ascending !== false]); return api; },
      range(a, b) { q.range = [a, b]; return api; },
      limit(n) { q.range = [0, n - 1]; return api; },
      single() { q.single = true; return api; }, maybeSingle() { q.single = true; return api; },
      then(ok, no) { return post("/sb/query", q).then(ok, no); }
    };
    return api;
  }
  window.supabase = { createClient: () => ({
    from, rpc: async () => ({ data: null, error: null }),
    storage: { from: () => ({
      createSignedUrls: async paths => ({ data: paths.map(path => ({ path, signedUrl: `${location.origin}/sb/file/${path}` })), error: null }),
      upload: async path => { await post("/sb/note", { upload: path }); return { error: null }; },
      remove: async () => ({ error: null })
    }) },
    auth: {
      getUser: async () => ({ data: { user: user() }, error: null }),
      getSession: async () => ({ data: { session: JSON.parse(localStorage.getItem("stub-session") || "null") } }),
      refreshSession: async () => {
        const s = await post("/sb/refresh", {});
        localStorage.setItem("stub-session", JSON.stringify(s));
        return { data: { session: s } };
      },
      signInWithPassword: async ({ email }) => {
        const s = await post("/sb/sign-in", { email });
        if (!s.user) return { data: {}, error: { message: "Invalid login credentials" } };
        localStorage.setItem("stub-session", JSON.stringify(s));
        return { data: s, error: null };
      },
      signOut: async () => { localStorage.removeItem("stub-session"); return { error: null }; },
      onAuthStateChange: () => {}
    }
  }) };
})();
