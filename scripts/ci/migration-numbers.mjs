// gateway/migrations 编号唯一性检查（#1516）。
// 同号文件并存时 wrangler 的应用顺序不确定。只检查唯一性和文件名格式，不要求编号连续：
// 0010、0011、0061–0063 是历史空号。
import fs from 'node:fs';

const NAME = /^\d{4}_[a-z0-9_]+\.sql$/;

// 已部署、不可改名的历史同号。只允许这一条；新增条目要改本文件和测试，并在 PR 里说明理由。
export const HISTORICAL_DUPLICATES = {
  '0014': ['0014_dashboard_store.sql', '0014_projection_revision.sql'],
};

export function migrationNumberProblems(dir) {
  const problems = [];
  const groups = new Map();
  for (const name of fs.readdirSync(dir).filter(n => n.endsWith('.sql') || /^\d/.test(n)).sort()) {
    if (!NAME.test(name)) {
      problems.push(`${name}: 迁移文件名必须匹配 ^\\d{4}_[a-z0-9_]+\\.sql$`);
      continue;
    }
    const num = name.slice(0, 4);
    groups.set(num, [...(groups.get(num) ?? []), name]);
  }
  for (const [num, files] of groups) {
    const allowed = HISTORICAL_DUPLICATES[num] ?? [];
    const extra = allowed.length ? files.filter(f => !allowed.includes(f)) : files;
    const clash = allowed.length ? (extra.length ? files : []) : files;
    if (files.length > 1 && clash.length) {
      problems.push(
        `迁移编号 ${num} 重复：${files.join('、')}。请 merge 最新 main，取当前最大编号 +1 重命名你新增的文件。`,
      );
    }
  }
  return problems;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const problems = migrationNumberProblems(new URL('../../gateway/migrations/', import.meta.url).pathname);
  for (const p of problems) console.error(p);
  process.exit(problems.length ? 1 : 0);
}
