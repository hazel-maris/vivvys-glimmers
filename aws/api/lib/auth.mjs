// ============================================================
// WHO IS CALLING? — the only file that knows about Supabase Auth.
// Swap this file to change identity provider: everything else just
// receives { owner, demo, token }.
//
// API Gateway's built-in JWT authorizer only supports RSA keys, and
// Supabase may sign with ES256, so tokens are checked here.
// ============================================================

import { createPublicKey, verify as verifySignature } from "node:crypto";
import { HttpError, UUID } from "./http.mjs";

const denied = reason => new HttpError(401, "unauthorized", "Please sign in again.", { reason });
const JWKS_MS = 10 * 60 * 1000;      // Supabase's own edge cache time
const JWKS_RETRY_MS = 30 * 1000;     // at most one early refetch per 30 s
const CLOCK_SKEW_S = 30;

const decode = part => {
  try { return JSON.parse(Buffer.from(part, "base64url").toString("utf8")); } catch { throw denied("malformed"); }
};

export function createAuth({ supabaseUrl, supabaseKey, fetch = globalThis.fetch, now = Date.now }) {
  const issuer = `${supabaseUrl}/auth/v1`;
  let jwks = { keys: [], at: -Infinity };

  async function loadKeys() {
    const response = await fetch(`${issuer}/.well-known/jwks.json`);
    if (!response.ok) throw new HttpError(503, "auth_unavailable", "Couldn't check your sign-in. Please try again.");
    jwks = { keys: (await response.json()).keys || [], at: now() };
  }

  async function findKey(kid, alg) {
    const match = () => jwks.keys.find(key => key.kid === kid && (!key.alg || key.alg === alg));
    if (now() - jwks.at > JWKS_MS) await loadKeys();
    // An unknown key may be a fresh rotation: look again, but not on every request.
    if (!match() && now() - jwks.at > JWKS_RETRY_MS) await loadKeys();
    return match();
  }

  async function checkSignature(header, signed, signature, token) {
    if (header.alg === "ES256" || header.alg === "RS256") {
      const jwk = await findKey(header.kid, header.alg);
      if (!jwk || jwk.kty !== (header.alg === "ES256" ? "EC" : "RSA")) throw denied("unknown_key");
      const key = createPublicKey({ key: jwk, format: "jwk" });
      const ok = verifySignature("sha256", Buffer.from(signed),
        header.alg === "ES256" ? { key, dsaEncoding: "ieee-p1363" } : key, signature);
      if (!ok) throw denied("bad_signature");
      return;
    }
    if (header.alg === "HS256") {
      // Legacy shared-secret signing: only Supabase can check it.
      const response = await fetch(`${issuer}/user`, {
        headers: { apikey: supabaseKey, authorization: `Bearer ${token}` }
      });
      if (response.status >= 500) throw new HttpError(503, "auth_unavailable", "Couldn't check your sign-in. Please try again.");
      if (!response.ok) throw denied("rejected");
      return { user: await response.json() };
    }
    throw denied("algorithm"); // includes "none"
  }

  return async function authenticate(headers) {
    const match = String(headers?.authorization || "").match(/^Bearer ([\w-]+)\.([\w-]+)\.([\w-]+)$/);
    if (!match) throw denied("missing");
    const [, h, p, s] = match;
    const header = decode(h);
    const claims = decode(p);

    // Cheap checks first, so junk never causes a network call.
    const seconds = now() / 1000;
    const audience = [].concat(claims.aud || []);
    if (claims.iss !== issuer) throw denied("issuer");
    if (!audience.includes("authenticated")) throw denied("audience");
    if (claims.role !== "authenticated") throw denied("role");
    if (claims.is_anonymous === true) throw denied("anonymous");
    if (typeof claims.exp !== "number" || claims.exp < seconds - CLOCK_SKEW_S) throw denied("expired");
    if (typeof claims.nbf === "number" && claims.nbf > seconds + CLOCK_SKEW_S) throw denied("not_yet");
    if (typeof claims.sub !== "string" || !UUID.test(claims.sub)) throw denied("subject");

    const token = `${h}.${p}.${s}`;
    const remote = await checkSignature(header, `${h}.${p}`, Buffer.from(s, "base64url"), token);
    if (remote && remote.user?.id !== claims.sub) throw denied("subject");

    return { owner: claims.sub, demo: claims.app_metadata?.demo === true, token };
  };
}
