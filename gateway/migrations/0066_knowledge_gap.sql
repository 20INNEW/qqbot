-- #1200: 知识缺口池第一阶段（埋点）。Schema only. Never edit an applied file.
-- 周表 knowledge_gap_signals 和回答反馈 answer_feedback 已在 0057_knowledge_gap_weekly / 0058_answer_feedback，这里不再建表。
-- no_answer: 回答结束时由规则判断（src/knowledge-gap/no-answer.ts）。1 = 回答已送出但明确说没找到/不知道；
--   超时、模型失败、被拒不算（status 已经分开记录），这样"内容缺失"和"服务失败"分得开。
-- group_agent_turns 的同名列在 0067。向后兼容：先迁移、再部署代码；旧代码不读这个列。
ALTER TABLE web_agent_turns ADD COLUMN no_answer INTEGER NOT NULL DEFAULT 0 CHECK(no_answer IN (0, 1));
