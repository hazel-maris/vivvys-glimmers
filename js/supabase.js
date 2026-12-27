// ============================================================
// SUPABASE CLIENT
// supabase-js is loaded as a classic script before this module runs.
// ============================================================

import { SUPABASE_URL, SUPABASE_KEY } from "./config.js";

if (!window.supabase?.createClient) {
  throw new Error("Supabase didn't load. Check the internet connection and reload.");
}

export const db = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

export async function getCurrentUser() {
  const { data, error } = await db.auth.getUser();
  if (error || !data.user) return null;
  return data.user;
}
