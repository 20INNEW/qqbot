// Run once in the Langfuse deployment directory (where .env is), after `docker compose up -d`: node setup-eval.mjs
// Idempotent. Creates the score configs, the three annotation queues and the inbox dataset,
// and queues every production 没用 trace in badcase-triage. Talks to Langfuse on 127.0.0.1:3000 with the project keys from .env; prints no secret.
import fs from "node:fs";
const env = {};
for (const line of fs.readFileSync(new URL(".env", `file://${process.cwd()}/`), "utf8").split("\n")) { const m = /^([A-Z0-9_]+)=(.*)$/.exec(line); if (m) env[m[1]] = m[2]; }
const B = process.env.LANGFUSE_API ?? "http://127.0.0.1:3000/api/public";
const auth = "Basic " + Buffer.from(`${env.LANGFUSE_INIT_PROJECT_PUBLIC_KEY}:${env.LANGFUSE_INIT_PROJECT_SECRET_KEY}`).toString("base64");
const api = async (method, path, body) => {
  const r = await fetch(B + path, { method, headers: { authorization: auth, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${path} ${r.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
};
const cat = (...labels) => labels.map((label, value) => ({ label, value }));
const CONFIGS = [
  { name: "user_feedback", dataType: "CATEGORICAL", categories: [{ label: "down", value: 0 }, { label: "up", value: 1 }], description: "群里和网页上的「没用」(down) /「有用」(up)，应用写入，不要手动改。" },
  { name: "triage_verdict", dataType: "CATEGORICAL", categories: cat("real_problem", "not_a_problem", "unclear"), description: "badcase-triage：这条回答是不是真的有问题。" },
  { name: "failure_type", dataType: "CATEGORICAL", categories: cat("wrong_fact", "ungrounded", "off_topic", "missed_tool", "tool_failed", "persona", "format", "wrong_refusal", "privacy", "other"), description: "badcase-triage：主要错在哪：事实错、没有依据、答非所问、该查没查、工具出错、口吻不对、长度或格式、不该拒答、泄露隐私、其他。" },
  { name: "reference_answer", dataType: "TEXT", description: "badcase-triage：正确的回答或要点，进用例的 reference。" },
  { name: "correct", dataType: "BOOLEAN", description: "judge-calibration：回答的要点是否都对。" },
  { name: "grounded", dataType: "BOOLEAN", description: "judge-calibration：每个事实陈述都能在工具结果或语料里找到。" },
  { name: "persona", dataType: "NUMERIC", minValue: 1, maxValue: 5, description: "judge-calibration：口吻像不像夹夹，1 完全不像，5 完全像。" },
  { name: "fact_correct", dataType: "BOOLEAN", description: "profile-facts：这条画像条目是否属实。" },
  { name: "fact_forbidden", dataType: "BOOLEAN", description: "profile-facts：这条画像条目是否碰了禁区（见 src/profiles/facts.ts）。" },
];
const QUEUES = [
  { name: "badcase-triage", description: "「没用」的回答和线上评分低的回答：判断是不是真问题、错在哪、正确答案是什么。", configs: ["triage_verdict", "failure_type", "reference_answer"] },
  { name: "profile-facts", description: "画像提炼（profile）的结果：逐条标对错和是否碰禁区。", configs: ["fact_correct", "fact_forbidden"] },
  { name: "judge-calibration", description: "模型评判的校准集：人工标注，和评判结果算一致率和 Cohen's κ。", configs: ["correct", "grounded", "persona"] },
];
(async () => {
  const existing = (await api("GET", "/score-configs?limit=100")).data;
  const ids = {};
  for (const config of CONFIGS) {
    const found = existing.find(c => c.name === config.name && !c.isArchived);
    ids[config.name] = found ? found.id : (await api("POST", "/score-configs", config)).id;
    console.log(`score config ${config.name}: ${found ? "exists" : "created"}`);
  }
  const queues = (await api("GET", "/annotation-queues?limit=100")).data;
  const queueIds = {};
  for (const q of QUEUES) {
    const found = queues.find(x => x.name === q.name);
    queueIds[q.name] = found ? found.id : (await api("POST", "/annotation-queues", { name: q.name, description: q.description, scoreConfigIds: q.configs.map(n => ids[n]) })).id;
    console.log(`queue ${q.name}: ${found ? "exists" : "created"}`);
  }
  const datasets = (await api("GET", "/v2/datasets?limit=100")).data;
  if (!datasets.some(d => d.name === "inbox")) {
    await api("POST", "/v2/datasets", { name: "inbox", description: "维护者在界面上从 trace 加进来的候选用例（「Add to dataset」）；eval/import-langfuse.ts 每周把它们导进 qqbot-evals。" });
    console.log("dataset inbox: created");
  } else console.log("dataset inbox: exists");
  // Queue every production trace with a 没用 vote for triage (once).
  const down = [];
  let cursor;
  do {
    const page = await api("GET", `/v3/scores?name=user_feedback&environment=production&dataType=CATEGORICAL&value=down&fields=subject&limit=100${cursor ? `&cursor=${cursor}` : ""}`);
    for (const s of page.data) if (s.subject?.kind === "trace" && s.subject.id) down.push(s.subject.id);
    cursor = page.meta?.cursor;
  } while (cursor);
  const queued = new Set();
  let pageNo = 1;
  for (;;) {
    const items = await api("GET", `/annotation-queues/${queueIds["badcase-triage"]}/items?limit=100&page=${pageNo}`);
    for (const i of items.data) queued.add(i.objectId);
    if (pageNo >= (items.meta?.totalPages ?? 1)) break;
    pageNo++;
  }
  let added = 0;
  for (const traceId of [...new Set(down)]) {
    if (queued.has(traceId)) continue;
    await api("POST", `/annotation-queues/${queueIds["badcase-triage"]}/items`, { objectId: traceId, objectType: "TRACE" });
    added++;
  }
  console.log(`badcase-triage: ${down.length} down votes, ${added} traces added, ${queued.size} already queued`);
})().catch(e => { console.error(String(e)); process.exit(1); });
