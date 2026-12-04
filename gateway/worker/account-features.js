// #1317: which account-page features this Worker answers, sent with a signed-in /api/auth/me. A feature that is off
// answers 404/503 on its path (production: the route group is still on the origin, MCP and profiles are not switched
// on), and the browser logs every such request, so the pages ask here first instead of probing the path.
import { routeMode } from "./route-table.js";
import { profilesOn } from "../../src/profiles/facts.js";

/** Same gates as handleProfiles, handleMcpKeys and handleMcpClients; the route group must also be answered here. */
export function accountFeatures(env) {
  return {
    profile: profilesOn(env) && routeMode(env, "profiles") === "worker",
    mcpKeys: routeMode(env, "mcp-keys") === "worker",
    mcpClients: env.MCP_ENABLED === "1",
  };
}
