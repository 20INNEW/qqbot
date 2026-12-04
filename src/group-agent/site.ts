import type { PublicSite } from "../dashboard/digest-core.js";

/**
 * REPORT_SITE_URL, the bot's dashboard.publicSiteUrl: a bare https origin (src/dashboard/public-site.ts
 * parsePublicSiteUrl), else no links. Report links and published-interview links (#874) both use it.
 */
export function reportSite(raw: string | undefined): PublicSite {
  if (!raw) return { previous: [] };
  try {
    const u = new URL(raw);
    const bare = u.protocol === "https:" && !u.username && !u.password && !u.port && u.pathname === "/" && !u.search && !u.hash;
    return bare && (raw === u.href || raw === u.origin) ? { current: u.href, previous: [] } : { previous: [] };
  } catch { return { previous: [] }; }
}
