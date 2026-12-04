/** Onboarding checklist events and the local record (#479). No email or QQ number is stored or sent. */
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { onboardingDoneEvent, onboardingStepEvent, ONBOARDING_STEPS } from '../src/public/analytics.ts'
import {
  advanceOnboarding, bindBannerHidden, closeOnboarding, dismissBindBanner, noteNewAccount, onboardingActive,
  setOnboardingStorage, syncOnboarding, type OnboardingProgress,
} from '../src/public/onboarding.ts'

const ID = '11111111-2222-4333-8444-555555555555'
const OTHER = '22222222-3333-4444-8555-666666666666'
const mem = new Map<string, string>()
const bucket = {
  getItem: (key: string) => mem.get(key) ?? null,
  setItem: (key: string, value: string) => { mem.set(key, value) },
}
setOnboardingStorage(bucket)
const reset = () => mem.clear()
const names = (events: { name: string }[]) => events.map(event => event.name)

test('onboarding events use the fixed step list and carry no identifying fields', () => {
  assert.deepEqual(ONBOARDING_STEPS.map(item => item.step_name), ['welcome', 'first_question', 'bind_qq'])
  assert.deepEqual(onboardingStepEvent('welcome', 'view', false), { name: 'onboarding_step', data: { step: 1, step_name: 'welcome', action: 'view', is_admin: false } })
  assert.deepEqual(onboardingStepEvent('first_question', 'complete', true), { name: 'onboarding_step', data: { step: 2, step_name: 'first_question', action: 'complete', is_admin: true } })
  assert.deepEqual(onboardingStepEvent('bind_qq', 'skip'), { name: 'onboarding_step', data: { step: 3, step_name: 'bind_qq', action: 'skip', is_admin: false } })
  assert.equal(onboardingStepEvent('welcome', 'view', 'yes')?.data.is_admin, false)
  assert.equal(onboardingStepEvent('welcome', 'view', 1)?.data.is_admin, false)
  assert.deepEqual(onboardingDoneEvent(true), { name: 'onboarding_done', data: { is_admin: true } })
  assert.deepEqual(onboardingDoneEvent(undefined), { name: 'onboarding_done', data: { is_admin: false } })
  for (const bad of [onboardingStepEvent('login', 'view'), onboardingStepEvent('welcome', 'later'), onboardingStepEvent('', 'complete')]) assert.equal(bad, null)
  assert.deepEqual(ONBOARDING_STEPS.map(item => item.step), [1, 2, 3])
  for (const { step, step_name } of ONBOARDING_STEPS) {
    for (const action of ['view', 'complete', 'skip'] as const) {
      const ev = onboardingStepEvent(step_name, action, false)
      assert.deepEqual(ev, { name: 'onboarding_step', data: { step, step_name, action, is_admin: false } })
    }
  }
  assert.deepEqual(Object.keys(onboardingDoneEvent(false).data), ['is_admin'])
})

describe('onboarding record', { concurrency: 1 }, () => {
test('only a newly created account starts the checklist; each action fires once', () => {
  reset()
  noteNewAccount(false)
  noteNewAccount(undefined)
  assert.equal(syncOnboarding(ID).progress, null)
  noteNewAccount(true)
  const first = syncOnboarding(ID, { isAdmin: false })
  assert.deepEqual(names(first.events), ['onboarding_step', 'onboarding_step', 'onboarding_step'])
  assert.deepEqual(first.events.map(event => event.data), [
    { step: 1, step_name: 'welcome', action: 'view', is_admin: false },
    { step: 2, step_name: 'first_question', action: 'view', is_admin: false },
    { step: 3, step_name: 'bind_qq', action: 'view', is_admin: false },
  ])
  assert.equal(onboardingActive(first.progress), true)
  assert.deepEqual(names(syncOnboarding(ID).events), [], 'opening the page again is not another view')
  // Step 1 is text (#899): it is viewed, never completed or skipped.
  const welcome = advanceOnboarding(ID, 'welcome', 'complete')
  assert.equal(welcome.events.length, 0)
  assert.equal(advanceOnboarding(ID, 'welcome', 'skip').events.length, 0)
  assert.equal((welcome.progress as OnboardingProgress).steps.welcome, 'open')
  const ask = advanceOnboarding(ID, 'first_question', 'complete', true)
  assert.equal(ask.events[0]?.data.is_admin, true)
  assert.equal(ask.events.some(event => event.name === 'onboarding_done'), false)
  assert.equal(advanceOnboarding(ID, 'first_question', 'complete').events.length, 0)
  assert.equal(advanceOnboarding(ID, 'first_question', 'skip').events.length, 0, 'a finished step does not become a skip')
  const skip = advanceOnboarding(ID, 'bind_qq', 'skip', true)
  assert.deepEqual(names(skip.events), ['onboarding_step'])
  assert.equal(skip.events[0]?.data.action, 'skip')
  assert.equal(skip.events.some(event => event.name === 'onboarding_done'), false)
  assert.equal(onboardingActive(skip.progress), false)
  assert.equal(syncOnboarding(ID).events.length, 0)
  assert.equal(closeOnboarding(ID).events.length, 0)
  const stored = [...mem.values()].join('\n')
  assert.equal(stored.includes('@'), false)
  assert.equal(stored.includes(ID), true, 'the record is keyed by account id, which is not an event field')
  for (const event of [...first.events, ...ask.events, ...skip.events]) {
    assert.equal(JSON.stringify(event).includes(ID), false)
    assert.equal(JSON.stringify(event).includes('@'), false)
  }
})

test('closing the card skips the remaining steps once; an already bound QQ completes that step', () => {
  reset()
  noteNewAccount(true)
  const open = syncOnboarding(OTHER, { alreadyBound: true, isAdmin: true })
  assert.deepEqual(open.events.map(event => `${event.data.step_name ?? ''}:${event.data.action ?? event.name}`), [
    'welcome:view', 'first_question:view', 'bind_qq:view', 'bind_qq:complete',
  ])
  assert.equal(open.events.some(event => event.name === 'onboarding_done'), false)
  assert.equal((open.progress as OnboardingProgress).steps.bind_qq, 'complete')
  const closed = closeOnboarding(OTHER, true)
  assert.deepEqual(closed.events.map(event => `${event.data.step_name}:${event.data.action}`), ['first_question:skip'], 'step 1 is not skipped: it was only text')
  assert.equal(closed.events.some(event => event.name === 'onboarding_done'), false)
  assert.equal(onboardingActive(closed.progress), false)
  assert.equal(bindBannerHidden(OTHER), true)
  assert.equal(closeOnboarding(OTHER).events.length, 0)
})

test('onboarding_done fires once when steps 2 and 3 are both complete, and not after a skip', () => {
  reset()
  noteNewAccount(true)
  syncOnboarding(ID, { isAdmin: true })
  const ask = advanceOnboarding(ID, 'first_question', 'complete', true)
  assert.equal(ask.events.some(event => event.name === 'onboarding_done'), false)
  const done = advanceOnboarding(ID, 'bind_qq', 'complete', true)
  assert.deepEqual(names(done.events), ['onboarding_step', 'onboarding_done'])
  assert.equal(done.events.filter(event => event.name === 'onboarding_done').length, 1)
  assert.deepEqual(done.events[1], { name: 'onboarding_done', data: { is_admin: true } })
  assert.equal((done.progress as OnboardingProgress).steps.welcome, 'open', 'step 1 never needed a click')
  assert.equal(onboardingActive(done.progress), false)
  assert.equal(syncOnboarding(ID, { isAdmin: false }).events.some(event => event.name === 'onboarding_done'), false)
  // The other order: bound before the first question.
  noteNewAccount(true)
  const bound = syncOnboarding(OTHER, { alreadyBound: true })
  assert.equal(bound.events.some(event => event.name === 'onboarding_done'), false)
  const asked = advanceOnboarding(OTHER, 'first_question', 'complete')
  assert.deepEqual(names(asked.events), ['onboarding_step', 'onboarding_done'])
  assert.equal(onboardingActive(asked.progress), false)
  assert.equal(closeOnboarding(OTHER).events.length, 0)
})

test('a skipped or closed step keeps onboarding_done from firing', () => {
  reset()
  noteNewAccount(true)
  syncOnboarding(OTHER, { isAdmin: false })
  advanceOnboarding(OTHER, 'first_question', 'skip')
  const skipped = advanceOnboarding(OTHER, 'bind_qq', 'complete')
  assert.equal(skipped.events.some(event => event.name === 'onboarding_done'), false)
  assert.equal(onboardingActive(skipped.progress), false)
  assert.equal(closeOnboarding(OTHER).events.some(event => event.name === 'onboarding_done'), false)
  noteNewAccount(true)
  syncOnboarding(ID)
  advanceOnboarding(ID, 'first_question', 'complete')
  const closed = closeOnboarding(ID)
  assert.deepEqual(closed.events.map(event => `${event.data.step_name}:${event.data.action}`), ['bind_qq:skip'])
  assert.equal(closed.events.some(event => event.name === 'onboarding_done'), false)
  assert.equal(syncOnboarding(ID, { alreadyBound: true }).events.length, 0, 'a skipped bind does not become complete later')
})

test('稍后再说 skips bind for a new account and only hides the banner for an older one', () => {
  reset()
  assert.equal(dismissBindBanner(ID).events.length, 0)
  assert.equal(bindBannerHidden(ID), true)
  assert.equal(syncOnboarding(ID).progress, null, 'hiding the banner does not start the checklist')
  noteNewAccount(true)
  syncOnboarding(OTHER)
  const later = dismissBindBanner(OTHER, false)
  assert.deepEqual(names(later.events), ['onboarding_step'])
  assert.equal(later.events[0]?.data.action, 'skip')
  assert.equal(later.events[0]?.data.step_name, 'bind_qq')
  assert.equal(bindBannerHidden(OTHER), true)
  assert.equal(onboardingActive(later.progress), true, 'the other two steps stay')
  assert.equal(dismissBindBanner(OTHER).events.length, 0)
})
})
