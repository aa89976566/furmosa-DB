import { AsyncLocalStorage } from 'node:async_hooks';

type Outcome = 'handled' | 'duplicate' | 'claim_failed' | 'handler_failed';
type Timing = {
  started: number;
  firstReadMs?: number;
  lastReadMs?: number;
  readFailed?: boolean;
  replyStartedMs?: number;
  acceptedMs?: number;
  attempts: number;
  reply: 'none' | 'disabled' | 'failed' | 'accepted';
};
const context = new AsyncLocalStorage<Timing>();
const elapsed = (t: Timing) => Math.round(performance.now() - t.started);

// One anonymous summary per event. No raw fields, identifiers, payloads or
// exception bodies. Acceptance by LINE says nothing about display on a phone.
export function timeLineEvent(
  started: number,
  kind: string,
  work: () => Promise<Outcome>,
) {
  const t: Timing = { started, attempts: 0, reply: 'none' };
  return context.run(t, async () => {
    let outcome: Outcome = 'handler_failed';
    try {
      outcome = await work();
    } finally {
      console.info('[line/webhook] timing', {
        kind: ['message', 'postback', 'follow'].includes(kind) ? kind : 'other',
        outcome, firstReadMs: t.firstReadMs, lastReadMs: t.lastReadMs,
        readFailed: t.readFailed, replyStartedMs: t.replyStartedMs, acceptedMs: t.acceptedMs,
        attempts: t.attempts, reply: t.reply, totalMs: elapsed(t),
      });
    }
  });
}

export async function timeLineRead<T>(read: () => Promise<T>): Promise<T> {
  const t = context.getStore();
  if (!t) return read();
  t.firstReadMs ??= elapsed(t);
  try {
    return await read();
  } catch (error) {
    t.readFailed = true;
    throw error;
  } finally {
    t.lastReadMs = elapsed(t);
  }
}

export function recordLineReply(state: 'start' | 'disabled' | 'accepted') {
  const t = context.getStore();
  if (!t || t.reply === 'accepted') return;
  if (state === 'start') {
    t.attempts++;
    t.replyStartedMs ??= elapsed(t);
    t.reply = 'failed'; // until an actual success response arrives
  } else {
    t.reply = state;
    if (state === 'accepted') t.acceptedMs = elapsed(t);
  }
}
