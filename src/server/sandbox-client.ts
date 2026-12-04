import http from 'node:http';
import { MAX_PNG_BYTES, validatePng, type RenderHtmlRequest } from './sandbox-broker.js';

export interface RenderedCard {
  png: Uint8Array;
  width: number;
  height: number;
}

export interface CardRenderer {
  renderHtml(req: RenderHtmlRequest, signal?: AbortSignal): Promise<RenderedCard>;
}

/**
 * Unix-socket client for `qqbot-sandboxd` (`POST /render-html`).
 * Uses `node:http` directly with `socketPath` so `qqbot-app` never touches Docker.
 */
export function createUnixSocketCardRenderer(socketPath: string, timeoutMs = 18_000): CardRenderer {
  return {
    renderHtml(payload, signal) {
      return new Promise<RenderedCard>((resolve, reject) => {
        if (signal?.aborted) {
          reject(new Error('render_aborted'));
          return;
        }
        const body = Buffer.from(JSON.stringify(payload), 'utf8');
        let settled = false;
        const done = (err: Error | null, res?: RenderedCard) => {
          if (settled) return;
          settled = true;
          signal?.removeEventListener('abort', onAbort);
          if (err) reject(err);
          else resolve(res!);
        };

        const req = http.request({
          socketPath,
          path: '/render-html',
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'content-length': body.length,
          },
          timeout: timeoutMs,
        }, res => {
          const chunks: Buffer[] = [];
          let total = 0;
          res.on('data', (chunk: Buffer) => {
            total += chunk.length;
            if (total > MAX_PNG_BYTES + 1024) {
              req.destroy();
              done(new Error('png_too_large'));
              return;
            }
            chunks.push(chunk);
          });
          res.on('end', () => {
            const buf = Buffer.concat(chunks);
            if ((res.statusCode ?? 500) !== 200) {
              let reason = `http_${res.statusCode ?? 500}`;
              try {
                const parsed = JSON.parse(buf.toString('utf8')) as { error?: unknown };
                if (typeof parsed.error === 'string' && parsed.error) reason = parsed.error;
              } catch {}
              done(new Error(reason));
              return;
            }
            try {
              const png = validatePng(buf);
              done(null, { png: new Uint8Array(png.bytes), width: png.width, height: png.height });
            } catch (err) {
              done(err instanceof Error ? err : new Error(String(err)));
            }
          });
          res.on('error', err => done(err));
        });

        const onAbort = () => {
          req.destroy();
          done(new Error('render_aborted'));
        };
        signal?.addEventListener('abort', onAbort, { once: true });

        req.on('timeout', () => {
          req.destroy();
          done(new Error('render_timeout'));
        });
        req.on('error', err => done(err));
        req.end(body);
      });
    },
  };
}
