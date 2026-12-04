---
name: vps-ops
description: >-
  Live VPS, SQLite, Caddy, gVisor card-sandbox, and Cloudflare DNS queries and guardrails:
  dual-process topology, two-phase SQLite migrations, staging/prod shared-QQ isolation,
  and 5-layer gVisor HTML-to-PNG sandbox redlines.
---

# VPS Ops（自托管运行时、SQLite、Caddy 与 gVisor 沙箱红线）

无维护者授权，禁改/重启生产 VPS、SQLite、Caddy、Secrets、DNS 或沙箱容器。CF Workers/DO/D1/R2/Workflows/Queues/Access/AI Gateway 已下线，仅保留 Cloudflare 灰云 DNS 与邮件解析。

## 实时查询（禁缓存快照）

- **服务**：`systemctl status qqbot-app@prod qqbot-app@staging qqbot-connector@prod qqbot-connector@staging qqbot-sandboxd caddy`
- **健康/版本**：`curl -s https://<your-site>/api/version`、`curl -s http://127.0.0.1:4100/healthz`、`curl -s http://127.0.0.1:4200/healthz`
- **SQLite（只读）**：`sqlite3 -readonly /srv/qqbot/<env>/db/qqbot.sqlite "SELECT name FROM sqlite_master WHERE type='table';"`
- **沙箱/DNS**：`docker ps`、`curl --unix-socket /run/qqbot-sandbox/sandbox.sock http://localhost/healthz`、`dig +short <your-site>`

**无权限或失败立刻停下请用户执行，禁猜测线上状态。**

## 双进程拓扑、SQLite 迁移与永久留存

- `qqbot-app@<env>`（`src/server/qqbot-app.ts`，prod `:4100` / staging `:4200`）：统一承接网关、内容 Webhook、Cron、Workflow/队列状态机（`kv_state`）与群 Agent，禁再拆独立 worker 进程。
- `qqbot-connector@<env>`（`src/server/qqbot-connector.ts`，prod `:4101` / staging `:4201`）：Mac mini WS `/connect`、`/act`、`/media` 与 `router-state.sqlite`。
- **SQLite WAL + `FsR2Bucket`**：`node:sqlite` + `gateway/migrations/*.sql`（保持 `MAX_MIGRATED_TABLES = 94`）。改迁移后跑 `node gateway/scripts/sync-migration-list.mjs`。
- **两阶段零停机迁移**：① 兼容（加表/可空列/索引）→ **先迁后发**；② 不兼容（`DROP`/`RENAME`）→ 同 PR 先删读写标**「先部署、后迁移」**，prod 运行后再迁。合入不兼容迁移前 `main` 不得有未应用迁移。
- **永久留存**：群图片（`MEDIA_BUCKET`）、卡片图与完整 LLM trace 默认永久留存供 eval/回放，**禁用 `qqbot-media-prune@.timer`**（仅私聊一次性文件读后即删）。
- **账本**：禁删 `cloud_report_runs`（含 `delivery_*`），核对未发后走 `scripts/cloud-report-recover.ts`。

## Staging / 生产共用 QQ 号与 Caddy 隔离

- 两环境**共用同一 bot QQ 号**：staging 设 `ENVIRONMENT=staging`，由 `connector/host/policy.js` 强拦（群限测试群；私信限 10 分钟内私聊过 bot 者；绑定码带 `S-` 前缀互不串联）。
- Caddy（`network_mode: host`）以 `basic_auth` 护 `<your-staging-host>`，仅放 `/mcp`、`/oauth/*`、`/.well-known/*`、`/api/version`，清伪造 `CF-Connecting-IP`/`Cf-Access-*`；`ROBOTS_NOINDEX=1`，`UMAMI_*` 留空（验收 `UMAMI_DEBUG=1`）。禁在 staging 复用 prod 密钥、`qqbot.sqlite` 或 `/srv/qqbot/prod`。

## gVisor 卡片沙箱 5 层隔离（`deploy/sandbox/`）

- **`qqbot` 绝不加入 `docker` 组**：仅经 `qqbot-sandboxd`（`InaccessiblePaths=/etc/qqbot /srv/qqbot`、`ProtectHome=true`）暴露 `/run/qqbot-sandbox/sandbox.sock`（`GET /healthz`、`POST /render-html`）。
- **容器隔离**：每次一次性 `--runtime=runsc --network=none --read-only --cap-drop=ALL --security-opt=no-new-privileges:true --user=65534:65534 --memory=1g --cpus=1 --pids-limit=128`，**零宿主机 `-v` 挂载**，`stdin`/`stdout` 传 PNG，15s 超时强杀，并发上限 3（超载返 `503` 退回纯文本）。
- **防外联与投递**：镜像内置 Chromium/Noto/Mermaid/KaTeX，`page.route` 拦非 `about:blank`/`data:image/`。仅群聊且配 `SANDBOX_SOCKET` 时暴露 `render_card_image`（每轮最多 2 次）；PNG 存 `MEDIA_BUCKET` + MinIO `qqbot-archive`，WS 只传 `r2Key`（禁传本机路径/外链/base64），由 `connector/lib/mode.js` 校验。
