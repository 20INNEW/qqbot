/**
 * One signed S3 PUT (AWS Signature Version 4, path style, UNSIGNED-PAYLOAD) with WebCrypto, for the group message
 * archive's images on the VPS MinIO. No dependencies, so it runs in a Worker.
 */
export interface S3Target {
  /** e.g. https://media.<host>; the bucket goes in the path. */
  endpoint: string;
  bucket: string;
  accessKey: string;
  secretKey: string;
  region?: string;
}

const encoder = new TextEncoder();
const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, "0")).join("");
const sha256Hex = async (text: string) => hex(await crypto.subtle.digest("SHA-256", encoder.encode(text)));

async function hmac(key: ArrayBuffer | Uint8Array<ArrayBuffer>, text: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", k, encoder.encode(text));
}

/** Each path segment percent-encoded the way SigV4 wants (RFC 3986 unreserved characters kept). */
const encodePath = (path: string) => path.split("/").map(part => encodeURIComponent(part).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)).join("/");

/** The request for PUT `key` with `headers` signed; `now` only for tests. */
export async function signedPut(target: S3Target, key: string, body: BodyInit, contentType: string, now = new Date()): Promise<{ url: string; init: RequestInit }> {
  const region = target.region ?? "us-east-1";
  const base = new URL(target.endpoint);
  const path = encodePath(`/${target.bucket}/${key}`);
  const amzDate = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const day = amzDate.slice(0, 8);
  const headers: Record<string, string> = {
    "content-type": contentType,
    host: base.host,
    "x-amz-content-sha256": "UNSIGNED-PAYLOAD",
    "x-amz-date": amzDate,
  };
  const names = Object.keys(headers).sort();
  const canonical = ["PUT", path, "", ...names.map(n => `${n}:${headers[n]}`), "", names.join(";"), "UNSIGNED-PAYLOAD"].join("\n");
  const scope = `${day}/${region}/s3/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, await sha256Hex(canonical)].join("\n");
  let key0: ArrayBuffer = await hmac(encoder.encode(`AWS4${target.secretKey}`), day);
  for (const part of [region, "s3", "aws4_request"]) key0 = await hmac(key0, part);
  const signature = hex(await hmac(key0, toSign));
  const { host: _host, ...sent } = headers;
  return {
    url: `${base.origin}${path}`,
    init: {
      method: "PUT",
      headers: { ...sent, authorization: `AWS4-HMAC-SHA256 Credential=${target.accessKey}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}` },
      body,
    },
  };
}
