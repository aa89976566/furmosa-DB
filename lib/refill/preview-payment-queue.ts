import { createHmac, timingSafeEqual } from 'node:crypto';
import { handleCallback, send } from '@vercel/queue';
import { isIsolatedPreview, processPreviewRefillPayments, trialEnabled } from './preview-payment-reconciliation';

const topic = 'rf1216-refill-check';
// Extra time between ticks avoids losing a poll to normal delivery jitter.
// The last tick covers a manual read just before the review deadline.
const delays = [615, 1230, 1845, 2460] as const;
const retentionSeconds = 3000;
type Tick = { paymentId: string; due: number; proof: string };
type Publish = (topic: string, tick: Tick, options: {
  delaySeconds: number; retentionSeconds: number; idempotencyKey: string;
}) => Promise<unknown>;

function deployment() {
  const key = process.env.ECPAY_PREVIEW_QUEUE_SECRET?.trim();
  const id = process.env.VERCEL_DEPLOYMENT_ID;
  if (!isIsolatedPreview() || !key || key.length < 32 || !id || !/^dpl_[a-zA-Z0-9]+$/.test(id)) return null;
  return { id, key };
}

function signature(config: { id: string; key: string }, paymentId: string, due: number) {
  return createHmac('sha256', config.key)
    .update(JSON.stringify([topic, config.id, paymentId, due])).digest('hex');
}

export async function schedulePaymentLookups(paymentId: string, publish: Publish = send) {
  const config = deployment();
  if (!config || !trialEnabled() || !/^[a-zA-Z0-9_-]{1,64}$/.test(paymentId)) return 0;
  const start = Date.now();
  const active = delays.filter(delay => start + delay * 1000 < Number(process.env.ECPAY_PREVIEW_UNTIL));
  if (!active.length) return 0;
  const results = await Promise.allSettled(active.map(delaySeconds => {
    const due = start + delaySeconds * 1000;
    return publish(topic, { paymentId, due, proof: signature(config, paymentId, due) }, {
      delaySeconds, retentionSeconds, idempotencyKey: 'refill-' + paymentId + '-' + delaySeconds,
    });
  }));
  const sent = results.filter(result => result.status === 'fulfilled').length;
  if (sent) console.info('refill-preview: queue scheduled=' + sent);
  if (sent !== active.length) throw Error('Incomplete payment schedule');
  return active.length;
}

// A message grants permission to check exactly one attempt in its original
// deployment. It cannot provide an amount, customer ID, or settlement result.
export async function consumePaymentLookup(message: unknown, topicName: string) {
  const config = deployment();
  if (!config || !trialEnabled() || topicName !== topic || !message || typeof message !== 'object') return;
  const { paymentId, due, proof } = message as Partial<Tick>;
  if (typeof paymentId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(paymentId) ||
      typeof due !== 'number' || !Number.isSafeInteger(due) ||
      typeof proof !== 'string' || !/^[0-9a-f]{64}$/.test(proof) ||
      !timingSafeEqual(Buffer.from(proof), Buffer.from(signature(config, paymentId, due)))) return;
  const age = Date.now() - due;
  if (age < 0) throw Error('Lookup not due');
  if (age > retentionSeconds * 1000) return;
  const result = await processPreviewRefillPayments(paymentId).catch(() => {
    console.warn('refill-preview: queue outcome=error');
    throw Error('Lookup unavailable');
  });
  const suffix = result?.tick?.suffix;
  const outcome = result?.errors ? 'error' : result?.tick?.outcome ?? 'skipped';
  console.info('refill-preview: queue outcome=' + outcome + ' queried=' + (result?.queried ?? 0) +
    (suffix ? ' orderSuffix=' + suffix : ''));
  if (result?.errors) throw Error('Lookup unavailable');
}

const deliver = handleCallback<unknown>((message, meta) => consumePaymentLookup(message, meta.topicName), {
  retry: (_error, meta) => meta.deliveryCount < 3 ? { afterSeconds: 30 } : { acknowledge: true },
});

export async function receivePaymentTick(req: Request) {
  if (!deployment() || !trialEnabled()) return new Response(null, { status: 404 });
  return deliver(req);
}
