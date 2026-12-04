import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
};

export interface AssetsBindingLike {
  fetch(input: Request | string | URL): Promise<Response>;
}

/**
 * Serves built frontend files from `buildDir` behind the Cloudflare `env.ASSETS.fetch(request)` interface.
 * Internal calls can read `release-latest.json`; public HTTP routes must still gate access in gateway/Caddy.
 */
export function createFsAssetsBinding(buildDir: string): AssetsBindingLike {
  const root = path.resolve(buildDir);
  return {
    async fetch(input) {
      const req = input instanceof Request ? input : new Request(String(input));
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return new Response(null, { status: 405 });
      }
      let pathname: string;
      try {
        pathname = decodeURIComponent(new URL(req.url).pathname);
      } catch {
        return new Response(null, { status: 400 });
      }
      const trimmed = pathname.replace(/^\/+/, '');
      if (!trimmed || trimmed.includes('\0') || trimmed.includes('\\')) {
        return new Response(null, { status: 404 });
      }
      const target = path.resolve(root, trimmed);
      const rel = path.relative(root, target);
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
        return new Response(null, { status: 404 });
      }
      let stat: fs.Stats;
      try {
        stat = await fsp.stat(target);
      } catch {
        return new Response(null, { status: 404 });
      }
      if (!stat.isFile()) return new Response(null, { status: 404 });
      const ext = path.extname(target).toLowerCase();
      const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
      const headers = new Headers({
        'content-type': contentType,
        'content-length': String(stat.size),
      });
      if (req.method === 'HEAD') {
        return new Response(null, { status: 200, headers });
      }
      const bytes = await fsp.readFile(target);
      return new Response(bytes, { status: 200, headers });
    },
  };
}
