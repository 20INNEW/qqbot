/** What binding QQ gives a reader (#897): the one list behind the login page, the bind page, account
 * settings, the workspace banner and the onboarding checklist. Three perks and one note; a new perk is added
 * here and nowhere else. */
export const BIND_PERKS = [
  ['看到群友的原昵称', '不再是“群友 A”这样的化名'],
  ['「我的问答」多出你在群里问过的问题', '不想留在网站上的，可以申请撤回'],
  ['可以署名，有贡献者等级', '公开页面上用你的名字代替化名，名字旁显示等级'],
] as const

/** The sentence after the list. */
export const BIND_NOTE = '可选；退群后回到邮箱账号。'

/** The three perks in one line, for a banner or a checklist step. */
export const bindPerksLine = () => BIND_PERKS.map(([title]) => title).join('；')
