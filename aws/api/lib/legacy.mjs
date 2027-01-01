// Older photos stay in Supabase. To accept one into an album, ask
// Supabase for it *as the caller* (their token, row-level security), and
// double-check the owner. No service-role key exists anywhere here.

import { HttpError } from "./http.mjs";

export function createLegacy({ supabaseUrl, supabaseKey, fetch = globalThis.fetch }) {
  return {
    async verify(owner, token, ids) {
      const rows = [];
      for (let i = 0; i < ids.length; i += 100) {
        const url = `${supabaseUrl}/rest/v1/photos?select=id,user_id,photo_metadata(taken_local)` +
          `&user_id=eq.${owner}&id=in.(${ids.slice(i, i + 100).join(",")})`;
        const response = await fetch(url, { headers: { apikey: supabaseKey, authorization: `Bearer ${token}` } });
        // Never read a failure as "the photo is gone".
        if (!response.ok) throw new HttpError(503, "legacy_unavailable", "Couldn't check your older photos. Please try again.");
        rows.push(...await response.json());
      }
      return rows.filter(row => row.user_id === owner && ids.includes(row.id)).map(row => {
        const meta = Array.isArray(row.photo_metadata) ? row.photo_metadata[0] : row.photo_metadata;
        return { id: row.id, taken: meta?.taken_local ? String(meta.taken_local).replace(" ", "T").slice(0, 19) : null };
      });
    }
  };
}
