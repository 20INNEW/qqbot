---
name: release-ops
description: >-
  Release promotion, release/ branch lock, release-announcement.json and release-notes/ rules,
  forced-command VPS SSH deployment, and release_ledger idempotency/no-auto-retry redlines.
---

# Release Ops（发版、自动部署、公告与账本红线）

无维护者授权，禁推 `production`、触发发版部署工作流或调生产公告接口。

## 实时查询

`gh` 未登录立刻停下请用户 `gh auth login`，禁猜测：
- 待发差异：`git fetch origin && git log origin/production..origin/main --oneline`
- 只读预检：`pnpm release`（不加 `--yes`，查 `/api/version`、待迁 SQL、公告与变更范围）
- Release/CI：`gh release list`、`gh release view <tag>`、`gh run list --workflow deploy-staging.yml|release-deploy.yml|release-tag.yml`
- 线上核对：`curl -s https://<your-site>/api/version`（核对 `commit` 与 `migrations.missing === 0`）

## `release/` 分支锁（CI 门禁）

- **普通 PR 禁改** `release-announcement.json` 与 `release-notes/`；用户可见改动只写 PR「发布说明」。
- 推 `production` 前由维护者开 `release/<slug>` PR 作为合入 `main` 最后一笔提交（看分支前缀，不看 label）。
- 单 `release/` PR 最多新增 **1 个** `release-notes/v<semver>.md`；改 `release-announcement.json` 须同时新增或补改版本文件。

## `release-announcement.json` 规范

- 单对象或按序数组：`{ "id": "<唯一不可变 ID>", "enabled": true, "text": "简短中文说明" }`。
- **只追加不改旧**：留所有未发条目，每次新 ID，禁改/复用旧 ID，不作历史日志。
- **字数**：含前缀 `更新提醒：` 建议 60–120 Unicode 字符，**硬上限 150**。只写已验证公开行为，禁由 commit 或私密报告生成。
- **禁含**：Markdown、@、回复段、链接、实现细节、内部 ID/diff/路径/凭据/邮箱/QQ/私有仓或公司信息（允许「管理员」与 `/stop` 仅管理员可用）。
- 合前必跑：`pnpm exec tsx scripts/validate-release-announcement.ts` 与 `pnpm test:release-announcement`。

## `release-notes/v<semver>.md` 与自动 Tag

- 文件名即 tag：`v<major>.<minor>.<patch>`（可带 `-<prerelease>`，无 `+build`），放 `release-notes/` 顶层。
- Front matter 只认：`name`（默认版本号）、`prerelease`（默认 `true`）、`date`（`YYYY-MM-DD` 北京发版日；**必写**，`/updates` 与订阅邮件依赖，缺则不发邮件）。正文面向公开用户。
- `release-tag.yml` 只看 `production` push **新增**文件（`--diff-filter=A`）：0 跳过，1 建 tag/Release，>1 失败；已有 tag 跳过不移动。**禁补建历史缺失文件**（如 `v0.2.3.md`）。

## VPS SSH 门控部署与 `release_ledger` 铁律

- `deploy-staging.yml`（随 `main` 部署 `/opt/qqbot/staging`）、`release-deploy.yml`（随 `production` 部署 `/opt/qqbot/prod` 并跑 Option A 公告）与 `release-tag.yml` 固定 `ubuntu-24.04`，**禁读 `CI_RUNS_ON` 或走自托管池**。
- SSH 强制门控仅放行 `deploy (staging|prod) [<sha>]`（见 `deploy/vps/qqbot-vps-deploy.sh`）：按环境持 `flock`、校验归属远端分支、增量安装/编前端/gVisor PNG 冒烟晋升镜像/按需重启 `qqbot-connector@<env>` 并更新 `GIT_COMMIT`，健康检查（`/healthz` + `/api/version`）失败**自动回滚代码**。兼容迁移须在切流前手动/按序就绪。
- 推 `production` 前确认 staging `commit` 一致且 `migrations.missing === 0`。公告发布失败即停，**禁自动回滚已发公告**。
- **`release_ledger`**：先写 `sending`，收到 ACK 才记 `sent`；严格保序，遇 `failed`/`unknown`/`held` 即停。`sending`/`unknown` 行**绝不自动重试**——须人工查日志与 QQ 群历史后再恢复。**禁删/清空 `release_ledger` 行来测试或重发。**
