// staging Worker 的自动部署清单和防误发校验（#1133）。纯 node、零依赖：Workers Builds 的构建机上不装根依赖也能跑。
// 清单是控制台配置的来源；构建配置在 Cloudflare 控制台（或 Builds API），仓库里不放凭据也不远程部署。2026-11-17 按本清单配好（#1732）。
//   node scripts/staging-builds.mjs guard <worker>      构建前校验：部署命令会部署到的 Worker 名必须以 -staging 结尾，否则退出码 1。
//   node scripts/staging-builds.mjs paths <worker>      打印该 Worker 在控制台里填的构建监听路径（`dir/*` 形式）。
//   node scripts/staging-builds.mjs settings <worker>   打印该 Worker 在控制台里填的全部构建设置（JSON，同 Builds API 的 production_settings）。
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// 构建都以仓库根为根目录，所以每条部署命令都带 --config；不能统一加 --env staging：connector 顶层是生产，其余顶层是 staging。
// 根目录统一后监听路径也以仓库根为准，没有「相对哪个目录」的歧义（#1732）。
// install：只有 group-agent 打包根目录的 node_modules；其余 4 个只 import 相对路径和 node:/cloudflare: 内置模块，
// 构建时设 SKIP_DEPENDENCY_INSTALL，不装根目录的整份依赖。
// watch 里 src/ 的条目由 importClosure 校验（test/scripts/staging-builds.ts），别的 Worker 打包了新的 src 文件时测试会要求补上。
const COMMON_WATCH = ["package.json", "pnpm-lock.yaml"];
export const STAGING_WORKERS = [
  { worker: "qqbot-connector-staging", config: "connector/wrangler.jsonc", deploy: "npx wrangler deploy --env staging --config connector/wrangler.jsonc", install: false,
    watch: ["connector/**", "src/accounts/**", "src/db/rate-counters.ts", "src/db/sql.ts", "src/answer-feedback-rules.js", "src/control-command-rules.js", "src/fortune-mute.js", "src/group-trigger.js",
      "src/interview-intent.js", "src/model-aliases.js", "src/rate-limit.js", "src/repeat-streak.js"] },
  { worker: "qqbot-group-agent-staging", config: "group-agent/wrangler.jsonc", deploy: "npx wrangler deploy --config group-agent/wrangler.jsonc", install: true,
    watch: ["group-agent/**", "src/**", "connector/lib/**", "content-webhook/lib/**", "gateway/lib/**", "reports/lib/**", "scheduler/lib/**"] }, // 入口 import 闭包覆盖 src/ 的大部分，逐文件列不如整目录；闭包是静态 import 的超集，宁多勿漏
  { worker: "qqbot-reports-staging", config: "reports/wrangler.jsonc", deploy: "npx wrangler deploy --config reports/wrangler.jsonc", install: false, watch: ["reports/**"] },
  { worker: "qqbot-scheduler-staging", config: "scheduler/wrangler.jsonc", deploy: "npx wrangler deploy --config scheduler/wrangler.jsonc", install: false,
    watch: ["scheduler/**", "connector/lib/**", "src/accounts/membership.js"] },
  { worker: "qqbot-content-webhook-staging", config: "content-webhook/wrangler.jsonc", deploy: "npx wrangler deploy --config content-webhook/wrangler.jsonc", install: false,
    watch: ["content-webhook/**"] },
];

// JSONC → JSON：去掉字符串外的注释和尾逗号。
export function parseJsonc(text) {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      i = text.indexOf("*/", i + 2) + 1;
    } else out += c;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

// 部署命令实际会部署的 Worker 名，规则同 wrangler：--env 有自己的 name 用它，否则 `<顶层名>-<env>`。
export function deployTarget(deploy, defaultConfig, root = ROOT) {
  const tokens = deploy.trim().split(/\s+/);
  const flag = (name) => {
    const i = tokens.findIndex((t) => t === name || t.startsWith(`${name}=`));
    if (i < 0) return undefined;
    return tokens[i].includes("=") ? tokens[i].split("=")[1] : tokens[i + 1];
  };
  const config = flag("--config") ?? defaultConfig;
  const env = flag("--env") ?? flag("-e");
  const resolvedPath = existsSync(join(root, config))
    ? join(root, config)
    : (config.endsWith("wrangler.jsonc") && existsSync(join(root, config.replace(/wrangler\.jsonc$/, "wrangler.example.jsonc")))
      ? join(root, config.replace(/wrangler\.jsonc$/, "wrangler.example.jsonc"))
      : join(root, config));
  const cfg = parseJsonc(readFileSync(resolvedPath, "utf8"));
  if (!env) return cfg.name;
  const block = cfg.env?.[env];
  if (!block) throw new Error(`${config} 没有 env.${env}`);
  return block.name ?? `${cfg.name}-${env}`;
}

export function guard(worker, root = ROOT) {
  const entry = STAGING_WORKERS.find((w) => w.worker === worker);
  if (!entry) throw new Error(`未知的 staging Worker：${worker}`);
  const target = deployTarget(entry.deploy, entry.config, root);
  if (!target.endsWith("-staging")) throw new Error(`部署命令「${entry.deploy}」会部署到 ${target}，不是 -staging Worker，已拒绝`);
  if (target !== worker) throw new Error(`部署命令会部署到 ${target}，和控制台的项目名 ${worker} 不一致，已拒绝`);
  return target;
}

// 入口文件静态 import/export 出去的相对路径闭包（不含 node_modules），用来核对监听路径没漏掉打包进去的 src/ 文件。
export function importClosure(entry, root = ROOT) {
  const seen = new Set();
  const stack = [entry];
  while (stack.length) {
    const file = stack.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    const text = readFileSync(join(root, file), "utf8");
    for (const m of text.matchAll(/(?:^|[\s;])(?:import|export)\s[^"';]*?from\s*["'](\.[^"']+)["']|(?:^|[\s;])import\s*["'](\.[^"']+)["']|import\(\s*["'](\.[^"']+)["']\s*\)/gm)) {
      const spec = m[1] ?? m[2] ?? m[3];
      const base = normalize(join(dirname(file), spec));
      const candidates = [base, base.replace(/\.js$/, ".ts"), base.replace(/\.js$/, ".mts"), `${base}.ts`, join(base, "index.ts")];
      const hit = candidates.find((c) => /\.(m?[jt]s|json)$/.test(c) && existsSync(join(root, c)));
      if (hit) stack.push(hit);
    }
  }
  return [...seen].map((f) => relative(".", f)).sort();
}

export function watchMatches(patterns, file) {
  return patterns.some((p) => (p.endsWith("/**") ? file.startsWith(p.slice(0, -2)) : file === p));
}

export function watchPaths(worker) {
  const entry = STAGING_WORKERS.find((w) => w.worker === worker);
  if (!entry) throw new Error(`未知的 staging Worker：${worker}`);
  return [...entry.watch, ...COMMON_WATCH];
}

// 控制台的监听路径：Cloudflare 文档只写了单个 `*`（匹配零个或多个字符），没写 `**`，所以 `dir/**` 填成 `dir/*`。
export function consolePaths(worker) {
  return watchPaths(worker).map((p) => (p.endsWith("/**") ? p.slice(0, -1) : p));
}

// 控制台「Build」里要填的全部设置，字段名同 Builds API 的 production_settings。分支 main、关预览。
export function consoleSettings(worker) {
  const entry = STAGING_WORKERS.find((w) => w.worker === worker);
  if (!entry) throw new Error(`未知的 staging Worker：${worker}`);
  return {
    root_directory: "/",
    build_command: `node scripts/staging-builds.mjs guard ${worker}`,
    deploy_command: entry.deploy,
    path_includes: consolePaths(worker),
    path_excludes: [],
    environment_variables: entry.install ? {} : { SKIP_DEPENDENCY_INSTALL: { value: "1", is_secret: false } },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, worker] = process.argv.slice(2);
  try {
    if (cmd === "guard") console.log(`ok: 部署目标 ${guard(worker)}`);
    else if (cmd === "paths") console.log(consolePaths(worker).join("\n"));
    else if (cmd === "settings") console.log(JSON.stringify(consoleSettings(worker), null, 2));
    else throw new Error("用法：staging-builds.mjs guard|paths|settings <worker>");
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
