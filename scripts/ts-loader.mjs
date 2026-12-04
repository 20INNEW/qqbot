// Node 24 native TypeScript resolution hook (#1721): lets Node's built-in
// `--experimental-transform-types` resolve TS-style `.js`/`.mjs`/`.cjs` and
// extensionless relative specifiers to `.ts`/`.mts`/`.cts`/`.tsx` files in-thread,
// replacing external `tsx`/esbuild loaders in CI and child spawns.
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const TS_LOADER_URL = import.meta.url;
export const TS_NODE_ARGS = ['--no-warnings', '--experimental-transform-types', '--import', TS_LOADER_URL];
export const TS_EVAL_ARGS = [...TS_NODE_ARGS, '--input-type=module-typescript'];

const REWRITES = new Map([
  ['.js', ['.ts', '.tsx', '.mts']],
  ['.mjs', ['.mts']],
  ['.cjs', ['.cts']],
]);

const EXTENSIONLESS = ['.ts', '.mts', '.tsx', '.js', '.mjs', '/index.ts', '/index.mts', '/index.js'];

function findCandidate(basePath) {
  if (basePath.includes(`${path.sep}node_modules${path.sep}`)) return null;
  const ext = path.extname(basePath);
  const candidates = ext
    ? (REWRITES.get(ext)?.map(next => basePath.slice(0, -ext.length) + next) ?? [])
    : EXTENSIONLESS.map(suffix => basePath + suffix);
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // keep probing
    }
  }
  return null;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (
        error?.code === 'ERR_MODULE_NOT_FOUND'
        && context.parentURL
        && (specifier.startsWith('./') || specifier.startsWith('../') || specifier.startsWith('/') || specifier.startsWith('file:'))
      ) {
        const clean = specifier.split(/[?#]/, 1)[0];
        const basePath = clean.startsWith('file:')
          ? fileURLToPath(clean)
          : path.resolve(path.dirname(fileURLToPath(context.parentURL)), clean);
        const hit = findCandidate(basePath);
        if (hit) {
          const suffix = specifier.slice(clean.length);
          return nextResolve(pathToFileURL(hit).href + suffix, context);
        }
      }
      throw error;
    }
  },
});
