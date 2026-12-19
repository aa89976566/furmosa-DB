import { createHash } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { christmasForChat } from '../line/campaigns/christmas26.ts';

// One approved send on the existing Railway cron. No HTTP entry point or general broadcast API.
const scheduledAt = '2026-12-20T12:30:00+08:00';
const start = Date.parse(scheduledAt);
const minute = 60_000;
const inSlot = (t: number) => t >= start && t < start + 5 * minute;
const origin = 'https://furmosa-hq-production.up.railway.app';
const cardHash = '969f5ab6bef2346ea7c72161ee31817c83a73df356b8b586aa67d8d50e459977';
const coverHash = '99d880b187a164297c1d758b1c8a79dda875c12c85725631c02f6723ee4faeca';
// Shared with the retired desktop schedule, including during the handoff.
const retryKey = '515a5707-8ad7-42ff-8558-a78edaaa8ca2';
const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
type Db = Pick<PrismaClient, 'statusAuditLog'>;
type Stage = 'ready' | 'claimed' | 'accepted' | 'final';

export async function runChristmasSend(
  db: Db,
  env: Record<string, string | undefined> = process.env,
  now: () => number = Date.now,
  request: typeof fetch = fetch,
) {
  const tick = now();
  if (env.RAILWAY_SERVICE_ID !== 'f0c49ea1-9ae3-4733-9921-f4ff27ffa5cd' ||
      env.RAILWAY_ENVIRONMENT_ID !== '784b0447-11a7-4aa7-8cce-c1eb13b22624' ||
      !env.RAILWAY_REPLICA_ID || !Number.isFinite(tick) ||
      tick < start - 12 * 60 * minute || tick >= start + 45 * minute) return;
  const token = env.LINE_CHANNEL_ACCESS_TOKEN?.trim();
  if (!token) return { status: 'missing_channel' };

  const id = (stage: Stage) => 'line-xmas26-20261220-1230-' + stage;
  const read = (stage: Stage) => db.statusAuditLog.findUnique({
    where: { id: id(stage) }, select: { metadataJson: true },
  });
  // The database primary key serializes all replicas and survives restarts.
  const record = async (stage: Stage, metadata: object) => (await db.statusAuditLog.createMany({
    data: [{
      id: id(stage), entityType: 'line_xmas26', entityId: scheduledAt,
      newStatus: stage, actorType: 'system', metadataJson: JSON.stringify(metadata),
    }],
    skipDuplicates: true,
  })).count === 1;

  const api = (path: string, body?: object) => request('https://api.line.me/v2/bot/' + path, {
    method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(10_000),
    headers: {
      Authorization: 'Bearer ' + token, 'Content-Type': 'application/json',
      ...(path === 'message/narrowcast' ? { 'X-Line-Retry-Key': retryKey } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const get = async (path: string) => {
    const response = await api(path);
    if (!response.ok) throw new Error('LINE check failed');
    return response.json();
  };

  if (tick >= start) {
    if (await read('final')) return;
    const accepted = await read('accepted');
    if (accepted) {
      const requestId = JSON.parse(accepted.metadataJson ?? '{}').requestId;
      if (!requestId || typeof requestId !== 'string') return { status: 'unknown' };
      const { phase, targetCount, successCount, failureCount, errorCode, acceptedTime, completedTime } =
        await get('message/progress/narrowcast?requestId=' + encodeURIComponent(requestId));
      const result = { phase, targetCount, successCount, failureCount, errorCode, acceptedTime, completedTime };
      if (phase === 'succeeded' || phase === 'failed') await record('final', result);
      return { status: 'progress', ...result };
    }
    // No recovery send on timeout, ambiguous response, late tick or missing preflight.
    if (await read('claimed')) return { status: 'unconfirmed_do_not_resend' };
    if (!inSlot(tick)) return { status: 'expired' };
  }
  const ready = await read('ready');
  if (tick < start && ready) return;
  if (tick >= start && !ready) return { status: 'not_preflighted' };

  const messages = christmasForChat('user', 'text', '聖誕回家測驗', path => origin + path, tick);
  if (messages?.length !== 1 || sha(JSON.stringify(messages)) !== cardHash) return { status: 'card_changed' };
  const [info, hook, quota, usage, validated, cover] = await Promise.all([
    get('info'), get('channel/webhook/endpoint'), get('message/quota'), get('message/quota/consumption'),
    api('message/validate/narrowcast', { messages }),
    request(origin + '/line/events/xmas26-door.jpg', { redirect: 'error', signal: AbortSignal.timeout(10_000) }),
  ]);
  if (info.basicId !== '@902rkfzv' || info.premiumId !== '@furmosa' || info.displayName !== '匠寵' ||
      hook.active !== true || new URL(hook.endpoint).origin !== origin) return { status: 'wrong_channel' };
  if (!validated.ok || !cover.ok || sha(Buffer.from(await cover.arrayBuffer())) !== coverHash) {
    return { status: 'invalid_assets' };
  }
  if (quota.type !== 'limited' || quota.value !== 200 || !Number.isSafeInteger(usage.totalUsage) ||
      usage.totalUsage < 0 || usage.totalUsage >= 200) return { status: 'free_quota_unavailable' };
  const limit = { max: 200 - usage.totalUsage, upToRemainingQuota: true };
  if (tick < start) {
    if (now() >= start) return { status: 'late_preflight' };
    const result = { status: 'ready', scheduledAt, max: limit.max, cardHash };
    if (await record('ready', result)) return result;
    return;
  }

  if (!inSlot(now())) return { status: 'expired' };
  if (!await record('claimed', limit)) return;
  if (!inSlot(now())) return { status: 'expired' };
  const response = await api('message/narrowcast', { messages, limit });
  if (response.status !== 202 && response.status !== 409) return { status: 'stopped', http: response.status };
  const requestId = response.headers.get(response.status === 202 ? 'x-line-request-id' : 'x-line-accepted-request-id');
  if (!requestId) return { status: 'unknown' };
  await record('accepted', { requestId });
  return { status: 'accepted', max: limit.max, http: response.status };
}
