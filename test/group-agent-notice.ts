/**
 * #918: when the model fails the group Durable Object answers with the bot's fixed notice
 * (user-notice.ts), once, quoting the question, and does not keep it as an answer.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { Type } from "typebox";
import { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { GroupAgent } from "../src/group-agent/object.js";
import { MemoryGroupSessionStore, type GroupSessionStore } from "../src/group-agent/session-store.js";
import type { HostTool } from "../src/group-agent/loop.js";
import type { DeliveryInput } from "../src/group-agent/deliver.js";
import type { Delivery } from "../src/group-agent/session-store.js";
import { HOST_FALLBACKS, uncertainOperationNotice, userNotice } from "../src/user-notice.js";

const GROUP = "7";

function setup(responses: Parameters<ReturnType<typeof createFauxCore>["setResponses"]>[0], options: { secret?: boolean; tools?: HostTool[]; store?: GroupSessionStore; delivery?: Delivery } = {}) {
  const store = options.store ?? new MemoryGroupSessionStore();
  const sent: DeliveryInput[] = [];
  const pending: Promise<unknown>[] = [];
  const faux = createFauxCore({ models: [{ id: "scripted", contextWindow: 128_000 }] });
  faux.setResponses(responses);
  const agent = new GroupAgent({ waitUntil: p => { pending.push(p); } }, {}, {
    store, streamFn: faux.streamSimple, tools: options.tools ?? [],
    secrets: { get: () => options.secret === false ? undefined : "synthetic-key" },
    deliver: async input => { sent.push(input); return options.delivery ?? "sent"; },
  });
  const ask = async (turnId = "51", question = "活动几点") => {
    const res = await agent.fetch(new Request("https://group-agent/turn", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ groupId: GROUP, turnId, userId: "1001", question, at: "2026-10-19T03:00:00.000Z" }),
    }));
    assert.equal(res.status, 202);
    await Promise.all(pending);
  };
  return { store, sent, ask, faux };
}

test("group notice: primary and every backup fail → one service notice quoting the question, not remembered", async () => {
  const { store, sent, ask } = setup([fauxAssistantMessage(fauxText("")), fauxAssistantMessage(fauxText("")), fauxAssistantMessage(fauxText("")), fauxAssistantMessage(fauxText(""))]);
  await ask();
  assert.deepEqual(sent.map(s => [s.replyTo, s.text]), [["51", userNotice("service")]]);
  const row = await store.find(GROUP, "51");
  assert.equal(row?.answer, "");
  assert.equal(row?.failure, "service");
  assert.deepEqual(await store.load(GROUP, "1001").then(rows => rows.filter(r => r.answer)), []);
});

test("group notice: no model credential → the bot's credential notice", async () => {
  const { sent, ask } = setup([], { secret: false });
  await ask();
  assert.deepEqual(sent.map(s => s.text), [userNotice("authentication")]);
});

test("group notice: the turn throws → the bot's host fallback", async () => {
  const store = new MemoryGroupSessionStore();
  store.load = async () => { throw new Error("D1 unavailable"); };
  const { sent, ask } = setup([fauxAssistantMessage(fauxText("不会用到"))], { store });
  await ask();
  assert.deepEqual(sent.map(s => s.text), [HOST_FALLBACKS[2]]);
});

test("group notice: a write tool ran before the failure → uncertain-operation notice, no replay", async () => {
  const write: HostTool = {
    name: "submit_interview", description: "Submit.", parameters: Type.Object({ text: Type.String() }), effect: "write",
    async execute() { return { content: [{ type: "text", text: "ok" }] }; },
  };
  const { sent, ask } = setup([
    fauxAssistantMessage([fauxToolCall("submit_interview", { text: "x" })], { stopReason: "toolUse" }),
    fauxAssistantMessage(fauxText("")),
    fauxAssistantMessage(fauxText("备用不该被调用")),
  ], { tools: [write] });
  await ask();
  assert.deepEqual(sent.map(s => s.text), [uncertainOperationNotice("service", "write")]);
});

test("group notice: an answer that failed to send gets no extra notice and is not resent", async () => {
  const { sent, ask } = setup([fauxAssistantMessage(fauxText("周五 20:00"))], { delivery: "failed" });
  await ask();
  assert.deepEqual(sent.map(s => s.text), ["周五 20:00"]);
});
