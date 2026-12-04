// 列表页、话题页的结构化数据（#1370）。离线、纯函数。
import test from "node:test";
import assert from "node:assert/strict";
import { breadcrumbs, collectionPage, itemList, jsonLdScript } from "../lib/page-jsonld.js";

const origin = "https://jiajia.example/";
const items = [
  { name: "RAG 切块怎么选", url: "/a/0f1e2d3c-4b5a-4968-8776-655443322110-rag" },
  { name: "联系 person@example.com 问 QQ号 80861001", url: "/qa/12-x" },
  { name: "外链", url: "https://other.example/p?a=1&b=2" },
  { name: "危险协议", url: "javascript:alert(1)" },
  { name: "协议相对", url: "//evil.example/x" },
  { name: "", url: "/qa/empty" },
];

function parse(script) {
  const m = script.match(/^<script type="application\/ld\+json">([\s\S]*)<\/script>$/);
  assert.ok(m, "wrapped in a ld+json script");
  assert.ok(!m[1].includes("</script"));
  return JSON.parse(m[1]);
}

test("itemList keeps visible order, renumbers and drops unusable entries", () => {
  const list = itemList(items, { origin });
  assert.equal(list["@type"], "ItemList");
  assert.equal(list.numberOfItems, 3);
  assert.deepEqual(list.itemListElement.map((e) => e.position), [1, 2, 3]);
  assert.equal(list.itemListElement[0].url, "https://jiajia.example/a/0f1e2d3c-4b5a-4968-8776-655443322110-rag");
  assert.equal(list.itemListElement[0].name, "RAG 切块怎么选");
  assert.equal(list.itemListElement[2].url, "https://other.example/p?a=1&b=2");
  assert.equal(itemList([], { origin }), null);
});

test("collectionPage embeds ItemList and references the shared site @id", () => {
  const page = collectionPage({ name: "全部答案", description: "夹夹整理的答案", url: "/entries", items }, { origin });
  assert.equal(page["@type"], "CollectionPage");
  assert.equal(page.url, "https://jiajia.example/entries");
  assert.deepEqual(page.isPartOf, { "@id": "https://jiajia.example/#website" });
  assert.equal(page.mainEntity.itemListElement.length, 3);
  assert.equal(collectionPage({ name: "空", url: "/entries" }, { origin }).mainEntity, undefined);
});

test("breadcrumbs match the on-page trail", () => {
  const trail = [{ name: "首页", url: "/" }, { name: "话题", url: "/topics" }, { name: "RAG" }];
  const b = breadcrumbs(trail, { origin });
  assert.equal(b["@type"], "BreadcrumbList");
  assert.deepEqual(b.itemListElement.map((e) => e.name), ["首页", "话题", "RAG"]);
  assert.deepEqual(b.itemListElement.map((e) => e.position), [1, 2, 3]);
  assert.equal(b.itemListElement[1].item, "https://jiajia.example/topics");
  assert.equal("item" in b.itemListElement[2], false);
  assert.equal(breadcrumbs([], { origin }), null);
});

test("output has no author fields, contacts, @handles or 5+ digit runs", () => {
  const script = jsonLdScript(
    collectionPage({ name: "全部答案 80861001", description: "邮箱 a@b.cn", url: "/entries", items }, { origin }),
    breadcrumbs([{ name: "首页", url: "/" }, { name: "答案" }], { origin }),
  );
  const raw = JSON.stringify(parse(script));
  assert.ok(!/\d{5,}/.test(raw.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "")));
  assert.ok(!/person@|a@b/.test(raw));
  assert.ok(!/"(author|creator|contributor|potentialAction)"/.test(raw));
  assert.deepEqual([...raw.matchAll(/@[A-Za-z]\w*/g)].map((m) => m[0]).filter((k) => !["@id", "@type", "@context"].includes(k)), []);
});

test("serialization is safe inside a script tag", () => {
  const evil = "</script><script>alert(1)</script>\u2028\u2029 & \"q\" \n";
  const script = jsonLdScript(collectionPage({ name: evil, description: evil, url: "/entries", items: [{ name: evil, url: "/qa/1-x" }] }, { origin }));
  const inner = script.slice(script.indexOf(">") + 1, script.lastIndexOf("</script>"));
  assert.ok(!/[<>&\u2028\u2029]/.test(inner));
  assert.equal((script.match(/<\/script>/g) ?? []).length, 1);
  const data = parse(script);
  assert.ok(data.name.includes("alert(1)"));
});

test("jsonLdScript: one node is an object, several are an array, none is empty", () => {
  assert.equal(jsonLdScript(null, undefined), "");
  assert.ok(Array.isArray(parse(jsonLdScript({ a: 1 }, { b: 2 }))));
  assert.deepEqual(parse(jsonLdScript({ a: 1 })), { a: 1 });
});

test("deterministic: same input, same bytes", () => {
  const make = () => jsonLdScript(collectionPage({ name: "x", url: "/entries", items }, { origin }));
  assert.equal(make(), make());
});
