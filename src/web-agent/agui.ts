import { stripContacts } from '../../gateway/lib/qa-document.js';
import { CHAT_ERROR, AGENT_CHAT_PATH } from './edge-http.js';
import { CARD_TOOL_SPECS, PUBLIC_CARD_ID, type CardToolName } from './card-tools.js';

/**
 * AG-UI event endpoint for 问夹夹 (#1389). It wraps the existing /api/agent/chat host: the same login,
 * quota, thread and output filtering run, and this module only translates what that route says into
 * AG-UI events. Nothing here reaches the agent core.
 */
export const AGUI_PATH = '/api/agent/ag-ui';

// ---- AG-UI event shapes (the subset used) ----
export type AguiEvent =
  | { type: 'RUN_STARTED'; threadId: string; runId: string }
  | { type: 'RUN_FINISHED'; threadId: string; runId: string; result?: unknown }
  | { type: 'RUN_ERROR'; message: string; code: string }
  | { type: 'STEP_STARTED' | 'STEP_FINISHED'; stepName: string }
  | { type: 'TEXT_MESSAGE_START'; messageId: string; role: 'assistant' }
  | { type: 'TEXT_MESSAGE_CONTENT'; messageId: string; delta: string }
  | { type: 'TEXT_MESSAGE_END'; messageId: string }
  | { type: 'TOOL_CALL_START'; toolCallId: string; toolCallName: string; parentMessageId?: string }
  | { type: 'TOOL_CALL_ARGS'; toolCallId: string; delta: string }
  | { type: 'TOOL_CALL_END'; toolCallId: string }
  | { type: 'MESSAGES_SNAPSHOT'; messages: { id: string; role: 'assistant'; content: string }[] }
  | { type: 'STATE_SNAPSHOT'; snapshot: Record<string, unknown> }
  | { type: 'CUSTOM'; name: string; value: unknown };

/** Stable codes. The words next to them are the existing ones; only the code is new. */
export const AGUI_ERROR_CODES = ['login_required', 'quota_exceeded', 'content_refused', 'busy', 'invalid_request', 'not_found', 'aborted', 'timeout', 'failed', 'rate_limited', 'forbidden', 'unavailable'] as const;
export type AguiErrorCode = typeof AGUI_ERROR_CODES[number];

const UPSTREAM_CODE: Record<string, AguiErrorCode> = {
  login: 'login_required', quota: 'quota_exceeded', refused: 'content_refused', content_refused: 'content_refused',
  busy: 'busy', invalid: 'invalid_request', not_found: 'not_found', aborted: 'aborted', timeout: 'timeout', failed: 'failed',
};

export function aguiError(upstream: { status: number; code?: string; error?: string }): AguiEvent & { type: 'RUN_ERROR' } {
  const code: AguiErrorCode = (upstream.code ? UPSTREAM_CODE[upstream.code] : undefined)
    ?? (upstream.status === 403 ? 'forbidden' : upstream.status === 429 ? 'rate_limited' : upstream.status === 400 ? 'invalid_request' : upstream.status === 503 ? 'unavailable' : 'failed');
  const message = upstream.error || (upstream.code && CHAT_ERROR[upstream.code]?.error) || '夹夹暂时没有回答，请稍后再试';
  return { type: 'RUN_ERROR', message, code };
}

// ---- Card tools ----
// Names, arguments and the id rule are owned by card-tools.ts (#1546), which the agent uses; this file only frames them.
const isCardTool = (name: unknown): name is CardToolName => typeof name === 'string' && Object.hasOwn(CARD_TOOL_SPECS, name);

/** Start, args, end for one card call. Only the public id travels; the front end fetches the data. */
export function cardToolEvents(name: CardToolName, id: string, toolCallId: string, parentMessageId?: string): AguiEvent[] {
  if (!isCardTool(name)) throw new Error(`unknown card tool ${name}`);
  if (!PUBLIC_CARD_ID.test(id)) throw new Error('card id must be a public id');
  return [
    { type: 'TOOL_CALL_START', toolCallId, toolCallName: name, ...(parentMessageId ? { parentMessageId } : {}) },
    { type: 'TOOL_CALL_ARGS', toolCallId, delta: JSON.stringify({ [CARD_TOOL_SPECS[name].arg]: id }) },
    { type: 'TOOL_CALL_END', toolCallId },
  ];
}

// ---- Input ----
export interface AguiInput { threadId: string; runId: string; message: string; chatThreadId?: string; context?: unknown; sources?: unknown; turnId?: unknown }

/** RunAgentInput -> what /api/agent/chat takes. The last user message is the question. */
export function parseRunInput(body: unknown): AguiInput | undefined {
  const b = body as any;
  if (!b || typeof b !== 'object' || typeof b.threadId !== 'string' || typeof b.runId !== 'string' || !b.threadId || !b.runId || !Array.isArray(b.messages)) return;
  const last = [...b.messages].reverse().find((m: any) => m?.role === 'user');
  if (!last || typeof last.content !== 'string') return;
  const chatThreadId = b.state?.jiajiaThreadId;
  if (chatThreadId !== undefined && typeof chatThreadId !== 'string') return;
  const props = b.forwardedProps && typeof b.forwardedProps === 'object' ? b.forwardedProps : {};
  // turnId: the client's own id for this turn, so its stop button frees exactly this one (#1331); the chat route validates it.
  return { threadId: b.threadId, runId: b.runId, message: last.content, ...(chatThreadId ? { chatThreadId } : {}), ...(props.context !== undefined ? { context: props.context } : {}), ...(props.sources !== undefined ? { sources: props.sources } : {}), ...(props.turnId !== undefined ? { turnId: props.turnId } : {}) };
}

// ---- Translator (pure) ----
const TOKEN_TAIL = /[A-Za-z0-9._%+\-/:@]*$/;
/** Same hold-back as edge-output.ts: a trailing run that could still grow into a number or address waits. */
const safeText = (raw: string, final: boolean) => stripContacts(final ? raw : raw.slice(0, raw.length - TOKEN_TAIL.exec(raw)![0].length));

export function createAguiTranslator(run: { threadId: string; runId: string; messageId: string }) {
  let raw = '', sent = '', started = false, ended = false, step: string | undefined, finished = false;
  const out: AguiEvent[] = [];
  const open = () => { if (!started) { started = true; out.push({ type: 'TEXT_MESSAGE_START', messageId: run.messageId, role: 'assistant' }); } };
  const closeStep = () => { if (step) { out.push({ type: 'STEP_FINISHED', stepName: step }); step = undefined; } };
  const sync = (final: boolean) => {
    const text = safeText(raw, final);
    if (text.startsWith(sent)) {
      if (text.length > sent.length) { open(); out.push({ type: 'TEXT_MESSAGE_CONTENT', messageId: run.messageId, delta: text.slice(sent.length) }); }
    } else { open(); out.push({ type: 'MESSAGES_SNAPSHOT', messages: [{ id: run.messageId, role: 'assistant', content: text }] }); }
    sent = text;
  };
  const drain = () => out.splice(0);
  return {
    start(): AguiEvent[] { return [{ type: 'RUN_STARTED', threadId: run.threadId, runId: run.runId }]; },
    /** One event of the existing chat stream: delta, replace, status, done, error. Unknown names are dropped. */
    push(name: string, data: any): AguiEvent[] {
      if (finished) return [];
      if (name === 'delta' && typeof data?.text === 'string') { raw += data.text; sync(false); }
      else if (name === 'replace' && typeof data?.text === 'string') { raw = data.text; sync(false); }
      else if (name === 'status' && typeof data?.phase === 'string') { closeStep(); const phase: string = data.phase; step = phase; out.push({ type: 'STEP_STARTED', stepName: phase }); }
      // A card call that is not one of ours, or whose id is not a public id, is dropped: it never reaches the client and never breaks the stream.
      else if (name === 'tool' && isCardTool(data?.name) && typeof data.id === 'string' && PUBLIC_CARD_ID.test(data.id) && typeof data.toolCallId === 'string' && data.toolCallId) { out.push(...cardToolEvents(data.name, data.id, data.toolCallId, run.messageId)); }
      else if (name === 'done') {
        finished = true; closeStep();
        if (typeof data?.text === 'string') raw = data.text;
        sync(true);
        if (!started) open();
        if (!ended) { ended = true; out.push({ type: 'TEXT_MESSAGE_END', messageId: run.messageId }); }
        const cited = Array.isArray(data?.cited) ? data.cited.map((c: any) => ({ ...c, ...(typeof c?.title === 'string' ? { title: stripContacts(c.title) } : {}) })) : undefined;
        // fixed: a fixed reply (the bind-code guide), so the panel hides the code the reader pasted, as on /api/agent/chat.
        const snapshot = { ...(data?.threadId ? { jiajiaThreadId: data.threadId } : {}), turnId: data?.turnId, remaining: data?.remaining, retrieved: data?.retrieved, ...(data?.fixed === true ? { fixed: true } : {}), ...(cited ? { cited } : {}) };
        out.push({ type: 'STATE_SNAPSHOT', snapshot }, { type: 'RUN_FINISHED', threadId: run.threadId, runId: run.runId, result: snapshot });
      } else if (name === 'error') {
        finished = true; closeStep();
        if (started && !ended) { ended = true; out.push({ type: 'TEXT_MESSAGE_END', messageId: run.messageId }); }
        out.push(aguiError({ status: 200, code: String(data?.code ?? 'failed') }));
      }
      return drain();
    },
    /** The upstream body ended without done or error (a dropped connection). */
    end(): AguiEvent[] {
      if (finished) return [];
      finished = true; closeStep();
      if (started && !ended) { ended = true; out.push({ type: 'TEXT_MESSAGE_END', messageId: run.messageId }); }
      out.push(aguiError({ status: 502, code: 'failed' }));
      return drain();
    },
  };
}

export const aguiFrame = (e: AguiEvent) => `data: ${JSON.stringify(e)}\n\n`;

/** Parse `event: x\ndata: {...}` blocks as the chat route writes them. */
export function parseSseBlocks(buffer: string): { blocks: { name: string; data: unknown }[]; rest: string } {
  const parts = buffer.split('\n\n');
  const rest = parts.pop() ?? '';
  const blocks: { name: string; data: unknown }[] = [];
  for (const part of parts) {
    let name = 'message', data = '';
    for (const line of part.split('\n')) {
      if (line.startsWith('event:')) name = line.slice(6).trim();
      else if (line.startsWith('data:')) data += line.slice(5).trimStart();
    }
    try { blocks.push({ name, data: JSON.parse(data) }); } catch { /* a malformed block is dropped */ }
  }
  return { blocks, rest };
}

// ---- HTTP ----
const SSE_HEADERS = { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const MAX_BODY = 64 * 1024;

export type AguiChat = (request: Request) => Promise<Response>;

/** POST /api/agent/ag-ui. `chat` is the existing handler for /api/agent/chat; this wraps it. */
export async function handleAgui(request: Request, chat: AguiChat): Promise<Response> {
  if (request.method !== 'POST') return json(405, { error: 'method not allowed' });
  let input: AguiInput | undefined;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY) throw new Error('too large');
    input = parseRunInput(JSON.parse(text));
  } catch { /* falls through to the 400 below */ }
  if (!input) return json(400, { error: '请求格式不正确', code: 'invalid_request' });

  const headers = new Headers(request.headers);
  headers.set('content-type', 'application/json');
  headers.delete('content-length');
  const upstream = await chat(new Request(new URL(AGENT_CHAT_PATH, request.url), {
    method: 'POST', headers, signal: request.signal,
    body: JSON.stringify({ message: input.message, ...(input.chatThreadId ? { threadId: input.chatThreadId } : {}), ...(input.context !== undefined ? { context: input.context } : {}), ...(input.sources !== undefined ? { sources: input.sources } : {}), ...(input.turnId !== undefined ? { turnId: input.turnId } : {}) }),
  }));

  const run = { threadId: input.threadId, runId: input.runId, messageId: `msg-${input.runId}` };
  const translator = createAguiTranslator(run);
  const cookie = upstream.headers.get('set-cookie');
  const outHeaders: Record<string, string> = { ...SSE_HEADERS, ...(cookie ? { 'set-cookie': cookie } : {}) };
  const enc = new TextEncoder();
  const frames = (events: AguiEvent[]) => enc.encode(events.map(aguiFrame).join(''));

  if (!(upstream.headers.get('content-type') ?? '').includes('text/event-stream') || !upstream.body) {
    let body: any = {};
    try { body = await upstream.json(); } catch { /* no JSON body */ }
    const error = aguiError({ status: upstream.status, code: body?.code, error: body?.error });
    // A business refusal (quota, login, busy, ...) is a run error on a 200 stream; an infrastructure refusal keeps its status.
    const status = body?.code ? 200 : upstream.status;
    return new Response(frames([...translator.start(), error]), { status, headers: outHeaders });
  }

  const reader = upstream.body.getReader();
  const dec = new TextDecoder();
  let buffer = '', started = false;
  return new Response(new ReadableStream<Uint8Array>({
    // A pull that enqueues nothing is never called again, so the client would wait forever (#1418, found while mounting
    // CopilotKit in #1391). Keep reading until at least one frame is out, or the upstream ends.
    async pull(controller) {
      if (!started) { started = true; controller.enqueue(frames(translator.start())); return; }
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          buffer += dec.decode();
          const tail = parseSseBlocks(`${buffer}\n\n`).blocks.flatMap(b => translator.push(b.name, b.data));
          const events = [...tail, ...translator.end()];
          if (events.length) controller.enqueue(frames(events));
          controller.close();
          return;
        }
        buffer += dec.decode(value, { stream: true });
        const parsed = parseSseBlocks(buffer);
        buffer = parsed.rest;
        const events = parsed.blocks.flatMap(b => translator.push(b.name, b.data));
        if (events.length) { controller.enqueue(frames(events)); return; }
      }
    },
    cancel(reason) { return reader.cancel(reason); },
  }), { status: 200, headers: outHeaders });
}
