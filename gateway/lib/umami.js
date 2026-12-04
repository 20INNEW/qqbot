// Site usage (#430). The script and its host are allowed only when both Worker variables are set.
// Staging leaves them empty: nothing is injected and nothing throws. UMAMI_DEBUG prints events in the
// browser instead, and still does not load the script.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const UMAMI_DEBUG_MARK = '<meta name="qqbot-umami-debug" content="1">';

const text = (value) => (typeof value === "string" ? value.trim() : "");

export function umamiDebug(env) {
  const flag = text(env?.UMAMI_DEBUG).toLowerCase();
  return flag === "1" || flag === "true";
}

/** https script URL plus a website id. Debug mode, a blank, or a malformed value loads nothing. */
export function umamiScript(env) {
  if (!env || umamiDebug(env)) return null;
  const id = text(env.UMAMI_WEBSITE_ID);
  if (!UUID.test(id)) return null;
  let url;
  try { url = new URL(text(env.UMAMI_SCRIPT_URL)); } catch { return null; }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return null;
  if (!url.pathname.endsWith(".js")) return null;
  if (/["'<>\s]/.test(url.href)) return null;
  return { src: url.href, id, origin: url.origin };
}

// #474: login links are /login#token=… (older mail: ?token=). The collector records the full URL,
// fragment included, and it snapshots that URL before the page script runs. data-exclude-hash drops
// the fragment inside the tracker. data-before-send names qqbotBeforeUmamiSend (dashboard-ui), the one
// place that drops the query and the hash from the page URL, the referrer and event path (#542; a
// pageview keeps only valid utm_source/utm_medium/utm_campaign, #792).
// The name has to stay in sync with UMAMI_BEFORE_SEND.
export const UMAMI_BEFORE_SEND = "qqbotBeforeUmamiSend";

// #793: the tracker only sends on the public site. A preview, a local copy or another host that
// serves this HTML records nothing. umami compares this list with location.hostname.
export const UMAMI_DOMAINS = "";

function umamiDomain(env) {
  const configured = text(env?.UMAMI_DOMAINS);
  if (configured) return configured;
  const pub = text(env?.PUBLIC_SITE_URL);
  if (pub) {
    try { return new URL(pub).hostname; } catch { /* ignore invalid url */ }
  }
  return UMAMI_DOMAINS;
}

export function umamiMark(env) {
  if (umamiDebug(env)) return UMAMI_DEBUG_MARK;
  const script = umamiScript(env);
  if (!script) return "";
  const domain = umamiDomain(env);
  const domainsAttr = domain && !/["'<>\s]/.test(domain) ? ` data-domains="${domain}"` : "";
  return `<script defer src="${script.src}" data-website-id="${script.id}" data-exclude-hash="true" data-before-send="${UMAMI_BEFORE_SEND}"${domainsAttr}></script>`;
}

/** Page views call the collector on the script's own origin, so that host needs script and connect. */
export function cspWithUmami(csp, origin) {
  if (!csp || !origin) return csp;
  return csp
    .replace("script-src 'self'", () => `script-src 'self' ${origin}`)
    .replace("connect-src 'self'", () => `connect-src 'self' ${origin}`);
}
