import { SITE_BRAND } from '../brand/site-brand.ts'

/** Public architecture copy and figures (#1062). Counts are checked in test/architecture-page.test.ts. */

export const ARCHITECTURE_PATH = '/about/architecture' as const

/** Production Worker script names from each package's wrangler.jsonc (env.production or top-level). */
export const PRODUCTION_WORKER_NAMES = [
  'qqbot-dashboard',
  'qqbot-connector',
  'qqbot-group-agent',
  'qqbot-monitor',
  'qqbot-content-webhook',
  'qqbot-scheduler',
  'qqbot-reports',
] as const

export type Tone = 'cream' | 'blue' | 'purple' | 'amber' | 'rose' | 'green'

export type HeroStat = { value: string; detail: string }

export type ArchitectureFacts = { workerCount: number; entryCount: number; aiBotCount: number }

/** Headline numbers for the hero; the counts come from the lists below, not from literals. */
export function heroStats(f: ArchitectureFacts): HeroStat[] {
  return [
    { value: '1 群 1 DO', detail: '每个群一个 Durable Object 跑 agent 循环' },
    { value: String(f.workerCount), detail: '个 Worker 分工：接入、群聊、网站、调度…' },
    { value: String(f.entryCount), detail: '个入口：QQ 群、访客、登录用户、后台' },
    { value: `1 + ${f.aiBotCount}`, detail: `1 个人类负责人 + ${f.aiBotCount} 个 AI bot 协作开发` },
  ]
}

export const CORE_IDEAS = [
  { tag: '价值', tone: 'purple', title: '来源即价值', body: '不比「能对话」，比「有出处」：每条答案都回到原始群聊，只列模型实际用到的来源，闲聊不贴。' },
  { tag: '架构', tone: 'blue', title: '计算无状态', body: '群 DO 只跑 agent 循环，不存数据。记忆、存档、审核、日报全部读写 D1 + R2。' },
  { tag: '演进', tone: 'amber', title: '全量上云', body: '全部群聊、网站接口与定时任务都在 Cloudflare Workers 上运行；本地只留 NapCat 与薄转发程序接入 QQ。' },
] as const

/** Layered map. `local` boxes are dashed: they live on the local (Mac) relay side. */
export type DiagramBox = { title: string; sub: string; local?: boolean; hot?: boolean }
export type DiagramLayer = { id: string; label: string; sub: string; tone: Tone; boxes: DiagramBox[]; link?: string; below?: string }

export const LAYERS: DiagramLayer[] = [
  {
    id: 'edge', label: '接入层', sub: '本地接入端', tone: 'cream', link: '→', below: 'WebSocket',
    boxes: [
      { title: 'QQ', sub: '群消息 / 私聊绑定码', local: true },
      { title: 'NapCat', sub: 'QQ 协议端', local: true },
      { title: '转发程序', sub: '一条 WebSocket 连进云', local: true },
    ],
  },
  {
    id: 'compute', label: '计算层', sub: 'Cloudflare Workers', tone: 'blue', link: '⇄',
    boxes: [
      { title: 'connector', sub: '路由 DO：收事件、去重、下发送' },
      { title: 'group-agent', sub: '每群一个 DO，跑 agent 循环与定时任务', hot: true },
      { title: 'scheduler · reports', sub: 'cron → 刷新 / Workflow' },
    ],
  },
  {
    id: 'site', label: '网站', sub: SITE_BRAND.siteDomain, tone: 'purple', link: '→', below: '读写',
    boxes: [
      { title: '浏览器', sub: '访客 / 登录用户 / admin' },
      { title: 'dashboard（gateway）', sub: '静态页 + /api 直读 D1 / R2 + 网页夹夹' },
    ],
  },
  {
    id: 'store', label: '存储 / 模型', sub: '', tone: 'amber',
    boxes: [
      { title: 'D1', sub: 'SQLite：结构化数据、记忆、审核' },
      { title: 'R2', sub: '附件、会话日志、群文件、每轮记录' },
      { title: 'AI Gateway', sub: '默认 DeepSeek，可全局 / 按群切换' },
    ],
  },
]

export const MESSAGE_FLOW_STEPS = [
  { title: '群友 @夹夹', hint: 'QQ 群里提问，可带图 / PDF' },
  { title: 'NapCat', hint: '本地收到 QQ 事件' },
  { title: '转发程序', hint: '经 WebSocket 推上云' },
  { title: '路由 DO', hint: '去重，交给对应群' },
  { title: '群 DO', hint: '检索 D1/R2 + 调模型一轮' },
  { title: '原路返回', hint: '路由 DO → 转发 → NapCat' },
] as const

export const MESSAGE_FLOW_NOTE = { lead: '全部白名单群已上云', rest: '，均由云端群 DO 回答并经转发程序回发。', strong: '私聊问答已下线', tail: '，私聊只收账号绑定码。' } as const

export type WorkerCard = { glyph: string; tone: Tone; names: readonly string[]; line: string; meta: string }

export const WORKER_CARDS: WorkerCard[] = [
  { glyph: '接', tone: 'cream', names: ['qqbot-connector'], line: 'QQ 接入网关，路由消息与发送', meta: 'Router DO · D1 · R2 媒体 · /media' },
  { glyph: '群', tone: 'blue', names: ['qqbot-group-agent'], line: '每群一个 DO 跑 agent 回答 @ · 提炼 / 审核', meta: 'GroupAgent DO · D1 · R2 · cron · Queue' },
  { glyph: '站', tone: 'purple', names: ['qqbot-dashboard'], line: '网站入口 + 网页版夹夹', meta: 'D1 · R2 · 限流 · 静态资源 · → 群 Worker' },
  { glyph: '时', tone: 'amber', names: ['qqbot-scheduler'], line: '群成员身份定时刷新', meta: 'Scheduler DO · cron · → Router DO / D1' },
  { glyph: '报', tone: 'blue', names: ['qqbot-reports'], line: '日报 00:10 · 周报周一 00:20', meta: 'Workflow · → 群 Worker 生成 / 审核 / 发送' },
  { glyph: '监', tone: 'green', names: ['qqbot-monitor', 'qqbot-content-webhook'], line: 'NapCat 登录与转发程序心跳监控 · 博客部署事件入队', meta: 'Monitor DO · Queue 生产者（验签）' },
]

export const FLYWHEEL_STEPS = [
  { title: '存档', body: '群聊、文件、每轮回答写入 D1 / R2' },
  { title: '提炼', body: '定时 Workflow 做知识提炼、条目提炼' },
  { title: '审核', body: '精选提名、待审修订，管理员在 /admin 把关' },
  { title: '分发', body: '网站答案 / 话题 / 面经，日报周报推回群' },
] as const

export const FLYWHEEL_LOOP = { before: '循环：用户点', strong1: '「有用 / 没用」', mid: '、再次 @ 提问 → 新的语料回到第 1 步 · 北极星：', strong2: '每周从知识库得到答案的独立用户数' } as const

export const ENTRY_CARDS = [
  { tag: 'QQ 群', tone: 'blue', title: '@夹夹', body: '答问、读图 / MD / PDF、搜 30 天群聊、群文件检索回发、面经投稿、活动报名、日报周报' },
  { tag: '访客', tone: 'amber', title: '网站浏览', body: '一次搜索查答案、讨论、精华、面经；固定链接；免登录点「有用」；一次免费问夹夹' },
  { tag: '登录用户', tone: 'purple', title: '工作台', body: '问夹夹（可联网、附来源）、多对话串、绑定 QQ、贡献者署名与等级' },
  { tag: '管理员', tone: 'rose', title: '/admin', body: '全局或按群切换模型、话题目录、草稿与待审修订' },
] as const

export const IDENTITY_FLOW = [
  { title: '访客', note: '' },
  { title: '邮箱账号', note: '验证码登录' },
  { title: '群友', note: '网站发码 · QQ 私聊回传' },
] as const

export const IDENTITY_END = '已退群'

export const PIPELINE_STEPS = [
  { title: 'Issue', note: '已排期才做' },
  { title: 'PR + CI', note: '4 项必需检查' },
  { title: 'Forge', note: '审代码' },
  { title: 'Scout', note: '双宽度验界面' },
  { title: 'Tata', note: '整理确认卡' },
  { title: 'Joye', note: '合并', end: true },
] as const

export const RELEASE_ENVS = [
  { title: 'main', note: '合并即自动部署 staging', tone: 'amber' },
  { title: 'staging', note: '发送保护：只发测试群', tone: 'amber' },
  { title: 'production', note: '只快进 main，Joye 攒批发版', tone: 'dark' },
] as const

export const BOT_ROLES = [
  { glyph: 'J', tone: 'dark', name: 'Joye', role: '人类负责人', does: '拍板 · 部署 · 密钥' },
  { glyph: 'T', tone: 'purple', name: 'Tata', role: '产品', does: '确认卡' },
  { glyph: 'F', tone: 'blue', name: 'Forge', role: '开发', does: '审代码和测试' },
  { glyph: 'S', tone: 'amber', name: 'Scout', role: 'QA', does: 'staging 验界面' },
  { glyph: 'W', tone: 'rose', name: 'Watch', role: '运维', does: '告警' },
  { glyph: 'L', tone: 'green', name: 'Ledger', role: '数据', does: '指标' },
] as const

/** Everyone in BOT_ROLES except the human owner. */
export const AI_BOT_COUNT = BOT_ROLES.length - 1

export const TAKEAWAYS = [
  { title: '每会话一个有状态实例', body: '群 = DO，天然串行、隔离；状态外置到数据库' },
  { title: '接入层与 agent 解耦', body: '协议端 → 转发 → 路由，换平台只改接入' },
  { title: '先用好检索，再谈向量', body: '不自建向量检索，相关才引用，来源可回溯' },
  { title: '后台任务走 Workflow', body: '提炼、日报、清理都由 cron 起，按步骤编排' },
  { title: 'staging 加发送保护', body: '共用一个机器人号，但 staging 只能发测试群' },
  { title: '本地模拟后端', body: '合成数据 + 切身份 + 注错误，无需密钥就能开发' },
  { title: '旧链接永远可用', body: '改版保旧路径，固定链接 + 自动跳转' },
  { title: '只盯一个北极星', body: '每周得到答案的独立用户，不看群人数和条数' },
] as const

export const SECTIONS = [
  { id: 'ideas', no: '01', title: '三个核心思路', note: '先想清楚这三件事，再写代码。' },
  { id: 'overview', no: '02', title: '整体架构', note: '四层：接入 → 计算 → 网站 → 存储 / 模型。虚线框是本地接入端。' },
  { id: 'message', no: '03', title: '一条 @夹夹 消息怎么走', note: '完整的一轮对话，回答按原路返回。' },
  { id: 'workers', no: '04', title: 'Worker 怎么拆', note: '按职责切成小 Worker，用 DO 绑定和 service binding 串起来。' },
  { id: 'flywheel', no: '05', title: '内容飞轮', note: 'bot 不只是回答，还在后台把群聊沉淀成知识库。' },
  { id: 'entry', no: '06', title: '入口与身份', note: '同一个知识库，四个入口；身份逐级解锁能力。' },
  { id: 'pipeline', no: '07', title: '开发与发布流水线', note: '人只做拍板，日常开发、测试、运维交给 AI bot。' },
  { id: 'takeaways', no: '08', title: '做自己的 bot，可以直接抄', note: `从夹夹的实现里提炼出的 ${TAKEAWAYS.length} 条做法。` },
] as const
