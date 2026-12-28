import { prisma } from '@/lib/prisma';
import { readLinePointsCard } from '@/lib/line/member-context';
import { memberEntryMessages } from '@/lib/line/member-entry';
import { isIsolatedPreview } from '@/lib/refill/preview-payment-reconciliation';
import { previewOrdersIntent } from '@/lib/line/receipt-launch';

import { randomUUID } from 'node:crypto';
import { getCurrentUser } from '@/lib/auth';
import { buildPreviewPointButton, newPreviewPointCardId, previewPointResult, readPreviewPointMessage } from './preview-point-trace';

// One private test member. No serial redemption, payment, coupon or order actions.
export const begin = Date.parse('2026-12-28T11:23:48.501Z');
const end = begin + 30 * 60_000;
const testMember = 'furmosa-9903';
export const route = 'https://api.line.me/v2/bot/';

export function windowConfig() {
  if (!isIsolatedPreview() || process.env.LINE_LOGIN_CHANNEL_ID?.trim() !== '2011004252' ||
      !previewOrdersIntent('fm_refill_orders') || process.env.EXTERNAL_EFFECTS_MODE !== 'disabled' ||
      !/^[a-f0-9]{40}$/.test(process.env.VERCEL_GIT_COMMIT_SHA ?? '') ||
      Date.now() < begin || Date.now() >= end) return null;
  const secret = process.env.LINE_PREVIEW_CHANNEL_SECRET?.trim();
  const token = process.env.LINE_PREVIEW_CHANNEL_ACCESS_TOKEN?.trim();
  return token && secret ? {secret, token} : null;
}

export async function testBot(token: string): Promise<string | null> {
  const r = await fetch(route + 'info', { headers: { Authorization: 'Bearer ' + token },
    cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(3200) });
  if (!r.ok) return null;
  const bot = await r.json();
  return bot?.basicId === '@333huqke' && typeof bot.userId === 'string' && bot.userId ? bot.userId : null;
}


const run = () => 'preview_point_' + process.env.VERCEL_GIT_COMMIT_SHA;
const traceType = 'preview_points_tap';

export async function balanceCard(uid: string, id: string) {
  const snapshot = await readLinePointsCard(uid);
  const m = snapshot.member;
  if (m.state !== 'member_ready' || m.customer.customerId !== testMember ||
      m.storeName !== '好好寵物美容' || m.lineUserId !== uid) return null;
  const messages = [previewPointResult(id, await memberEntryMessages(m, 'savings', { points: snapshot }))];
  const view = JSON.stringify(messages);
  const expected = snapshot.storePointsBalance === 2 && snapshot.pointsBalance === 2 &&
    view.includes('本店目前點數：2 點') && view.includes('全部點數：2 點') &&
    view.includes('再集 8 點') && view.includes('NT$200') && view.includes(id);
  return { messages, expected };
}

export async function prepareCard(token: string, id: string) {
  const member = await prisma.customer.findUnique({ where: { customerId: testMember },
    select: { lineUserId: true } });
  if (!member?.lineUserId) return null;
  const result = await balanceCard(member.lineUserId, id);
  if (!result?.expected) return null;
  const card = buildPreviewPointButton(id);
  if (card.type !== 'flex') return null;
  const footer = card.contents.footer as { contents: { action: { type:string; text: string } }[] };
  if (footer.contents[0]?.action.type !== "message" || readPreviewPointMessage(footer.contents[0]?.action.text) !== id) return null;
  const validate = async (type: 'push' | 'reply', messages: unknown[]) => {
    const response = await fetch(route + 'message/validate/' + type, {
      method:'POST', headers:{ Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      cache: 'no-store', redirect:'error', signal: AbortSignal.timeout(4200),
      body: JSON.stringify({messages}),
    });
    if (!response.ok) console.warn('preview-point validate-' + type + ' status=' + response.status);
    return response.ok;
  };
  if (!(await Promise.all([validate('push', [card]), validate('reply', result.messages)])).every(Boolean)) return null;
  return { to:member.lineUserId, messages:[card] };
}

// Diagnostics use one non-customer audit row per run. Points, orders and coupons are never written.
export async function readTrace() {
  if (!windowConfig() || (await getCurrentUser())?.role !== 'admin') return null;
  return prisma.statusAuditLog.findUnique({
    where:{id:run()}, select:{entityId:true,newStatus:true,metadataJson:true},
  });
}

export async function recipient() {
  const member = await prisma.customer.findUnique({where:{customerId:testMember}, select:{lineUserId:true}});
  return member?.lineUserId;
}

export async function takeIssued(id:string) {
  return prisma.statusAuditLog.updateMany({
    where:{ id:run(), entityId:id, entityType:traceType, newStatus:'issued' },
    data:{newStatus:'received'},
  });
}
export async function finishTrace(id:string, status:'accepted'|'failed', times: Record<string,number>) {
  await prisma.statusAuditLog.updateMany({
    where:{id:run(),entityId:id,entityType:traceType,newStatus:'received'},
    data:{newStatus:status,metadataJson:JSON.stringify(times)},
  });
}

export async function issueCard() {
  const cfg = windowConfig();
  if (!cfg || (await getCurrentUser())?.role !== 'admin') return;
  if (await readTrace()) return;
  const id = newPreviewPointCardId();
  if (!await testBot(cfg.token)) return;
  const endpoint = await fetch(route+'channel/webhook/endpoint', {
    headers:{ Authorization:'Bearer '+cfg.token }, cache:'no-store', redirect:'error', signal:AbortSignal.timeout(3800),
  });
  if (!endpoint.ok) { console.warn('preview-point endpoint check failed'); return; }
  const link = await endpoint.json();
  if (link.active !== true || !/^https:\/\/furmosa-payment-stage-check-[a-z0-9]{9}-aa89976566s-projects\.vercel\.app\/api\/line-test-my76vogk$/.test(link.endpoint)) {
    console.warn('preview-point endpoint not active'); return;
  }
  const payload = await prepareCard(cfg.token, id);
  if (!payload || !windowConfig()) return;
  console.info("preview-point ready liveMember=1 format=message validated=1");
  const lock = await prisma.statusAuditLog.createMany({data:[{
    id:run(), entityId:id, entityType:traceType, newStatus:'sending', actorType:'system',
  }],skipDuplicates:true});
  if (lock.count !== 1) return;
  console.info('preview-point issue card=' + id);
  const sent = await fetch(route + 'message/push', {
    method:'POST', headers:{ Authorization:'Bearer '+cfg.token, 'Content-Type':'application/json',
      'X-Line-Retry-Key':randomUUID() },
    body:JSON.stringify(payload), cache:'no-store', redirect:'error', signal:AbortSignal.timeout(5000),
  }).catch(()=>null);
  const status = sent?.ok ? 'issued' : 'unconfirmed';
  await prisma.statusAuditLog.updateMany({where:{id:run(), entityId:id, newStatus:'sending'},data:{newStatus:status}});
  console.info('preview-point ' + status + ' card=' + id + ' result=' + (sent?.status ?? 0));
}
