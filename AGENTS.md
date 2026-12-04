# Repository Harness

人机共用流程、模板与脱敏规则见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## Truth Hierarchy

1. **本地 = 代码**：源码、类型、`package.json`、`migrations/`、`deploy/` 与测试即真相。禁复述代码、列脚本或写决策日记（`### 决定 (#xxx)`）。
2. **外部 = 实时查询**：VPS/systemd/SQLite/Caddy、GitHub、Langfuse、Resend、Umami 与 AI 提供方须经 CLI/MCP 实时查询，禁缓存快照。**未登录或不可用时立刻停下请用户处理，禁猜测。**

## Redlines

- 无维护者授权，禁部署/改生产（VPS 服务、SQLite、Sandbox、Secrets、DNS）或加入 `docker` 组。
- 非 `release/` 分支禁改 `release-announcement.json` 与 `release-notes/`。
- 改用户可感知站内功能须同步 `src/site-knowledge.ts` 并跑 `pnpm site-knowledge`。

## Skills

- [product-knowhow](.agents/skills/product-knowhow/SKILL.md)：定位、用户、北极星、不做清单、默认上线
- [repo-harness](.agents/skills/repo-harness/SKILL.md)：准入规则、防腐化棘轮、PR 脱敏
- [vps-ops](.agents/skills/vps-ops/SKILL.md)：VPS 拓扑、SQLite 迁移、staging 隔离、gVisor 沙箱
- [release-ops](.agents/skills/release-ops/SKILL.md)：发版、`release/` 锁、VPS 门控部署、`release_ledger`
- [external-boundaries](.agents/skills/external-boundaries/SKILL.md)：`jiajia-mcp` 锁、NapCat 补丁、邮件/埋点隐私
- [ci-check](.agents/skills/ci-check/SKILL.md)：通用 CI 剖析与测试巡检
