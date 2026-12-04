import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { cliFlag } from './env.js';

export const MAX_HTML_BYTES = 64 * 1024;
export const MAX_PNG_BYTES = 5 * 1024 * 1024;
export const DEFAULT_RENDER_TIMEOUT_MS = 15_000;
export const DEFAULT_MAX_CONCURRENT = 3;

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export interface RenderHtmlRequest {
  html: string;
  width?: number;
  maxHeight?: number;
  deviceScaleFactor?: number;
}

export interface ValidatedPng {
  bytes: Buffer;
  width: number;
  height: number;
}

export function validatePng(bytes: Buffer): ValidatedPng {
  if (bytes.length < 24) throw new Error('png_too_small');
  if (bytes.length > MAX_PNG_BYTES) throw new Error('png_too_large');
  if (!bytes.subarray(0, 8).equals(PNG_MAGIC)) throw new Error('invalid_png_magic');
  if (bytes.subarray(12, 16).toString('ascii') !== 'IHDR') throw new Error('invalid_png_ihdr');
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (width < 1 || width > 4096 || height < 1 || height > 8192) {
    throw new Error(`invalid_png_dimensions:${width}x${height}`);
  }
  return { bytes, width, height };
}

export interface DockerSandboxOptions {
  containerName: string;
  runtime: string;
  image: string;
  memory?: string;
  cpus?: string;
  pidsLimit?: number;
}

/**
 * Build hardened `docker run` arguments for HTML->PNG rendering:
 * - Zero host volume mounts (`-v` is never passed; stdin JSON -> stdout PNG)
 * - Strictly offline (`--network=none`)
 * - Read-only rootfs with bounded `nosuid,nodev` tmpfs
 * - Non-root UID 65534, all capabilities dropped, no-new-privileges, gVisor `runsc` by default.
 */
export function buildDockerArgs(opts: DockerSandboxOptions): string[] {
  const memory = opts.memory ?? '1g';
  const cpus = opts.cpus ?? '1';
  const pidsLimit = opts.pidsLimit ?? 128;
  return [
    'run',
    '--rm',
    '--init',
    '--name', opts.containerName,
    ...(opts.runtime ? ['--runtime', opts.runtime] : []),
    '--network=none',
    '--read-only',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges:true',
    '--user=65534:65534',
    `--memory=${memory}`,
    `--memory-swap=${memory}`,
    `--cpus=${cpus}`,
    `--pids-limit=${pidsLimit}`,
    '--tmpfs', '/tmp:rw,nosuid,nodev,size=128m',
    '--tmpfs', '/dev/shm:rw,nosuid,nodev,size=128m',
    '-i',
    opts.image,
  ];
}

export type ContainerRunner = (
  payload: RenderHtmlRequest,
  timeoutMs: number,
) => Promise<Buffer>;

export function createDockerRunner(opts: {
  runtime: string;
  image: string;
  dockerBin?: string;
  memory?: string;
  cpus?: string;
  pidsLimit?: number;
}): ContainerRunner {
  const dockerBin = opts.dockerBin ?? 'docker';
  return (payload, timeoutMs) =>
    new Promise<Buffer>((resolve, reject) => {
      const containerName = `qqbot-card-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
      const args = buildDockerArgs({
        containerName,
        runtime: opts.runtime,
        image: opts.image,
        memory: opts.memory,
        cpus: opts.cpus,
        pidsLimit: opts.pidsLimit,
      });

      const child = spawn(dockerBin, args, { stdio: ['pipe', 'pipe', 'pipe'] });
      const outChunks: Buffer[] = [];
      const errChunks: Buffer[] = [];
      let outBytes = 0;
      let errBytes = 0;
      let settled = false;

      const forceCleanup = () => {
        execFile(dockerBin, ['rm', '-f', containerName], () => {});
      };

      const finish = (err: Error | null, buf?: Buffer) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) reject(err);
        else resolve(buf!);
      };

      const timer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch {}
        forceCleanup();
        finish(new Error('render_timeout'));
      }, timeoutMs);
      timer.unref?.();

      child.stdout.on('data', (chunk: Buffer) => {
        outBytes += chunk.length;
        if (outBytes > MAX_PNG_BYTES) {
          try { child.kill('SIGKILL'); } catch {}
          forceCleanup();
          finish(new Error('png_too_large'));
          return;
        }
        outChunks.push(chunk);
      });

      child.stderr.on('data', (chunk: Buffer) => {
        if (errBytes < 4096) {
          errBytes += chunk.length;
          errChunks.push(chunk);
        }
      });

      child.on('error', err => {
        forceCleanup();
        finish(err);
      });

      child.on('close', code => {
        if (settled) return;
        if (code !== 0) {
          const stderr = Buffer.concat(errChunks).toString('utf8').trim().slice(0, 300);
          finish(new Error(`render_failed(exit=${code}): ${stderr || 'unknown'}`));
          return;
        }
        finish(null, Buffer.concat(outChunks));
      });

      child.stdin.on('error', () => {});
      child.stdin.end(JSON.stringify(payload));
    });
}

export interface SandboxBrokerConfig {
  socketPath: string;
  socketMode?: number;
  runtime?: string;
  image?: string;
  maxConcurrent?: number;
  timeoutMs?: number;
  runner?: ContainerRunner;
  log?: (event: string, data: Record<string, unknown>) => void;
}

function clampOptionalInt(value: unknown, min: number, max: number): number | undefined {
  if (value === undefined || value === null) return undefined;
  const n = Number(value);
  if (!Number.isFinite(n)) return undefined;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function readJsonBody(req: http.IncomingMessage, maxBytes: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(Object.assign(new Error('body_too_large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('invalid_json'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, body: Record<string, unknown>): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
  });
  res.end(payload);
}

/**
 * Narrow-interface Unix-socket broker that isolates Docker access away from `qqbot-app`.
 * Only exposes `GET /healthz` and `POST /render-html`.
 */
export async function startSandboxBroker(config: SandboxBrokerConfig): Promise<{
  socketPath: string;
  close(): Promise<void>;
}> {
  const runtime = config.runtime ?? 'runsc';
  const image = config.image ?? 'qqbot-card-renderer:1';
  const maxConcurrent = Math.max(1, config.maxConcurrent ?? DEFAULT_MAX_CONCURRENT);
  const timeoutMs = Math.max(1000, config.timeoutMs ?? DEFAULT_RENDER_TIMEOUT_MS);
  const log = config.log ?? ((event, data) => console.log(JSON.stringify({ event, ...data })));
  const runner = config.runner ?? createDockerRunner({ runtime, image });

  let active = 0;

  const server = http.createServer((req, res) => {
    void (async () => {
      const urlPath = (req.url ?? '/').split('?')[0];
      if (req.method === 'GET' && urlPath === '/healthz') {
        sendJson(res, 200, { ok: true, runtime, image, active, maxConcurrent });
        return;
      }
      if (req.method !== 'POST' || urlPath !== '/render-html') {
        sendJson(res, 404, { error: 'not_found' });
        return;
      }
      if (active >= maxConcurrent) {
        sendJson(res, 503, { error: 'sandbox_busy' });
        return;
      }

      let rawBody: unknown;
      try {
        rawBody = await readJsonBody(req, MAX_HTML_BYTES + 4096);
      } catch (err) {
        const status = (err as { status?: number }).status ?? 400;
        sendJson(res, status, { error: err instanceof Error ? err.message : 'bad_request' });
        return;
      }

      const body = (rawBody && typeof rawBody === 'object' ? rawBody : {}) as Record<string, unknown>;
      const html = typeof body.html === 'string' ? body.html : '';
      if (!html.trim() || Buffer.byteLength(html, 'utf8') > MAX_HTML_BYTES) {
        sendJson(res, 400, { error: 'invalid_html' });
        return;
      }

      const payload: RenderHtmlRequest = {
        html,
        ...(clampOptionalInt(body.width, 480, 900) !== undefined ? { width: clampOptionalInt(body.width, 480, 900) } : {}),
        ...(clampOptionalInt(body.maxHeight, 320, 2800) !== undefined ? { maxHeight: clampOptionalInt(body.maxHeight, 320, 2800) } : {}),
        ...(clampOptionalInt(body.deviceScaleFactor, 1, 2) !== undefined ? { deviceScaleFactor: clampOptionalInt(body.deviceScaleFactor, 1, 2) } : {}),
      };

      active++;
      const startedAt = Date.now();
      try {
        const rawPng = await runner(payload, timeoutMs);
        const png = validatePng(rawPng);
        const ms = Date.now() - startedAt;
        log('sandbox_render_ok', { bytes: png.bytes.length, width: png.width, height: png.height, ms });
        res.writeHead(200, {
          'content-type': 'image/png',
          'content-length': png.bytes.length,
          'x-image-width': String(png.width),
          'x-image-height': String(png.height),
          'cache-control': 'no-store',
        });
        res.end(png.bytes);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const ms = Date.now() - startedAt;
        log('sandbox_render_failed', { error: msg.slice(0, 200), ms });
        const status = msg === 'render_timeout' ? 504 : 502;
        sendJson(res, status, { error: msg === 'render_timeout' ? 'render_timeout' : 'render_failed' });
      } finally {
        active--;
      }
    })();
  });

  const sockPath = path.resolve(config.socketPath);
  fs.mkdirSync(path.dirname(sockPath), { recursive: true, mode: 0o750 });
  try { fs.unlinkSync(sockPath); } catch {}

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(sockPath, () => {
      server.off('error', reject);
      resolve();
    });
  });

  fs.chmodSync(sockPath, config.socketMode ?? 0o660);

  return {
    socketPath: sockPath,
    close: async () => {
      await new Promise<void>(resolve => server.close(() => resolve()));
      try { fs.unlinkSync(sockPath); } catch {}
    },
  };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const socketPath = cliFlag(args, '--socket') ?? process.env.SANDBOX_SOCKET ?? '/run/qqbot-sandbox/sandbox.sock';
  const runtime = cliFlag(args, '--runtime') ?? process.env.SANDBOX_RUNTIME ?? 'runsc';
  const image = cliFlag(args, '--image') ?? process.env.SANDBOX_IMAGE ?? 'qqbot-card-renderer:1';
  const maxConcurrent = Number(cliFlag(args, '--max-concurrent') ?? process.env.SANDBOX_MAX_CONCURRENT ?? DEFAULT_MAX_CONCURRENT);
  const timeoutMs = Number(cliFlag(args, '--timeout-ms') ?? process.env.SANDBOX_TIMEOUT_MS ?? DEFAULT_RENDER_TIMEOUT_MS);

  const broker = await startSandboxBroker({ socketPath, runtime, image, maxConcurrent, timeoutMs });
  console.log(JSON.stringify({ event: 'qqbot_sandboxd_started', socketPath: broker.socketPath, runtime, image, maxConcurrent, timeoutMs }));

  const shutdown = async (signal: string) => {
    console.log(JSON.stringify({ event: 'qqbot_sandboxd_stopping', signal }));
    await broker.close();
    process.exit(0);
  };
  process.once('SIGTERM', () => { void shutdown('SIGTERM'); });
  process.once('SIGINT', () => { void shutdown('SIGINT'); });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(err => {
    console.error(JSON.stringify({ event: 'qqbot_sandboxd_fatal', error: err instanceof Error ? err.message : String(err) }));
    process.exit(1);
  });
}
