import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  chunkCorpusFile,
  isUsageHelpQuery,
  rankCorpus,
  type CorpusChunk,
  type CorpusPolicy,
} from '../../src/group-agent/corpus-core.js';

export { isUsageHelpQuery };

const CORPUS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../corpus');

function walkMd(dir: string, root = dir, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkMd(full, root, out);
    else if (/\.(mdx?|md)$/i.test(entry.name)) out.push(path.relative(root, full).replace(/\\/g, '/'));
  }
  return out;
}

export function loadCorpus(dir = CORPUS_DIR): CorpusChunk[] {
  const chunks: CorpusChunk[] = [];
  for (const rel of walkMd(dir).sort()) {
    const raw = fs.readFileSync(path.join(dir, rel), 'utf8');
    chunks.push(...chunkCorpusFile(raw, rel));
  }
  return chunks;
}

export function searchCorpus(query: string, topK = 3, policy: CorpusPolicy = { publicEnabled: true }) {
  return rankCorpus(loadCorpus(), [], query, topK, policy);
}
