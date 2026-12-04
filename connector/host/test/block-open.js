// Test double for a cache open that never returns (#1691). The parent must kill this process.
// fs.promises.readFile uses the child's libuv pool, the same __open the production sample was stuck in.
// A fifo opened for reading blocks until a writer appears; this script never opens one.
import fs from "node:fs";

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const { file } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
await fs.promises.readFile(file);
