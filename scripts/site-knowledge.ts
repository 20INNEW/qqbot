// #1460: 由 src/site-knowledge.ts 生成 corpus/about-site.md（QQ 端 corpus_search 读它）。--check 只比对不写，不一致时退出 1。
import fs from 'node:fs';
import { renderSiteDoc } from '../src/site-knowledge.js';

const file = new URL('../corpus/about-site.md', import.meta.url);
const want = renderSiteDoc();
if (process.argv.includes('--check')) {
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== want) { console.error('corpus/about-site.md 与 src/site-knowledge.ts 不一致，运行 pnpm site-knowledge'); process.exit(1); }
} else fs.writeFileSync(file, want);
