// Plain JavaScript (with forced-viewer.d.ts) so the gateway's plain-node tests can load /mcp without a TypeScript loader.
/**
 * A viewer the Worker itself decided for one internal Request (#1296): /mcp reads the site's own routes on behalf of
 * an account that signed in with a key, so there is no cookie to resolve. The viewer rides on the Request object in a
 * WeakMap, never in a header or the URL, so a client cannot send one: only code that built the Request can register it.
 * `sessionViewer` and the web agent ask here before they look at the cookie.
 */
const forced = new WeakMap();

export function forceViewer(request, viewer) {
  forced.set(request, viewer);
  return request;
}

export const forcedViewerOf = (request) => forced.get(request);
