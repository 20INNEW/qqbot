# jiajia-mcp 的工具定义（vendored 拷贝）

这几份 JSON 原样拷自 Joye-Co/jiajia-mcp 某个 tag 的 `schema/` 目录，来源和每个文件的 sha256 记在 `source.json`。工具定义和对外契约以 jiajia-mcp 为准（jiajia-mcp#6），`/mcp` 的 `tools/list`、`prompts/list` 直接读这里，`initialize` 和 `server/discover` 的 `instructions` 读 `instructions.json`，测试用这里的 `outputSchema` 校验真实返回、用 `safety-cases.json` 测返回内容的安全处理。

**不要在这里改。** `test/mcp-vendor.test.js` 校验每个文件的 sha256 和 `source.json` 一致，目录里也不能多出没登记的文件。字段名或说明要改，回 jiajia-mcp 改、打下一个 tag，再按下面的步骤整份覆盖。

`source.json` 的 `notInTag` 列出还没进入当前 tag 的文件（现在是 `instructions.json`，#1617）。这些文件的字节同样被 sha256 锁住，只是不能假装来自 `v0.1.0-rc.4`。升级时不要用旧 tag 覆盖它们。tag 里有了对应的 `schema/` 文件之后，把文件名从 `notInTag` 去掉，再整份覆盖。

这份拷贝是有意保留的，不管 jiajia-mcp 是否公开：Workers Builds 只装 gateway 的依赖，拷贝加 sha256 校验不增加构建时的外部依赖（跨边界同步红线见 [.agents/skills/external-boundaries/SKILL.md](../../../.agents/skills/external-boundaries/SKILL.md)）。

## 升级到新的 tag

在 jiajia-mcp 的检出里（`<tag>` 换成新 tag，`<qqbot>` 换成本仓库路径）：

```bash
for f in tools prompts compat safety-cases; do git show <tag>:schema/$f.json > <qqbot>/gateway/vendor/jiajia-mcp/$f.json; done
# tag 含 schema/instructions.json 时，把 instructions 加进上面的循环，并删掉 source.json 的 notInTag。
git rev-parse <tag>^{commit}
shasum -a 256 <qqbot>/gateway/vendor/jiajia-mcp/*.json
```

把新的 tag、提交和各个哈希写进 `source.json`（不要把 `source.json` 自己的哈希写进去），然后运行 `node --test test/mcp.test.js test/mcp-vendor.test.js`。
