// Bearer check for the connector Worker. /connect, /stats and /media share it.
// Compare every configured key; the loop does not stop at the first match.

const sha256 = async (s) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, "0")).join("");

async function sameSecret(given, expected) {
  const [a, b] = await Promise.all([sha256(given), sha256(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export const validKeys = (env) => [env.CONNECTOR_KEY, env.CONNECTOR_KEY_NEXT].filter((k) => typeof k === "string" && k.length >= 32);

export async function authorized(request, keys) {
  const header = request.headers.get("authorization") || "";
  if (!header.startsWith("Bearer ")) return false;
  const given = header.slice(7);
  let ok = false;
  for (const key of keys) ok = (await sameSecret(given, key)) || ok;
  return ok;
}
