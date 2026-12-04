// AG-UI tool-call events → the cards under one answer (#1394, #1395). Event shapes: TOOL_CALL_START / ARGS /
// END. Only our two card tools count; an unknown name, bad arguments, an unfinished
// call or a repeat draws nothing, so the agent cannot invent interface. Pure.
import { isCardName, MAX_CARDS, parseCardArgs, type CardArgs, type CardName } from './card-tools.ts'

export type ToolEvent = { type: string; toolCallId?: unknown; toolCallName?: unknown; delta?: unknown }
export type ToolCall = { id: string; name: string; args: string; done: boolean }
export type CardSlot = { [N in CardName]: { key: string; name: N; args: CardArgs[N] } }[CardName]

/** Arguments are a few dozen bytes; anything longer is not ours and is cut off (it then fails to parse). */
const MAX_ARGS = 2000
/** Calls kept per answer, valid or not: a stream of bogus calls cannot grow the message without bound. */
const MAX_CALLS = 20

export const isToolEvent = (ev: { type?: unknown }) => ev.type === 'TOOL_CALL_START' || ev.type === 'TOOL_CALL_ARGS' || ev.type === 'TOOL_CALL_END'

export function applyToolEvent(calls: readonly ToolCall[], ev: ToolEvent): ToolCall[] {
  const id = typeof ev.toolCallId === 'string' ? ev.toolCallId : ''
  if (!id) return calls as ToolCall[]
  if (ev.type === 'TOOL_CALL_START') {
    if (typeof ev.toolCallName !== 'string' || calls.some(c => c.id === id) || calls.length >= MAX_CALLS) return calls as ToolCall[]
    return [...calls, { id, name: ev.toolCallName, args: '', done: false }]
  }
  if (ev.type === 'TOOL_CALL_ARGS' && typeof ev.delta === 'string') {
    const delta = ev.delta
    return calls.map(c => c.id === id && !c.done ? { ...c, args: (c.args + delta).slice(0, MAX_ARGS) } : c)
  }
  if (ev.type === 'TOOL_CALL_END') return calls.map(c => c.id === id ? { ...c, done: true } : c)
  return calls as ToolCall[]
}

/** The cards to draw, in call order: finished calls of a card tool with valid arguments, each card once, at most five. */
export function cardSlots(calls: readonly ToolCall[]): CardSlot[] {
  const seen = new Set<string>()
  const slots: CardSlot[] = []
  for (const call of calls) {
    if (!call.done || !isCardName(call.name)) continue
    const args = parseCardArgs(call.name, call.args)
    if (!args) continue
    const key = `${call.name}:${Object.values(args)[0]}`
    if (seen.has(key)) continue
    seen.add(key)
    slots.push({ key, name: call.name, args } as CardSlot)
    if (slots.length === MAX_CARDS) break
  }
  return slots
}
