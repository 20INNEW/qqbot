// Child of createCacheReader (#1691). One JSON request on stdin, one result on stdout, then exit.
// Paths and bytes never go to stderr. The parent SIGKILLs this process if it does not exit in time.
import fs from "node:fs";
import { CacheReadError, readCachedFile } from "./cache-read.js";

function writeOut(buf) {
  let off = 0;
  while (off < buf.length) off += fs.writeSync(1, buf, off, buf.length - off);
}

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);

let header;
try {
  const req = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const bytes = await readCachedFile(req?.cacheRoot, req?.file, req?.maxBytes);
  if (!bytes) header = { ok: false, reason: "cache_bad_path" };
  else {
    writeOut(Buffer.concat([Buffer.from(`${JSON.stringify({ ok: true, size: bytes.length })}\n`), bytes]));
    process.exit(0);
  }
} catch (e) {
  header = { ok: false, reason: e instanceof CacheReadError && typeof e.reason === "string" ? e.reason : "cache_unreadable" };
  if (typeof e?.code === "string") header.code = e.code;
}
writeOut(Buffer.from(`${JSON.stringify(header)}\n`));
process.exit(0);
