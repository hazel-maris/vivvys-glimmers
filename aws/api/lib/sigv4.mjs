// ============================================================
// PRESIGNED S3 LINKS (AWS Signature Version 4, query string form)
// Written out here so that every upload rule (exact key, size,
// checksum, type, never overwrite) is part of the signature, and can
// be unit tested against AWS's published example.
// ============================================================

import { createHash, createHmac } from "node:crypto";

const encode = text => encodeURIComponent(text)
  .replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const hmac = (key, text) => createHmac("sha256", key).update(text).digest();
const hex = text => createHash("sha256").update(text).digest("hex");

export function presign({
  method, host, key, region, credentials, expires, headers = {}, query = {}, now = new Date()
}) {
  const stamp = now.toISOString().replace(/[-:]|\.\d{3}/g, "");
  const day = stamp.slice(0, 8);
  const scope = `${day}/${region}/s3/aws4_request`;
  const signed = Object.entries({ ...headers, host })
    .map(([name, value]) => [name.toLowerCase(), String(value).trim().replace(/\s+/g, " ")])
    .sort(([a], [b]) => (a < b ? -1 : 1));
  const signedNames = signed.map(([name]) => name).join(";");

  const params = {
    ...query,
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${credentials.accessKeyId}/${scope}`,
    "X-Amz-Date": stamp,
    "X-Amz-Expires": String(expires),
    "X-Amz-SignedHeaders": signedNames,
    ...(credentials.sessionToken ? { "X-Amz-Security-Token": credentials.sessionToken } : {})
  };
  const queryString = Object.entries(params)
    .map(([name, value]) => [encode(name), encode(value)])
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(pair => pair.join("=")).join("&");
  const path = `/${key.split("/").map(encode).join("/")}`;

  const canonical = [
    method, path, queryString,
    ...signed.map(([name, value]) => `${name}:${value}`), "",
    signedNames, "UNSIGNED-PAYLOAD"
  ].join("\n");
  const toSign = ["AWS4-HMAC-SHA256", stamp, scope, hex(canonical)].join("\n");
  const signingKey = ["s3", "aws4_request"].reduce(hmac,
    hmac(hmac(`AWS4${credentials.secretAccessKey}`, day), region));
  const signature = createHmac("sha256", signingKey).update(toSign).digest("hex");
  return `https://${host}${path}?${queryString}&X-Amz-Signature=${signature}`;
}
