// #1619: skill discovery. Index, SKILL.md and the upload zip; the /mcp section; llms.txt; same bytes for every User-Agent.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import worker from "../worker/index.js";
import { SKILL_PAGE, MCP_CLIENTS } from "../lib/mcp-guide.js";
import { renderMcpIntro } from "../lib/mcp-intro.js";
import { qaPublicText } from "../lib/qa-document.js";
import {
  DISCOVERY_SCHEMA, SKILL_FRONTMATTER, SKILL_INDEX_BODY, SKILL_MD, SKILL_PATHS, SKILL_SHA256, SKILL_ZIP, skillBytes,
} from "../lib/agent-skills.js";
import { ZIP_DATE, zipStored } from "../lib/zip-stored.js";

const HOST = "qq.example";
const SITE = "https://jiajia.example";
const SKILL_ON_DISK = new URL("../../skills/jiajia/SKILL.md", import.meta.url);
const PRIVATE_REPO = /Joye-Co\/jiajia-mcp|github\.com\/Joye-Co\/jiajia-mcp/;
const SHELL = `<!doctype html><html><head><title>generic</title></head><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>`;
const assets = { fetch: async (r) => new URL(r.url).pathname === "/index.html" ? new Response(SHELL, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } }) : new Response("missing", { status: 404 }) };
const env = (over = {}) => ({ ALLOWED_HOSTS: HOST, MCP_ENABLED: "1", PUBLIC_SITE_URL: `${SITE}/`, ASSETS: assets, ...over });
const req = (pathname, init = {}) => new Request(`https://${HOST}${pathname}`, init);
const UAS = ["Mozilla/5.0", "GPTBot/1.1", "ClaudeBot/1.0", "curl/8.7.1"];

function unzip(bytes) {
  const dir = mkdtempSync(path.join(tmpdir(), "skill-zip-"));
  const file = path.join(dir, "jiajia.zip");
  writeFileSync(file, bytes);
  const out = spawnSync("python3", ["-c", `
import json, sys, zipfile
z = zipfile.ZipFile(sys.argv[1])
names = z.namelist()
info = z.getinfo(names[0]) if names else None
body = z.read(names[0]).decode("utf-8") if names else ""
date = list(info.date_time) if info else []
print(json.dumps({"names": names, "body": body, "date": date}))
`, file], { encoding: "utf8" });
  rmSync(dir, { recursive: true, force: true });
  assert.equal(out.status, 0, out.stderr);
  return JSON.parse(out.stdout);
}

test("workerd rejecting the file URL still publishes the text module", async () => {
  const text = await skillBytes(
    () => { throw new TypeError("Invalid URL string."); },
    async () => ({ default: SKILL_MD }),
  );
  assert.equal(text, SKILL_MD);
  await assert.rejects(
    skillBytes(() => { throw new TypeError("Invalid URL string."); }, async () => ({ default: 1 })),
    /skill markdown/,
  );
});

test("the published SKILL.md is skills/jiajia/SKILL.md: retrieval, citation, and error handling, no private repo", () => {
  const onDisk = readFileSync(SKILL_ON_DISK, "utf8");
  assert.equal(SKILL_MD, onDisk);
  assert.equal(createHash("sha256").update(onDisk).digest("hex"), SKILL_SHA256);
  assert.equal(SKILL_FRONTMATTER.name, "jiajia");
  assert.ok(SKILL_FRONTMATTER.description.length <= 1024);
  for (const heading of ["## 检索", "## 引用和许可", "## 错误"]) assert.ok(onDisk.includes(heading), heading);
  assert.match(onDisk, /not_found/);
  assert.match(onDisk, /CC BY-NC 4\.0/);
  assert.doesNotMatch(onDisk, PRIVATE_REPO);
  assert.doesNotMatch(onDisk, /字节相同/);
  assert.doesNotMatch(onDisk, /jj_|jjo_|```/);
});

test("index.json is a v0.2.0 skill-md entry whose digest is the SKILL.md bytes", async () => {
  const res = await worker.fetch(req(SKILL_PATHS[0]), env());
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /^application\/json/);
  assert.equal(res.headers.get("cache-control"), "public, max-age=300");
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.equal(res.headers.get("x-robots-tag"), null);
  const body = await res.text();
  assert.equal(body, SKILL_INDEX_BODY);
  const index = JSON.parse(body);
  assert.equal(index.$schema, DISCOVERY_SCHEMA);
  assert.equal(index.skills.length, 1);
  const skill = index.skills[0];
  assert.equal(skill.name, "jiajia");
  assert.equal(skill.type, "skill-md");
  assert.equal(skill.description, SKILL_FRONTMATTER.description);
  assert.equal(skill.url, SKILL_PATHS[1]);
  assert.match(skill.digest, /^sha256:[a-f0-9]{64}$/);
  const file = await worker.fetch(req(SKILL_PATHS[1]), env());
  assert.match(file.headers.get("content-type"), /^text\/markdown/);
  const bytes = Buffer.from(await file.arrayBuffer());
  assert.equal(bytes.toString("utf8"), SKILL_MD);
  assert.equal(bytes.toString("utf8"), readFileSync(SKILL_ON_DISK, "utf8"));
  assert.equal(`sha256:${createHash("sha256").update(bytes).digest("hex")}`, skill.digest);
  assert.equal(skill.digest, `sha256:${SKILL_SHA256}`);
  for (const heading of ["## 检索", "## 引用和许可", "## 错误"]) assert.ok(bytes.includes(heading), heading);
  assert.doesNotMatch(bytes.toString("utf8"), PRIVATE_REPO);
  assert.doesNotMatch(body, PRIVATE_REPO);
  const migration = readFileSync(new URL("../migrations/0082_skill_downloads.sql", import.meta.url), "utf8");
  for (const p of SKILL_PATHS) assert.ok(migration.includes(p), p);
  assert.deepEqual([SKILL_PAGE.index.path, SKILL_PAGE.file.path, SKILL_PAGE.zip.path], SKILL_PATHS);
});

test("the upload zip is one folder named jiajia with the same SKILL.md, and is not an index entry", async () => {
  const res = await worker.fetch(req(SKILL_PATHS[2]), env());
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /^application\/zip/);
  assert.match(res.headers.get("content-disposition") ?? "", /filename="jiajia\.zip"/);
  const packed = unzip(Buffer.from(await res.arrayBuffer()));
  assert.deepEqual(packed.names, ["jiajia/SKILL.md"]);
  assert.equal(packed.body, SKILL_MD);
  assert.deepEqual(packed.date, ZIP_DATE);
  assert.doesNotMatch(packed.body, PRIVATE_REPO);
  assert.equal(unzip(SKILL_ZIP).body, SKILL_MD);
  assert.deepEqual(unzip(SKILL_ZIP).date, ZIP_DATE);
  assert.throws(() => zipStored([{ name: "../SKILL.md", data: "x" }]), /zip name/);
  assert.equal(JSON.parse(SKILL_INDEX_BODY).skills.some((s) => s.type === "archive"), false);
});

test("the same bytes for four User-Agents, on the index, the file and the zip", async () => {
  for (const pathname of SKILL_PATHS) {
    const bodies = [];
    const etags = [];
    for (const ua of UAS) {
      const res = await worker.fetch(req(pathname, { headers: { "user-agent": ua } }), env());
      assert.equal(res.status, 200, `${pathname} ${ua}`);
      bodies.push(Buffer.from(await res.arrayBuffer()));
      etags.push(res.headers.get("etag"));
    }
    assert.ok(bodies.every((b) => b.equals(bodies[0])), pathname);
    assert.equal(new Set(etags).size, 1, pathname);
  }
});

test("MCP off, another host, or an unknown file is 404; other methods are 405 only while it is on", async () => {
  for (const pathname of [...SKILL_PATHS, "/.well-known/agent-skills", "/.well-known/agent-skills/other"]) {
    const off = await worker.fetch(req(pathname, { method: "POST" }), env({ MCP_ENABLED: "0" }));
    assert.equal(off.status, 404, pathname);
    const other = await worker.fetch(new Request(`https://other.example${pathname}`), env());
    assert.equal(other.status, 404, pathname);
  }
  const missing = await worker.fetch(req("/.well-known/agent-skills/other"), env());
  assert.equal(missing.status, 404);
  const post = await worker.fetch(req(SKILL_PATHS[0], { method: "POST" }), env());
  assert.equal(post.status, 405);
  assert.equal(post.headers.get("allow"), "GET, HEAD");
  const head = await worker.fetch(req(SKILL_PATHS[1], { method: "HEAD" }), env());
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");
  assert.match(head.headers.get("content-type"), /^text\/markdown/);
  const staging = await worker.fetch(req(SKILL_PATHS[0]), env({ ROBOTS_NOINDEX: "1" }));
  assert.equal(staging.status, 200);
  assert.equal(staging.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.equal(await staging.text(), SKILL_INDEX_BODY);
});

test("the /mcp article has 装上 skill, and each client's paths come from MCP_CLIENTS", () => {
  const html = renderMcpIntro(SHELL, { origin: SITE });
  assert.match(html, /<h2>装上 skill<\/h2>/);
  assert.match(html, /<a href="#skill">装上 skill<\/a>/);
  assert.ok(html.includes("不替代 MCP 连接，两步都要做"));
  assert.ok(html.includes(`${SITE}${SKILL_PAGE.index.path}`));
  assert.ok(html.includes(`${SITE}${SKILL_PAGE.file.path}`));
  assert.ok(html.includes(`${SITE}${SKILL_PAGE.zip.path}`));
  assert.ok(html.includes(SKILL_PAGE.zip.note));
  for (const c of MCP_CLIENTS) {
    assert.ok(c.skill.steps.length > 0, c.id);
    assert.match(html, new RegExp(`id="skill-${c.id}"`));
    for (const step of c.skill.steps) assert.ok(html.includes(qaPublicText(step)), step);
    for (const dir of c.skill.paths) assert.ok(html.includes(dir) && c.skill.steps.join("\n").includes(dir), `${c.id} ${dir}`);
  }
  assert.doesNotMatch(html, /jj_[A-Za-z0-9_-]{8,}|jjo_|@[a-z0-9.-]+\.[a-z]{2,}/);
});
