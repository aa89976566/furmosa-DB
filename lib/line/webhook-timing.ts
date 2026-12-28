import { AsyncLocalStorage } from 'node:async_hooks';

type Outcome = 'handled' | 'duplicate' | 'claim_failed' | 'handler_failed';
type Timing = {
  started: number;
  receiptSource?: 'earned' | 'repeat';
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
type Phase = 'claimStart' | 'claimed' | 'loaded' | 'handling';
const delta = (end?: number, start?: number) =>
  end !== undefined && start !== undefined ? end - start : undefined;

export function recordReceiptSource(source: 'earned' | 'repeat') {
  const t = context.getStore();
  if (t && (source === 'earned' || source === 'repeat')) t.receiptSource = source;
}

export function hasAcceptedLineReply() {
  return context.getStore()?.reply === 'accepted';
}

// One anonymous summary per event. No raw fields, identifiers, payloads or
// exception bodies. Acceptance by LINE says nothing about display on a phone.
export function timeLineEvent(
  started: number,
  kind: string,
  work: (mark: (phase: Phase) => void) => Promise<Outcome>,
  timestamp?: unknown,
  env: Readonly<Record<string, string | undefined>> = process.env,
) {
  const t: Timing = { started, attempts: 0, reply: 'none' };
  const preview = env.VERCEL_ENV === 'preview' && env.APP_ENV === 'preview' &&
    env.VERCEL_GIT_COMMIT_REF === 'codex/rf1216';
  const phases: Partial<Record<Phase, number>> = {};
  // Signed LINE event time includes transport and platform startup. Discard
  // stale redeliveries and clock skew. Never log the absolute timestamp.
  const age = preview && typeof timestamp === 'number' && Number.isSafeInteger(timestamp)
    ? Math.round(performance.timeOrigin + started) - timestamp : -1;
  const eventToPostMs = age >= 0 && age <= 60_000 ? age : undefined;
  const sinceEvent = (ms?: number) => eventToPostMs !== undefined && ms !== undefined ? eventToPostMs + ms : undefined;
  return context.run(t, async () => {
    let outcome: Outcome = 'handler_failed';
    try {
      outcome = await work(phase => { if (preview) phases[phase] = elapsed(t); });
    } finally {
      console.info('[line/webhook] timing', {
        kind: ['message', 'postback', 'follow'].includes(kind) ? kind : 'other',
        outcome, firstReadMs: t.firstReadMs, lastReadMs: t.lastReadMs,
        readFailed: t.readFailed, replyStartedMs: t.replyStartedMs, acceptedMs: t.acceptedMs,
        attempts: t.attempts, reply: t.reply, totalMs: elapsed(t),
        ...(preview ? {
          ...(t.receiptSource ? { receiptSource: t.receiptSource } : {}),
          eventToPostMs,
          claimMs: delta(phases.claimed, phases.claimStart),
          loadMs: delta(phases.loaded, phases.claimStart),
          handlerStartedMs: phases.handling,
          eventToHandlerMs: sinceEvent(phases.handling),
          replyApiMs: delta(t.acceptedMs, t.replyStartedMs),
          eventToAcceptedMs: sinceEvent(t.acceptedMs),
        } : {}),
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
