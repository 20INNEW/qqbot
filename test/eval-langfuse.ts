/**
 * eval/langfuse.ts and eval/langfuse-pull.ts: Basic Auth, cursor paging, the v2 filter
 * parameter, v3 scores with their subject, a trace's spans root first, and a voted trace pulled into one JSONL line.
 * Synthetic ids only; fetch is faked.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { LangfuseReader, json, langfuseFromEnv, type Observation } from "../eval/langfuse.js";
import { feedback, pulled } from "../eval/langfuse-pull.js";

const AUTH = { baseUrl: "https://langfuse.test", publicKey: "pk-lf-1", secretKey: "sk-lf-1" };
const span = (over: Partial<Observation>): Observation => ({ id: "s", traceId: "t1", parentObservationId: "r", type: "SPAN", name: "x", startTime: "2026-11-30T01:00:00.000Z", endTime: "2026-11-30T01:00:01.000Z", ...over });

function fake(routes: (url: URL) => unknown) {
  const urls: URL[] = [];
  const fetchImpl = (async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = new URL(String(input));
    urls.push(url);
    assert.equal(new Headers(init?.headers).get("authorization"), `Basic ${btoa("pk-lf-1:sk-lf-1")}`);
    const body = routes(url);
    return body instanceof Response ? body : Response.json(body);
  }) as typeof fetch;
  return { urls, reader: new LangfuseReader(AUTH, { fetch: fetchImpl }) };
}

test("langfuseFromEnv reads the SDK variables and refuses to run without them", () => {
  assert.deepEqual(langfuseFromEnv({ LANGFUSE_BASE_URL: "https://langfuse.test/", LANGFUSE_PUBLIC_KEY: "pk-lf-1", LANGFUSE_SECRET_KEY: "sk-lf-1" }), AUTH);
  assert.throws(() => langfuseFromEnv({ LANGFUSE_BASE_URL: "https://langfuse.test" }), /LANGFUSE_PUBLIC_KEY/);
});

test("observations follow the cursor and send the filter as JSON; errors carry the status", async () => {
  const { urls, reader } = fake(url => url.searchParams.get("cursor") === "c2"
    ? { data: [span({ id: "b" })], meta: {} }
    : { data: [span({ id: "a" })], meta: { cursor: "c2" } });
  const got: string[] = [];
  for await (const o of reader.observations({ name: "save_correction", type: "TOOL" }, [{ type: "arrayOptions", column: "tags", operator: "none of", value: ["backfill"] }])) got.push(o.id);
  assert.deepEqual(got, ["a", "b"]);
  assert.equal(urls[0]!.pathname, "/api/public/v2/observations");
  assert.equal(urls[0]!.searchParams.get("name"), "save_correction");
  assert.deepEqual(JSON.parse(urls[0]!.searchParams.get("filter")!), [{ type: "arrayOptions", column: "tags", operator: "none of", value: ["backfill"] }]);
  assert.equal(urls[1]!.searchParams.get("cursor"), "c2");

  const failing = fake(() => new Response("events_only", { status: 404 })).reader;
  await assert.rejects(failing.get("traces"), /GET \/api\/public\/traces 404: events_only/);
});

test("trace() returns every span with all fields, the root first; scores always ask for subject and details", async () => {
  const { urls, reader } = fake(url => url.pathname.endsWith("v3/scores")
    ? { data: [], meta: {} }
    : { data: [span({ id: "g", type: "GENERATION", startTime: "2026-11-30T01:00:02.000Z" }), span({ id: "r", isRootObservation: true, parentObservationId: null, startTime: "2026-11-30T01:00:00.500Z" })], meta: {} });
  assert.deepEqual((await reader.trace("t1")).map(s => s.id), ["r", "g"]);
  assert.match(urls[0]!.searchParams.get("fields")!, /io/);
  for await (const _ of reader.scores({ name: "user_feedback", fields: "annotation" })) { /* none */ }
  assert.deepEqual(urls[1]!.searchParams.get("fields")!.split(",").sort(), ["annotation", "details", "subject"]);
});

test("feedback: each voted trace once, with its votes in time order, root input/output parsed, generations and tools", async () => {
  const { reader } = fake(url => {
    if (url.pathname.endsWith("v3/scores")) return { data: [
      { id: "s2", name: "user_feedback", value: "down", dataType: "CATEGORICAL", source: "API", timestamp: "2026-11-30T02:00:00.000Z", environment: "production", comment: "wrong", subject: { kind: "trace", id: "t1" } },
      { id: "s1", name: "user_feedback", value: "up", dataType: "CATEGORICAL", source: "API", timestamp: "2026-11-30T01:30:00.000Z", environment: "production", subject: { kind: "trace", id: "t1" } },
    ], meta: {} };
    return { data: [
      span({ id: "r", isRootObservation: true, parentObservationId: null, type: "AGENT", name: "group-turn", traceName: "group-turn", sessionId: "20002:2026-11-30", userId: "40004", input: JSON.stringify({ question: "问" }), output: JSON.stringify({ answer: "答" }) }),
      span({ id: "g", type: "GENERATION", name: "deepseek-flash", model: "deepseek-flash", input: "{\"messages\":[]}", output: "{\"role\":\"assistant\"}", usageDetails: { input: 5 }, totalCost: 0.001 }),
      span({ id: "u", type: "TOOL", name: "web_search", input: "{\"query\":\"q\"}", output: "not json" }),
    ], meta: {} };
  });
  const lines = [];
  for await (const line of feedback(reader)) lines.push(line);
  assert.equal(lines.length, 1);
  const [line] = lines;
  assert.deepEqual(line!.votes.map(v => v.value), ["up", "down"]);
  assert.deepEqual([line!.traceName, line!.sessionId, line!.userId], ["group-turn", "20002:2026-11-30", "40004"]);
  assert.deepEqual(line!.input, { question: "问" });
  assert.deepEqual(line!.generations[0], { name: "deepseek-flash", model: "deepseek-flash", input: { messages: [] }, output: { role: "assistant" }, usage: { input: 5 }, cost: 0.001, latency: undefined });
  assert.deepEqual(line!.tools[0]!.output, "not json");
  assert.equal(json(null), null);
  assert.deepEqual(pulled([span({ id: "only" })], []).generations, []);
});
