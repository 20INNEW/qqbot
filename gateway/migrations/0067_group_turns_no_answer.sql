-- #1200: group_agent_turns.no_answer，同 0066 里 web_agent_turns 的那一列。Schema only. Never edit an applied file.
-- 回答已送出但明确说没找到/不知道时为 1（src/knowledge-gap/no-answer.ts）；失败、超时、被拒不算。向后兼容：先迁移、再部署代码。
ALTER TABLE group_agent_turns ADD COLUMN no_answer INTEGER NOT NULL DEFAULT 0 CHECK(no_answer IN (0, 1));
