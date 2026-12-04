import { test } from "node:test";
import assert from "node:assert/strict";
import { allowPublicRead, clearPublicReads, routeMode, routeModeForPath } from "../worker/route-table.js";

test("migrated route groups always default to worker; feature groups use EDGE_ROUTES or ROUTE_*", () => {
  for (const id of ["public-entries", "public-projection", "admin-entries", "admin-content", "admin-session", "public-forms", "public-search", "support", "withdrawals", "profiles", "mcp-keys", "contributors"]) {
    assert.equal(routeMode({}, id), "worker", id);
    assert.equal(routeMode({ [id]: "origin" }, id), "worker", `${id} ignores random keys`);
  }
  assert.equal(routeMode({}, "unknown-group"), "origin");
  assert.equal(routeModeForPath({}, "/api/public/entries"), "worker");
  assert.equal(routeModeForPath({}, "/api/public/messages"), "worker");
  assert.equal(routeModeForPath({}, "/api/public/search"), "worker");
  assert.equal(routeModeForPath({}, "/api/agent/quota"), "origin");
  assert.equal(routeModeForPath({}, "/api/unknown"), "origin", "not in route-table");

  // Feature/canary groups stay off unless enabled via EDGE_ROUTES or ROUTE_*.
  for (const id of ["public-discussions", "public-weekly", "admin-weekly-picks", "admin-weekly-publish"]) {
    assert.equal(routeMode({}, id), "origin", id);
  }
  assert.equal(routeMode({ EDGE_ROUTES: "public-discussions" }, "public-discussions"), "worker");
  assert.equal(routeModeForPath({ EDGE_ROUTES: "public-discussions" }, "/api/public/discussions"), "worker");
  assert.equal(routeModeForPath({ EDGE_ROUTES: "public-discussions" }, "/api/discussions"), "worker");
  assert.equal(routeModeForPath({ EDGE_ROUTES: "public-discussions" }, "/api/discussions/00000000-0000-4000-8000-000000000000/replies"), "worker");
  assert.equal(routeMode({ ROUTE_PUBLIC_WEEKLY: "worker" }, "public-weekly"), "worker");
  assert.equal(routeMode({ EDGE_ROUTES: "public-weekly", ROUTE_PUBLIC_WEEKLY: "origin" }, "public-weekly"), "origin");
  assert.equal(routeMode({ ROUTE_PUBLIC_WEEKLY: "elsewhere" }, "public-weekly"), "origin");
  assert.equal(routeMode({ EDGE_ROUTES: "admin-weekly-publish" }, "admin-weekly-publish"), "origin", "requires public-weekly");
  assert.equal(routeMode({ EDGE_ROUTES: "public-weekly,admin-weekly-publish" }, "admin-weekly-publish"), "worker");
});

test("public reads drop stale windows and do not clear the table", () => {
  clearPublicReads();
  const now = 1_000_000;
  for (let i = 0; i < 5000; i++) assert.equal(allowPublicRead(`ip-${i}`, now), true);
  assert.equal(allowPublicRead("new", now), false, "a new address waits while the table is full");
  assert.equal(allowPublicRead("ip-0", now), true, "an address already in the window still counts");
  assert.equal(allowPublicRead("new", now + 60_000), true, "the expired window is dropped, not the whole table");
  assert.equal(allowPublicRead("ip-1", now + 60_000), true);
  clearPublicReads();
});

test("support and withdrawals paths resolve directly to worker", () => {
  const id = "0f0e0d0c-0b0a-4908-8706-050403020100";
  assert.equal(routeModeForPath({}, "/api/support/reports"), "worker");
  assert.equal(routeModeForPath({}, `/api/support/attachments/${id}`), "worker");
  assert.equal(routeModeForPath({}, `/api/support/attachments/${id}/link`), "worker");
  assert.equal(routeModeForPath({}, `/api/support/attachments/${id}/other`), "origin");
  assert.equal(routeModeForPath({}, "/api/withdrawals"), "worker");
});
