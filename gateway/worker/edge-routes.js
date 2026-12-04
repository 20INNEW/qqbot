// Dispatches a dashboard route group (#335, #1742). Returns undefined for unknown paths or
// disabled feature groups so index.js answers 404 JSON.
import { allowPublicRead, groupFor, routeMode } from "./route-table.js";
import { clientIp, json } from "./http.js";

const text = (status, body) => new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8" } });

export async function dispatchEdgeRoute(request, env, ctx) {
  const url = new URL(request.url);
  const group = groupFor(url.pathname);
  if (!group || routeMode(env, group.id) !== "worker") return undefined;
  const allowed = String(env.ALLOWED_HOSTS || "").split(",").map((part) => part.trim().toLowerCase()).filter(Boolean);
  if (!allowed.length) return text(503, "gateway not configured");
  if (!allowed.includes(url.hostname.toLowerCase())) return text(404, "not found");
  if (group.id === "public-entries" || group.id === "public-projection" || group.id === "public-forms" || group.id === "public-search" || group.id === "public-weekly" || group.id === "public-ideas" || url.pathname === "/api/public/contributors") {
    if (!["GET", "HEAD"].includes(request.method)) return json(405, { error: "公开接口只读" });
    if (!allowPublicRead(clientIp(request))) return json(429, { error: "请求过于频繁，请稍后重试" }, { "Retry-After": "60" });
  }
  if (group.id === "public-discussions" && ["GET", "HEAD"].includes(request.method) && !allowPublicRead(clientIp(request))) return json(429, { error: "请求过于频繁，请稍后重试" }, { "Retry-After": "60" });
  try {
    if (group.id === "public-entries") return await (await import("./public-entries-route.js")).handlePublicEntries(request, env, ctx);
    if (group.id === "public-projection") return await (await import("./public-projection-route.js")).handlePublicProjection(request, env);
    if (group.id === "public-discussions") return await (await import("./public-discussions-route.js")).handlePublicDiscussions(request, env);
    if (group.id === "public-search") return await (await import("./public-search-route.js")).handlePublicSearch(request, env, ctx);
    if (group.id === "public-weekly") return await (await import("./weekly-picks-route.js")).handlePublicWeekly(request, env);
    if (group.id === "public-ideas") return await (await import("./ideas-route.js")).handlePublicIdeas(request, env);
    if (group.id === "admin-ideas") return await (await import("./ideas-route.js")).handleAdminIdeas(request, env);
    if (group.id === "public-forms") return await (await import("./forms.js")).handlePublicInterviews(request, env);
    if (group.id === "admin-entries") return await (await import("./admin-entries-route.js")).handleAdminEntries(request, env);
    if (group.id === "admin-content") return await (await import("./admin-content-route.js")).handleAdminContent(request, env);
    if (group.id === "support") return await (await import("./support-route.js")).handleSupport(request, env);
    if (group.id === "admin-models") return await (await import("./admin-models-route.js")).handleAdminModels(request, env);
    if (group.id === "admin-usage") return await (await import("./admin-usage-route.js")).handleAdminUsage(request, env);
    if (group.id === "admin-metrics") return await (await import("./admin-metrics-route.js")).handleAdminMetrics(request, env);
    if (group.id === "admin-analytics" && new URL(request.url).pathname === "/api/admin/mcp-usage") return await (await import("./admin-mcp-usage-route.js")).handleAdminMcpUsage(request, env);
    if (group.id === "admin-analytics") return await (await import("./admin-analytics-route.js")).handleAdminAnalytics(request, env);
    if (group.id === "admin-weekly-picks") return await (await import("./admin-weekly-picks-route.js")).handleAdminWeeklyPicks(request, env);
    if (group.id === "admin-knowledge-gaps") return await (await import("./admin-knowledge-gaps-route.js")).handleAdminKnowledgeGaps(request, env);
    if (group.id === "withdrawals") return await (await import("./withdrawals-route.js")).handleWithdrawals(request, env);
    if (group.id === "admin-weekly-publish") return await (await import("./admin-weekly-publish-route.js")).handleAdminWeeklyPublish(request, env);
    if (group.id === "admin-topics") return await (await import("./admin-topics-route.js")).handleAdminTopics(request, env);
    if (group.id === "workspace") return await (await import("./workspace-route.js")).handleWorkspace(request, env);
    if (group.id === "mail") return await (await import("./mail-route.js")).handleMail(request, env);
    if (group.id === "link-digests") return await (await import("./link-digest-route.js")).handleLinkDigests(request, env);
    if (group.id === "mcp-keys") return await (await import("./mcp-keys-route.js")).handleMcpKeys(request, env);
    if (group.id === "profiles") return await (await import("./profile-route.js")).handleProfiles(request, env);
    if (group.id === "admin-profiles") return await (await import("./profile-route.js")).handleAdminProfiles(request, env);
    if (group.id === "contributors") return await (await import("./contributors-route.js")).handleContributors(request, env);
    return await (await import("./admin-session-route.js")).handleAdminSession(request, env);
  } catch (error) {
    console.error({ event: "edge_route_failed", group: group.id, reason: String(error?.name || "Error") });
    return json(500, { error: "internal error" });
  }
}
