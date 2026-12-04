---
name: external-boundaries
description: >-
  Live CLI/API queries and invariants for Joye-Co/jiajia-mcp vendored schemas, Mac mini NapCat
  qqbot_strict_image_read patch, Resend/DNS mail, Langfuse, Umami, and AI providers.
---

# External Boundaries（外部查询与跨边界红线）

外部配置、配额、价格与版本经已认证 CLI/API 实时查询，禁写 Markdown；**未认证时立刻停下请用户登录，禁猜测。**

## 实时查询

- **上游 MCP**：`gh release list -R Joye-Co/jiajia-mcp`、`gh api repos/Joye-Co/jiajia-mcp/contents/schema?ref=<tag>`
- **Resend / DNS**：`dig TXT resend._domainkey.mail.<domain>`、`dig MX|TXT send.mail.<domain>` 或 Resend/CF API
- **Umami**：授权跑 `pnpm analytics:summary` 或查 API；凭据**禁进 Worker**（日快照走 `analytics-snapshot.yml`）
- **Langfuse（自托管 VPS）**：授权 env/SDK 查 trace/数据集；地址密钥不进仓
- **AI 提供方**：模型 ID、回退链与限流读 `src/` 与环境变量，不缓存价格/模型表

## 红线 1：`gateway/vendor/jiajia-mcp/` 只读锁

- 保留 vendored JSON（避 Workers Builds 外网依赖），由 `source.json` SHA-256 与 `gateway/test/mcp-vendor.test.js` 锁死。
- **禁在本仓直改 `gateway/vendor/jiajia-mcp/*.json`**。改契约先在 `Joye-Co/jiajia-mcp` 打 tag，按 `README.md` 整份覆盖并更新 `source.json`（未入 tag 留 `notInTag` 且锁哈希）。
- `/llms.txt`、`/mcp.md` 与工具清单直读 vendored JSON；禁泄私有仓或原 QQ 昵称。

## 红线 2：Mac mini NapCat 补丁（`qqbot_strict_image_read`）

`see_image` 与群文档依赖评审过的 NapCat 4.18.19 strict 补丁（`native-strict/`），**禁改用 `enableLocalFile2Url`、`get_file`、URL 动作、文件名别名或全局搜索绕过**：
- **入参**：严限 3 项（`group_id`、`message_id`、`file`：1–512 可见字符，禁 `file:`/`http(s):`/`data:`/`base64:` 与 `/` `\`），多一少一均拒。
- **核对链（失败返固定码不读字节）**：短 ID 映射确认 `chatType=2` 且 `peerUid==group_id` → 拉原生消息（5s）→ **恰好 1 个** `picElement` 匹配 `file`（重名/非图拒）→ `≤ 15 MiB` → `downloadMedia`（60s）→ 普通文件/无符号链接/大小/MD5/魔数（PNG/JPEG/GIF/WebP/BMP）→ 下载前后二次校验元素未变。
- **禁走 `secure-read.py`**：它会删已读文件，而图片在 QQ 缓存须保留；须由 Node 在 `realpath` 一致且 `O_NOFOLLOW` 下直读并校验 dev/inode/size/mtime 不变。返 `{ version, size, sha256, base64 }`，转发程序换 R2 引用，base64 不出本机。
- **并发与升级**：单图锁（与文档锁分离），`busy`/未装补丁才退 `get_image`；升级走 `native-strict/upgrade-reviewed.py`（`check`→停机→`apply`/`rollback`），三文件非原子，禁运行态 apply 与删备份。

## 红线 3：邮件、埋点与文档隐私

- **邮件/DNS**：4 条 DNS 须 **DNS only**；Resend 名相对**根域名**（如 `resend._domainkey.mail`），勿多拼 `mail`。正文只放公开内容，**禁放原话、昵称/化名或邮箱（含收件人）**；登录令牌放 `#token=` 免入 Traces；订阅与登录共用 Resend 日额度须留余量。
- **Umami**：`q` 脱敏邮箱与 ≥5 位数字；`/admin*` 不报（`umamiBeforeSend` 返 `false`）；仅留合规 `utm_*`。
- **文档轮次**：纯内存+不透明句柄，正文禁落日志、D1 公开表或评测集；撤回即吊销缓存。
