/**
 * Every group message (asked or not) and every sent answer becomes
 * an OTLP log for the VPS archive, stored images are copied to the VPS MinIO with a SigV4-signed PUT, images in a
 * model request reach Langfuse as media, and an all-zero cost is left for Langfuse to price. Synthetic ids only.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { callSpans, type CallTrace } from "../src/observability/llm-trace.js";
import { TraceExporter, flushTraces, traceConfig } from "../src/observability/exporter.js";
import { otlpLogs } from "../src/observability/otlp.js";
import { signedPut } from "../src/observability/s3.js";
import { botRecord, eventImages, eventRecord, plainText, sniffImage, type ArchiveSink } from "../src/group-agent/message-archive.js";
import { GroupAgent } from "../src/group-agent/object.js";
import type { LogRecord } from "../src/observability/otlp.js";

const AT = Date.parse("2026-11-30T01:00:00.000Z");
const SHA = "ab".repeat(32);
const ENV = {
  OTLP_ENDPOINT: "https://collector.test/otlp", OTLP_TOKEN: "t0k3n", TRACE_ENVIRONMENT: "dev",
  LANGFUSE_BASE_URL: "https://langfuse.test", LANGFUSE_PUBLIC_KEY: "pk-lf-1", LANGFUSE_SECRET_KEY: "sk-lf-1",
  ARCHIVE_S3_ENDPOINT: "https://media.test", ARCHIVE_S3_ACCESS_KEY: "archive-key", ARCHIVE_S3_SECRET_KEY: "archive-secret",
};
const event = {
  post_type: "message", message_type: "group", group_id: 20002, user_id: 40004, self_id: 10001, message_id: 777, time: 1764464400,
  sender: { card: "小明", nickname: "xm", role: "member" },
  message: [
    { type: "reply", data: { id: "555" } },
    { type: "at", data: { qq: 10001 } },
    { type: "text", data: { text: " 看看这张图" } },
    { type: "image", data: { file: "abc.jpg", r2Key: "group-images/20002/" + SHA, sha256: SHA.toUpperCase(), size: 12 } },
    { type: "image", data: { file: "nokey.jpg", r2Error: "too_large" } },
  ],
};

const unzip = async (body: unknown) => JSON.parse(await new Response(new Blob([body as ArrayBuffer]).stream().pipeThrough(new DecompressionStream("gzip"))).text());
const attrs = (list: { key: string; value: Record<string, unknown> }[]) => Object.fromEntries(list.map(a => [a.key, Object.values(a.value)[0]]));

test("archive records: the raw event with every segment, its text, reply ids and stored images; the bot's answer; nothing for other events", () => {
  assert.equal(plainText(event.message), "[reply][@10001] 看看这张图[image][image]");
  assert.deepEqual(eventImages(event), [{ sha256: SHA, r2Key: "group-images/20002/" + SHA, size: 12, file: "abc.jpg" }]);
  const record = eventRecord(event, AT)!;
  assert.equal(record.time, AT);
  assert.equal(record.body, "[reply][@10001] 看看这张图[image][image]");
  assert.equal(record.attributes["qqbot.role"], "user");
  assert.equal(record.attributes["qqbot.group"], "20002");
  assert.equal(record.attributes["qqbot.user"], "40004");
  assert.equal(record.attributes["qqbot.nick"], "小明");
  assert.equal(record.attributes["qqbot.message_id"], "777");
  assert.deepEqual(record.attributes["qqbot.reply_to"], ["555"]);
  assert.deepEqual(JSON.parse(String(record.attributes["qqbot.event"])), event);
  assert.equal(eventRecord({ ...event, user_id: 10001 }, AT)!.attributes["qqbot.role"], "self");
  assert.equal(eventRecord({ post_type: "notice", notice_type: "group_recall" }, AT), undefined);
  assert.equal(eventRecord({ ...event, message_type: "private" }, AT), undefined);

  const bot = botRecord({ t: "2026-11-30T01:00:05.000Z", kind: "group", role: "bot", groupId: 20002, userId: 40004, nick: "bot", text: "答案", turnId: "777", outcome: "answer" } as never, "sent");
  assert.equal(bot.body, "答案");
  assert.deepEqual([bot.attributes["qqbot.role"], bot.attributes["qqbot.reply_to"], bot.attributes["qqbot.delivery"]], ["bot", ["777"], "sent"]);

  const logs = otlpLogs({ "service.name": "svc" }, [record]);
  const log = logs.resourceLogs[0]!.scopeLogs[0]!.logRecords[0]!;
  assert.equal(log.timeUnixNano, String(BigInt(AT) * 1_000_000n));
  assert.equal(log.body.stringValue, record.body);
});

test("sniffImage knows JPEG, PNG, GIF and WebP by their first bytes", () => {
  const of = (bytes: number[]) => sniffImage(new Uint8Array([...bytes, ...new Array(12).fill(0)]).buffer);
  assert.equal(of([0xff, 0xd8, 0xff]), "image/jpeg");
  assert.equal(of([0x89, 0x50, 0x4e, 0x47]), "image/png");
  assert.equal(of([0x47, 0x49, 0x46, 0x38]), "image/gif");
  assert.equal(of([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]), "image/webp");
  assert.equal(of([1, 2, 3]), undefined);
});

test("signedPut: path-style URL, UNSIGNED-PAYLOAD and a SigV4 authorization (AWS's documented example key derivation)", async () => {
  const { url, init } = await signedPut({ endpoint: "https://media.test", bucket: "qqbot-archive", accessKey: "AKID", secretKey: "SECRET" }, `images/${SHA}`, "x", "image/png", new Date("2026-11-30T01:02:03.000Z"));
  assert.equal(url, `https://media.test/qqbot-archive/images/${SHA}`);
  const headers = new Headers(init.headers);
  assert.equal(headers.get("x-amz-date"), "20261130T010203Z");
  assert.equal(headers.get("x-amz-content-sha256"), "UNSIGNED-PAYLOAD");
  assert.match(headers.get("authorization")!, /^AWS4-HMAC-SHA256 Credential=AKID\/20261130\/us-east-1\/s3\/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/);
  // Deterministic for the same input and time.
  const again = await signedPut({ endpoint: "https://media.test", bucket: "qqbot-archive", accessKey: "AKID", secretKey: "SECRET" }, `images/${SHA}`, "x", "image/png", new Date("2026-11-30T01:02:03.000Z"));
  assert.equal(new Headers(again.init.headers).get("authorization"), headers.get("authorization"));
});

test("the exporter: archive logs go to <endpoint>/v1/logs; an image is PUT once per object to the archive bucket; failures only log", async () => {
  const requests: { url: string; init: RequestInit }[] = [];
  const statuses: number[] = [];
  const logs: string[] = [];
  const exporter = new TraceExporter(traceConfig(ENV, "svc")!, {
    fetch: async (url, init) => { requests.push({ url: String(url), init: init! }); return new Response(null, { status: statuses.shift() ?? 200 }); },
    sleep: async () => {},
    log: event => { logs.push(event); },
  });
  await exporter.logs([eventRecord(event, AT)!]);
  assert.equal(requests[0]!.url, "https://collector.test/otlp/v1/logs");
  assert.equal(new Headers(requests[0]!.init.headers).get("authorization"), "Bearer t0k3n");
  const body = await unzip(requests[0]!.init.body);
  assert.equal(attrs(body.resourceLogs[0].scopeLogs[0].logRecords[0].attributes)["qqbot.group"], "20002");

  let reads = 0;
  const read = async () => { reads++; return { data: new Uint8Array([0xff, 0xd8, 1]).buffer, type: "image/jpeg" }; };
  void exporter.archiveImage(SHA, read);
  void exporter.archiveImage(SHA, read);
  await flushTraces();
  assert.equal(reads, 1);
  const put = requests[1]!;
  assert.equal(put.url, `https://media.test/qqbot-archive/images/${SHA}`);
  assert.equal(put.init.method, "PUT");
  assert.equal(new Headers(put.init.headers).get("content-type"), "image/jpeg");
  assert.match(new Headers(put.init.headers).get("authorization")!, /Credential=archive-key\//);

  statuses.push(403);
  await exporter.archiveImage("cd".repeat(32), read);
  assert.deepEqual(logs, ["archive_image_failed"]);
  assert.equal(await exporter.archiveImage("not-a-hash", read), undefined);

  const bare = new TraceExporter(traceConfig({ OTLP_ENDPOINT: ENV.OTLP_ENDPOINT, OTLP_TOKEN: "t" }, "svc")!, { fetch: async () => { throw new Error("no fetch expected"); } });
  await bare.archiveImage(SHA, read);
});

test("images in a model request reach Langfuse as media and the request shows the reference; an all-zero cost is left out", async () => {
  const png = btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 1, 2, 3));
  const requests: { url: string; init: RequestInit }[] = [];
  const exporter = new TraceExporter(traceConfig(ENV, "svc")!, {
    fetch: async (url, init) => {
      requests.push({ url: String(url), init: init! });
      if (String(url).endsWith("/api/public/media")) return Response.json({ uploadUrl: "https://media.test/langfuse/media/x?sig=1", mediaId: "m-1" });
      return new Response(null, { status: 200 });
    },
    sleep: async () => {},
  });
  const user = { role: "user", content: [{ type: "text", text: "看图" }, { type: "image", data: png, mimeType: "image/png" }], timestamp: AT };
  const reply = { role: "assistant", content: [{ type: "text", text: "是一张图" }], timestamp: AT + 10, usage: { input: 5, output: 3, cacheRead: 0, cacheWrite: 0, totalTokens: 8, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  const call: CallTrace = { kind: "group-turn", key: "20002:777", start: AT, end: AT + 20, input: {}, output: {}, system: "sys", attempts: [{ provider: "p", id: "m", called: true, messages: [user, user, reply] }] as never };
  await exporter.call(call);
  const media = requests.filter(r => r.url.startsWith("https://langfuse.test/api/public/media"));
  assert.equal(media.length, 2, "one create and one PATCH for the one distinct image");
  const created = JSON.parse(String(media[0]!.init.body));
  assert.equal(created.contentType, "image/png");
  assert.equal(created.contentLength, 7);
  assert.equal(created.field, "input");
  const put = requests.find(r => r.url.startsWith("https://media.test/langfuse/"))!;
  assert.equal(new Headers(put.init.headers).get("x-amz-checksum-sha256"), created.sha256Hash);
  assert.equal(media[1]!.init.method, "PATCH");
  const otlp = await unzip(requests.find(r => r.url.endsWith("/v1/traces"))!.init.body);
  const generation = otlp.resourceSpans[0].scopeSpans[0].spans.find((s: { attributes: { key: string }[] }) => s.attributes.some(a => a.key === "langfuse.observation.usage_details"));
  const a = attrs(generation.attributes);
  assert.match(String(a["langfuse.observation.input"]), /@@@langfuseMedia:type=image\/png\|id=m-1\|source=bytes@@@/);
  assert.doesNotMatch(String(a["langfuse.observation.input"]), new RegExp(png.replace(/[+/=]/g, "\\$&")));
  assert.equal(a["langfuse.observation.cost_details"], undefined);

  // Without Langfuse's API the image keeps its type-and-size note.
  const spans = await callSpans(call, { environment: "dev" });
  const plain = spans.find(s => s.attributes["langfuse.observation.usage_details"])!;
  assert.match(String(plain.attributes["langfuse.observation.input"]), /\[image image\/png, 7 bytes\]/);
});

test("/ingest archives every group message, asked or not, and copies its stored images from R2 before they expire", async () => {
  const records: LogRecord[] = [];
  const images: { sha256: string; data?: { data: ArrayBuffer; type?: string } }[] = [];
  const archive: ArchiveSink = {
    logs: async list => { records.push(...list); },
    archiveImage: async (sha256, read) => { images.push({ sha256, data: await read() }); },
  };
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8]);
  const media = { get: async (key: string) => key === "group-images/20002/" + SHA ? { arrayBuffer: async () => jpeg.buffer.slice(0) } : null };
  const object = new GroupAgent({}, { MEDIA_BUCKET: media } as never, { archive, log: () => {} });
  const plain = { ...event, message_id: 778, message: [{ type: "text", data: { text: "普通聊天，没有 @" } }] };
  await object.fetch(new Request("https://group-agent/ingest", { method: "POST", body: JSON.stringify({ receivedAt: AT, event }) }));
  await object.fetch(new Request("https://group-agent/ingest", { method: "POST", body: JSON.stringify({ receivedAt: AT + 1, event: plain }) }));
  await object.fetch(new Request("https://group-agent/ingest", { method: "POST", body: JSON.stringify({ receivedAt: AT + 2, event: { post_type: "notice" } }) }));
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(records.map(r => [r.attributes["qqbot.message_id"], r.body]), [["777", "[reply][@10001] 看看这张图[image][image]"], ["778", "普通聊天，没有 @"]]);
  assert.equal(images.length, 1);
  assert.equal(images[0]!.sha256, SHA);
  assert.equal(images[0]!.data!.type, "image/jpeg");
  assert.equal(images[0]!.data!.data.byteLength, jpeg.byteLength);
});

test("without the attempt clock the last reply ends at the turn's end, and a trace can carry its own name", async () => {
  const user = { role: "user", content: "问", timestamp: AT };
  const reply = { role: "assistant", content: [{ type: "text", text: "答" }], timestamp: AT + 100 };
  const spans = await callSpans({ kind: "group-turn", name: "group-turn-history", key: "1:2", start: AT, end: AT + 5_000, input: {}, output: {}, system: "", attempts: [{ provider: "p", id: "m", called: true, messages: [user, reply] }] as never }, { environment: "dev" });
  const generation = spans.find(s => s.attributes["langfuse.observation.type"] === "generation")!;
  assert.deepEqual([generation.start, generation.end], [AT + 100, AT + 5_000]);
  assert.equal(spans[0]!.name, "group-turn-history");
  assert.equal(spans[0]!.attributes["langfuse.trace.name"], "group-turn-history");
});
