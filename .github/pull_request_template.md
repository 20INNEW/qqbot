<!--
提交前请阅读 CONTRIBUTING.md，并确保已脱敏（无真实群号、QQ 号、邮箱、密钥或个人路径；UI 截图仅使用 mock 合成数据）。
-->

## 变更说明
<!-- 简述本 PR 解决的问题或改动内容。 -->

Closes #

## 验证方式
- [ ] `pnpm typecheck`
- [ ] `pnpm ci:hygiene`
- [ ] 相关离线测试（例如 `pnpm test` 或 `pnpm --dir dashboard-ui test`）

## 部署 / 迁移注意
<!-- 是否涉及 config.example.json / deploy/vps/env.example / gateway/migrations/ 或线上开关？无则填“无”。 -->
无

## 隐私与规范自检
- [ ] 未包含真实密钥、配置、QQ 号、群号、邮箱或个人路径
- [ ] 未创建 `docs/` 或白名单外的子目录 `.md` 文档
- [ ] 非 `release/` 分支未修改 `release-announcement.json` 与 `release-notes/`
- [ ] 如改动用户可感知的站内功能，已同步 `src/site-knowledge.ts` 并运行 `pnpm site-knowledge`
