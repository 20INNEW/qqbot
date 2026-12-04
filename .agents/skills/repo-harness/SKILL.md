---
name: repo-harness
description: >-
  Documentation, comment, skill, and PR/Issue hygiene rules for this repository. Use when deciding
  whether to document a constraint, writing comments or skills, reviewing PR hygiene, or redacting
  issues and screenshots.
---

# Repo Harness（仓库轻量规范与防腐化规则）

本仓库采用**零缓存轻量 Harness**：没有 `docs/` 目录，所有知识按“真相来源”分层存放。

## 三条核心公理

1. **本地真相 = 代码**：源码、类型、`package.json`、`deploy/`、`gateway/migrations/` 与测试即权威。
2. **外部真相 = 实时查询**：云平台、GitHub、第三方服务与上游仓库状态必须用已认证 CLI/MCP 实时查询；未登录或不可用时立刻停下请用户认证，严禁猜测。
3. **Markdown 准入白名单**：只允许写四类内容：
   - 外部状态查询指针（用什么 CLI/命令查、怎么验）；
   - 代码和 CLI 看不出来的**负面不变量**与不可见爆炸半径护栏；
   - 当前态产品定位与明确不做（见 `product-knowhow`）；
   - 人机协作元规则（流程、脱敏、模板）。

## 严禁写入 Markdown 的内容

- 复述代码实现、函数职责、字段清单、API 路由表或 D1 表清单；
- 复制 `package.json` 的 `pnpm` 脚本清单或测试列表；
- 缓存外部平台的配置快照、配额数字、价格或历史版本号；
- 写 PR 决策日记（`### 决定 (#xxx)`）、历史里程碑或已退役开关的怀旧说明；
- 在 `docs/` 目录下创建任何文件（`pnpm ci:hygiene` 直接报错）。

## 知识去哪儿

| 知识类型 | 正确落点 |
| --- | --- |
| 某行/某段代码易被“顺手改坏”的局部原因 | 代码正上方 ≤ 3 行内联注释，直接写清 Why 与约束 |
| 可机械验证的不变量（索引、权限、隔离、契约） | 写进自动化测试或 `scripts/ci/` 门禁，不写成散文 |
| 跨模块负面不变量、外部查询指针、运维红线 | 原地更新 `.agents/skills/<name>/SKILL.md`（保持当前态、不超字节上限） |

## 防腐化机械门禁（`pnpm ci:hygiene`）

修改仓库元文件或测试结构前，了解 `scripts/ci/check-hygiene.mjs` 守住的单向棘轮：
- **零文档蔓延（0-doc repo）**：`docs/` 与白名单外子目录 `.md`（含各子包 `README.md`）均禁止存在；
- **体积硬上限**：`AGENTS.md`、`CONTRIBUTING.md` 及各新增 `SKILL.md` 均受 UTF-8 字节上限门禁约束；
- **测试防膨胀**：根 `package.json` 的 `test:*` 冻结，新增 `test/` 须用 `node:test`，禁止新增 `readFileSync` 爬取 `src/`，存量白名单与 D1 迁移表数只减不增；
- **目录隔离**：根目录 `src/` 与 `test/` 禁止引用 `dashboard-ui/`。

## PR / Issue 与脱敏速查

- 创建/更新 Issue 与 PR（含 `gh` CLI / API）须套用 `.github/` 模板；清理占位符与模板注释。
- 证据标明等级（已复现/源码确认/推测）与完整 SHA permalink（`blob/<SHA>/path#Lx-Ly`），不用漂移的 `main` 链接。
- 脱敏检查：不含真实群号、QQ 号、邮箱、密钥、个人路径/域名、公司名；不含 `claude.ai/code/session_` 链接；前端截图只用 `mock-api-server.mjs` 合成数据。
- 改了用户可感知的站内功能：同步更新 `src/site-knowledge.ts` 并运行 `pnpm site-knowledge`。
- PR 验证只写实际跑过的命令与结果；未跑项如实列入「需要确认」。
