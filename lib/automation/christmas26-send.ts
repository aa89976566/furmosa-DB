import { createHash } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { allowsExternalEffects } from '../external-effects.ts';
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
type Db = Pick<PrismaClient, 'statusAuditLog' | '$queryRaw'>;
type Stage = 'direct_ready' | 'claimed' | 'accepted' | 'final';

const target = 200;
type Candidate = { uid: string, days: number };

// 'welcome' is written after a successful reply to a signed follow event.
// Rank by distinct recent interaction dates (not message volume), then recency.
// No names, chat bodies or customer records leave the database in this query.
async function rankedFriends(db: Db) {
  return db.$queryRaw<Candidate[]>`
    WITH friends AS (
      SELECT m."lineUserId" AS uid,
             (m."triggerReplyAt"->>'welcome')::timestamptz AT TIME ZONE 'UTC' AS followed
      FROM "LineMenuState" m
      WHERE m."lineUserId" ~ '^U[0-9a-f]{32}$'
        AND m."triggerReplyAt"->>'welcome' ~ '^2026-[0-9]{2}-[0-9]{2}T[0-9:.]+Z$'
        AND NOT EXISTS (SELECT 1 FROM merchant_settings r WHERE r.booking_notify_line_user_id = m."lineUserId")
        AND NOT EXISTS (
          SELECT 1 FROM "Customer" c WHERE c."lineUserId" = m."lineUserId"
          AND (c.type <> 'individual' OR c.tags ~* '(測試|內部|員工|拒收|拒絕行銷|退訂|不推播|不接收|勿擾|黑名單|封鎖|test|staff|opt.out|unsubscrib|do.not.contact)'
            OR c.name ~* '(測試|內部帳號|^test[ 0-9]*$)')
        )
    ), activity AS (
      SELECT "lineUserId" AS uid, "updatedAt" AS ts FROM "LineChatSession"
      UNION ALL SELECT "lineUserId", "lastMenuSentAt" FROM "LineMenuState"
      UNION ALL SELECT m."lineUserId", t.value::timestamptz AT TIME ZONE 'UTC'
        FROM "LineMenuState" m CROSS JOIN LATERAL jsonb_each_text(m."triggerReplyAt") t
        WHERE t.key <> 'welcome' AND t.value ~ '^2026-[0-9]{2}-[0-9]{2}T[0-9:.]+Z$'
      UNION ALL SELECT s.line_user_id, m.sent_at
        FROM conversation_sessions s JOIN conversation_messages m ON m.session_id = s.id
        WHERE m.sender_type = 'customer' AND m.line_message_id IS NOT NULL
    ), ranked AS (
      SELECT f.uid, f.followed,
             count(DISTINCT (a.ts + interval '8 hours')::date)::int AS days,
             max(a.ts) AS recent
      FROM friends f LEFT JOIN activity a ON a.uid = f.uid
        AND a.ts > f.followed + interval '1 minute'
        AND a.ts >= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') - interval '90 days'
        AND a.ts <= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
      WHERE f.followed <= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
      GROUP BY f.uid, f.followed
    )
    SELECT uid, days FROM ranked
    ORDER BY days DESC, recent DESC NULLS LAST, followed DESC, uid ASC
    LIMIT 500
  `;
}

// Only in memory. Confirm each follow record with the same OA's profile endpoint.
// Batches retain the SQL order even if requests finish out of order.
async function verifiedRecipients(db: Db, api: (path: string) => Promise<Response>, stop: () => boolean) {
  const rows = await rankedFriends(db);
  const seen = new Set<string>();
  const ordered = rows.filter(({ uid }) => {
    if (!/^U[0-9a-f]{32}$/.test(uid) || seen.has(uid)) return false;
    seen.add(uid);
    return true;
  });
  const to: string[] = [];
  let active90 = 0;
  let checked = 0;
  for (let i = 0; i < ordered.length && to.length < target && !stop(); i += 8) {
    const verified = await Promise.all(ordered.slice(i, i + 8).map(async row => {
      const res = await api('profile/' + row.uid);
      if (res.status === 404) return null;
      if (!res.ok) throw new Error('LINE profile check unavailable');
      const data = await res.json();
      if (data.userId !== row.uid || typeof data.displayName !== 'string' || !data.displayName.trim() ||
          /測試|內部帳號|匠寵|furmosa|^test(?:[ _-]*\d*)?$/i.test(data.displayName.trim())) return null;
      return row;
    }));
    checked += verified.length;
    for (const row of verified) {
      if (!row || to.length >= target) continue;
      to.push(row.uid);
      if (row.days > 0) active90++;
    }
  }
  return { to, active90, checked };
}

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
      tick < start - 12 * 60 * minute || tick >= start + 25 * minute) return;
  if (!allowsExternalEffects({ APP_ENV: env.APP_ENV, EXTERNAL_EFFECTS_MODE: env.EXTERNAL_EFFECTS_MODE })) return;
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
      ...(path === 'message/multicast' ? { 'X-Line-Retry-Key': retryKey } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const get = async (path: string) => {
    const response = await api(path);
    if (!response.ok) throw new Error('LINE check failed');
    return response.json();
  };

  if (await read('final')) return;
  if (await read('accepted')) {
    if (tick < start + 5 * minute) return;
    // Multicast has no per-request delivery progress. Account usage is only a cross-check.
    const { totalUsage } = await get('message/quota/consumption');
    if (!Number.isSafeInteger(totalUsage)) return { status: 'usage_unknown' };
    const result = { status: 'account_usage', totalUsage };
    if (totalUsage === target || tick >= start + 15 * minute) await record('final', result);
    return result;
  }
  if (await read('claimed')) return { status: 'unconfirmed_do_not_resend' };
  if (tick >= start && !inSlot(tick)) return { status: 'expired' };
  // The retired random campaign's 'ready' marker can never authorize a targeted send.
  const ready = await read('direct_ready');
  if (tick < start && ready) return;
  if (tick >= start && !ready) return { status: 'not_preflighted' };

  const messages = christmasForChat('user', 'text', '聖誕回家測驗', path => origin + path, tick);
  if (messages?.length !== 1 || sha(JSON.stringify(messages)) !== cardHash) return { status: 'card_changed' };
  const [info, hook, quota, usage, validated, cover] = await Promise.all([
    get('info'), get('channel/webhook/endpoint'), get('message/quota'), get('message/quota/consumption'),
    api('message/validate/multicast', { messages }),
    request(origin + '/line/events/xmas26-door.jpg', { redirect: 'error', signal: AbortSignal.timeout(10_000) }),
  ]);
  if (info.basicId !== '@902rkfzv' || info.premiumId !== '@furmosa' || info.displayName !== '匠寵' ||
      hook.active !== true || new URL(hook.endpoint).origin !== origin) return { status: 'wrong_channel' };
  if (!validated.ok || !cover.ok || sha(Buffer.from(await cover.arrayBuffer())) !== coverHash) {
    return { status: 'invalid_assets' };
  }
  const free = (plan: { type: string, value: number }, used: { totalUsage: number }) =>
    plan.type === 'limited' && plan.value === target && used.totalUsage === 0;
  if (!free(quota, usage)) return { status: 'free_quota_unavailable' };

  const { to, active90, checked } = await verifiedRecipients(db, api, () =>
    tick < start ? now() >= start : !inSlot(now()));
  if (tick < start && now() >= start) return { status: 'late_preflight' };
  if (tick >= start && !inSlot(now())) return { status: 'expired' };
  const counts = { targetCount: to.length, active90, checked };
  if (to.length !== target || new Set(to).size !== target) return { status: 'insufficient_friends', ...counts };
  if (tick < start) {
    const result = { status: 'direct_ready', scheduledAt, ...counts, cardHash };
    if (await record('direct_ready', result)) return result;
    return;
  }

  const [lastQuota, lastUsage] = await Promise.all([get('message/quota'), get('message/quota/consumption')]);
  if (!free(lastQuota, lastUsage)) return { status: 'free_quota_unavailable' };
  if (!inSlot(now())) return { status: 'expired' };
  if (!await record('claimed', counts)) return;
  if (!inSlot(now())) return { status: 'expired' };
  const response = await api('message/multicast', { to, messages });
  if (response.status !== 200 && response.status !== 409) return { status: 'stopped', http: response.status };
  const requestId = response.headers.get(response.status === 200 ? 'x-line-request-id' : 'x-line-accepted-request-id');
  if (!requestId) return { status: 'unknown' };
  const accepted = { status: 'accepted', http: response.status, ...counts, acceptedAt: new Date(now()).toISOString() };
  await record('accepted', { ...accepted, requestId });
  return accepted;
}
