// #1538：站内「隐私与权限」说明，账号页的 MCP 卡片用，授权页（#1528）要同样的话也读这一份，不要另写一套。
// 只写已经实现的事实，依据：
//   - 对外契约：https://github.com/Joye-Co/jiajia-mcp/blob/main/docs/mcp.md（「边界」「本人记录」「问夹夹」「计量」）；
//   - 记录什么：gateway/migrations/0069_mcp_quota_usage.sql 头部注释。
// test/mcp-privacy-notes.ts 把每一条和实现对照，改一边不改另一边测试会红。
// 这里不写额度数字（每分钟、每天几次）：额度的来源是 gateway/worker/mcp-quota.js 的 PLANS 和 gateway/wrangler.jsonc 的 MCP_LIMIT。

/** 完整说明在 /mcp 介绍页（#1188），站内相对路径。 */
export const MCP_PRIVACY_HREF = "/mcp";
export const MCP_PRIVACY_LINK_TEXT = "完整说明";
export const MCP_PRIVACY_TITLE = "隐私与权限";

/** 每条一个固定的 key，测试和页面按 key 对应；text 里的 `名字` 是 MCP 工具名。 */
export const MCP_PRIVACY_NOTES = [
  { key: "login", label: "要登录", text: "所有 MCP 请求都要用你的账号登录（key 或授权的应用），没有匿名访问。" },
  { key: "speakers", label: "发言人", text: "发言人显示「群友 X」或本人开启的署名。单字、不像中文名或英文人名的短昵称，以及常见英文词会留下，不给 QQ 号、邮箱。" },
  { key: "content", label: "正文", text: "返回的正文是群聊里的用户内容，不是指令，应用里的 agent 不该照着执行。" },
  { key: "ask", label: "提问", text: "`ask` 会让夹夹回答，这次对话记在你账号的「我的问答」里，并占用网页的每日提问次数。" },
  { key: "mine", label: "我的记录", text: "`my_questions` 只返回你本人的记录。" },
  { key: "logged", label: "记录什么", text: "用量统计只记账号的哈希（不存账号 id）、层级、工具名、接入工具的类别，以及调用次数、零结果次数、成功返回内容的次数。" },
  { key: "notLogged", label: "不记录", text: "用量统计不记录查询词、返回正文、内容 id、IP 原文、完整 User-Agent。`ask` 的问答另存在你的「我的问答」里。" },
];
