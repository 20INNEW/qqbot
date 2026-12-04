// First-visit checklist on /home (#479). Only the browser that just created the account
// starts it; the record stays on this device and never includes an email or QQ number.
// Step numbers stay fixed once sent to analytics.
import {
  onboardingDoneEvent, onboardingStepEvent, ONBOARDING_STEPS,
  type AnalyticsEvent, type OnboardingStepName,
} from './analytics.ts'

const KEY = 'qqbot.onboarding'
const ACCOUNT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export type StepStatus = 'open' | 'complete' | 'skip'
export type OnboardingProgress = {
  steps: Record<OnboardingStepName, StepStatus>
  viewed: Record<OnboardingStepName, boolean>
  doneSent: boolean
  bannerDismissed: boolean
}
type Account = {
  steps?: Record<OnboardingStepName, StepStatus>
  viewed?: Record<OnboardingStepName, boolean>
  doneSent?: boolean
  bannerDismissed?: boolean
}
type File = { enroll: boolean; accounts: Record<string, Account> }
type Bucket = { getItem(key: string): string | null; setItem(key: string, value: string): void }
type Result = { progress: OnboardingProgress | null; events: AnalyticsEvent[] }

let bucketOverride: Bucket | null = null
/** Tests pass a memory bucket. The page uses localStorage. */
export function setOnboardingStorage(bucket: Bucket | null) {
  bucketOverride = bucket
}

const empty = (): File => ({ enroll: false, accounts: {} })
const names = ONBOARDING_STEPS.map(item => item.step_name)
// Step 1 「认识夹夹」 is a line of text (#899): it is viewed, never completed or skipped. Only the
// two steps with an action decide when the card goes and when `onboarding_done` fires.
const INTRO: OnboardingStepName = 'welcome'
const actionSteps = names.filter(name => name !== INTRO)

export function isAccountId(id: string | undefined): id is string {
  return !!id && ACCOUNT_ID.test(id)
}

function bucket(): Bucket | null {
  if (bucketOverride) return bucketOverride
  try { return globalThis.localStorage ?? null } catch { return null }
}

function freshSteps(): Record<OnboardingStepName, StepStatus> {
  return { welcome: 'open', first_question: 'open', bind_qq: 'open' }
}
function freshViewed(): Record<OnboardingStepName, boolean> {
  return { welcome: false, first_question: false, bind_qq: false }
}

function accountOf(raw: unknown): Account | null {
  if (!raw || typeof raw !== 'object') return null
  const row = raw as Account
  const steps = row.steps
  const known = steps && names.every(name => steps[name] === 'open' || steps[name] === 'complete' || steps[name] === 'skip')
  return {
    ...(known ? { steps: { ...freshSteps(), ...steps }, viewed: { ...freshViewed(), ...row.viewed } } : {}),
    doneSent: row.doneSent === true,
    bannerDismissed: row.bannerDismissed === true,
  }
}

function read(): File {
  const store = bucket()
  if (!store) return empty()
  try {
    const parsed = JSON.parse(store.getItem(KEY) ?? '') as Partial<File> | null
    if (!parsed || typeof parsed !== 'object') return empty()
    const accounts: Record<string, Account> = {}
    for (const [id, row] of Object.entries(parsed.accounts ?? {})) {
      if (!isAccountId(id)) continue
      const account = accountOf(row)
      if (account) accounts[id] = account
    }
    return { enroll: parsed.enroll === true, accounts }
  } catch { return empty() }
}

function write(file: File) {
  try { bucket()?.setItem(KEY, JSON.stringify(file)) } catch { /* storage blocked: this visit only */ }
}

function progressOf(account: Account | undefined): OnboardingProgress | null {
  if (!account?.steps || !account.viewed) return null
  return {
    steps: { ...account.steps },
    viewed: { ...account.viewed },
    doneSent: account.doneSent === true,
    bannerDismissed: account.bannerDismissed === true,
  }
}

function finished(account: Account): boolean {
  return !!account.steps && actionSteps.every(name => account.steps![name] !== 'open')
}

function allCompleted(account: Account): boolean {
  return !!account.steps && actionSteps.every(name => account.steps![name] === 'complete')
}

/** Once, and only when steps 2 and 3 were both completed. A skip or a closed card is not this event. */
function settle(account: Account, isAdmin: unknown, events: AnalyticsEvent[]) {
  if (!allCompleted(account) || account.doneSent) return
  account.doneSent = true
  events.push(onboardingDoneEvent(isAdmin))
}

const quiet = (progress: OnboardingProgress | null): Result => ({ progress, events: [] })

/** The login response that created the account. Later logins do not start the checklist. */
export function noteNewAccount(created: unknown) {
  if (created !== true) return
  const file = read()
  file.enroll = true
  write(file)
}

export function onboardingActive(progress: OnboardingProgress | null): boolean {
  return !!progress && actionSteps.some(name => progress.steps[name] === 'open')
}

/** True while this account still has the checklist, or the enroll flag is waiting for them. */
export function hasPendingOnboarding(accountId: string): boolean {
  if (!isAccountId(accountId)) return false
  const file = read()
  const account = file.accounts[accountId]
  if (account?.steps && !finished(account)) return true
  return file.enroll === true && !account?.steps
}

export function bindBannerHidden(accountId: string): boolean {
  if (!isAccountId(accountId)) return false
  const account = read().accounts[accountId]
  return account?.bannerDismissed === true || account?.steps?.bind_qq === 'skip'
}

/** Claim a pending enroll flag, then report each step once when the card is on screen. */
export function syncOnboarding(accountId: string, opts: { isAdmin?: unknown; alreadyBound?: boolean } = {}): Result {
  if (!isAccountId(accountId)) return quiet(null)
  const file = read()
  let account = file.accounts[accountId]
  if (!account?.steps) {
    if (!file.enroll) return quiet(progressOf(account))
    account = { steps: freshSteps(), viewed: freshViewed(), doneSent: false, bannerDismissed: false }
    file.accounts[accountId] = account
    file.enroll = false
  }
  const events: AnalyticsEvent[] = []
  if (!finished(account)) {
    for (const item of ONBOARDING_STEPS) {
      if (account.viewed![item.step_name]) continue
      account.viewed![item.step_name] = true
      const event = onboardingStepEvent(item.step_name, 'view', opts.isAdmin)
      if (event) events.push(event)
    }
  }
  if (opts.alreadyBound && account.steps!.bind_qq === 'open') {
    account.steps!.bind_qq = 'complete'
    const event = onboardingStepEvent('bind_qq', 'complete', opts.isAdmin)
    if (event) events.push(event)
  }
  settle(account, opts.isAdmin, events)
  write(file)
  return { progress: progressOf(account), events }
}

export function advanceOnboarding(accountId: string, step: OnboardingStepName, action: 'complete' | 'skip', isAdmin?: unknown): Result {
  if (!isAccountId(accountId)) return quiet(null)
  const file = read()
  const account = file.accounts[accountId]
  if (!account?.steps || step === INTRO || account.steps[step] !== 'open') return quiet(progressOf(account))
  account.steps[step] = action
  if (step === 'bind_qq' && action === 'skip') account.bannerDismissed = true
  const events: AnalyticsEvent[] = []
  const event = onboardingStepEvent(step, action, isAdmin)
  if (event) events.push(event)
  settle(account, isAdmin, events)
  write(file)
  return { progress: progressOf(account), events }
}

/** Closing the card skips whichever of steps 2 and 3 is still open, then the checklist stays gone. */
export function closeOnboarding(accountId: string, isAdmin?: unknown): Result {
  if (!isAccountId(accountId)) return quiet(null)
  const file = read()
  const account = file.accounts[accountId]
  if (!account?.steps) return quiet(null)
  const events: AnalyticsEvent[] = []
  for (const name of actionSteps) {
    if (account.steps[name] !== 'open') continue
    account.steps[name] = 'skip'
    const event = onboardingStepEvent(name, 'skip', isAdmin)
    if (event) events.push(event)
  }
  account.bannerDismissed = true
  settle(account, isAdmin, events)
  write(file)
  return { progress: progressOf(account), events }
}

/** 「稍后再说」 on the bind banner. An open bind step is a skip; an older account just hides the banner. */
export function dismissBindBanner(accountId: string, isAdmin?: unknown): Result {
  if (!isAccountId(accountId)) return quiet(null)
  const file = read()
  const account = file.accounts[accountId] ?? { bannerDismissed: true }
  file.accounts[accountId] = account
  account.bannerDismissed = true
  const events: AnalyticsEvent[] = []
  if (account.steps?.bind_qq === 'open') {
    account.steps.bind_qq = 'skip'
    const event = onboardingStepEvent('bind_qq', 'skip', isAdmin)
    if (event) events.push(event)
    settle(account, isAdmin, events)
  }
  write(file)
  return { progress: progressOf(account), events }
}
