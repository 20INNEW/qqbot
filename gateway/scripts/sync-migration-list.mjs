// #1579: regenerates lib/migrations.js from migrations/*.sql. Usage (from gateway/): node scripts/sync-migration-list.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const gateway = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const migrationFiles = () => fs.readdirSync(path.join(gateway, 'migrations')).filter((f) => f.endsWith('.sql')).sort();
export const migrationListSource = (names) =>
  '// #1579：仓库里的 D1 迁移文件名，按编号。Worker 的定时任务拿它和库里的 d1_migrations 对比，发现部署的代码比库新。\n' +
  '// 不要手改：加迁移后运行 `node scripts/sync-migration-list.mjs`（gateway/ 下），gateway/test/migrations-check.test.js 核对它和 migrations/ 目录一致。\n' +
  `export const MIGRATIONS = Object.freeze(${JSON.stringify(names, null, 2)});\n`;

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  fs.writeFileSync(path.join(gateway, 'lib/migrations.js'), migrationListSource(migrationFiles()));
  console.log(`lib/migrations.js: ${migrationFiles().length} migrations`);
}
