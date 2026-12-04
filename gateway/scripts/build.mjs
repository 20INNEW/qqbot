import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { collectStaticOutput } from './static-output.mjs';
import { ROBOTS } from '../lib/site-files.js';
const gateway = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ui = path.resolve(gateway, '../dashboard-ui');
const temporary = fs.mkdtempSync(path.join(gateway, '.build-ui-'));
const output = path.join(gateway, 'public');
try {
  execFileSync('pnpm', ['--dir', ui, 'exec', 'tsc', '-b'], { stdio: 'inherit' });
  execFileSync('pnpm', ['--dir', ui, 'exec', 'vite', 'build', '--outDir', temporary, '--emptyOutDir'], { stdio: 'inherit' });
  fs.writeFileSync(path.join(temporary, 'robots.txt'), ROBOTS);
  const files = collectStaticOutput(temporary);
  if (fs.existsSync(output) && fs.lstatSync(output).isSymbolicLink()) throw new Error('Output must not be a symlink');
  fs.rmSync(output, { recursive: true, force: true });
  fs.mkdirSync(path.join(output, 'assets'), { recursive: true });
  for (const name of files) fs.copyFileSync(path.join(temporary, name), path.join(output, name));
  console.log(`Validated ${files.length} public static files; no backend data included.`);
} finally { fs.rmSync(temporary, { recursive: true, force: true }); }
