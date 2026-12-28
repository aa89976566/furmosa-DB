import { prisma } from '@/lib/prisma';
import { readLinePointsCard } from '@/lib/line/member-context';
import { memberEntryMessages } from '@/lib/line/member-entry';
import { isIsolatedPreview } from '@/lib/refill/preview-payment-reconciliation';
import { previewOrdersIntent } from '@/lib/line/receipt-launch';

import { randomUUID } from 'node:crypto';
import { getCurrentUser } from '@/lib/auth';
import { buildJarSuccessFlex, buildJarAlreadyCreditedFlex } from './flex-hubs';
import { parseLineUserText } from './parse-message';

// One private test member. No serial redemption, payment, coupon or order actions.
export const begin = Date.parse('2026-12-28T11:58:07.960Z');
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

export async function balanceCard(uid: string) {
  const snapshot = await readLinePointsCard(uid);
  const m = snapshot.member;
  if (m.state !== 'member_ready' || m.customer.customerId !== testMember ||
      m.storeName !== '好好寵物美容' || m.lineUserId !== uid) return null;
  const [card] = await memberEntryMessages(m, 'savings', { points: snapshot });
  if (card?.type !== 'flex' || card.altText !== '點數折價券' || card.contents.type !== 'bubble') return null;
  // This read-only test channel offers no other navigation or coupon actions.
  const {size, body, styles} = card.contents;
  const messages = [{type:'flex',altText:card.altText,contents:{
    type:'bubble',size,body,styles:{body:(styles as {body:unknown}).body},
  }}];
  const view = JSON.stringify(messages);
  const expected = snapshot.storePointsBalance === 2 && snapshot.pointsBalance === 2 &&
    view.includes('本店目前點數：2 點') && view.includes('全部點數：2 點') &&
    view.includes('再集 8 點') && view.includes('NT$200');
  return { messages, expected, balances: {pointsBalance:snapshot.storePointsBalance, totalPointsBalance:snapshot.pointsBalance} };
}

export async function prepareCard(token: string) {
  const member = await prisma.customer.findUnique({ where: { customerId: testMember },
    select: { lineUserId: true } });
  if (!member?.lineUserId) return null;
  const result = await balanceCard(member.lineUserId);
  if (!result?.expected) return null;
  const cards = [buildJarSuccessFlex({...result.balances, pointsEarned:1}), buildJarAlreadyCreditedFlex(result.balances)];
  for (const [i,card] of cards.entries()) {
    if (card.type !== 'flex') return null;
    const footer = card.contents.footer as { contents: { action: { type:string; text: string; label:string } }[] };
    const action = footer.contents[0]?.action;
    if (footer.contents.length !== 1 || action?.type !== 'message' || action.text !== '查看我的點數' ||
        action.label !== action.text || parseLineUserText(action.text).kind !== 'savings') return null;
    const title = i === 0 ? '集點成功・示範（未加點）' : '已集過・示範（未加點）';
    card.altText = title;
    const body = card.contents.body as { contents: { text:string }[] };
    body.contents[0].text = title;
    if (i === 1) body.contents[1].text = body.contents[1].text.substring(body.contents[1].text.indexOf('本店目前點數'));
  }
  const validate = async (type: 'push' | 'reply', messages: unknown[]) => {
    const response = await fetch(route + 'message/validate/' + type, {
      method:'POST', headers:{ Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      cache: 'no-store', redirect:'error', signal: AbortSignal.timeout(4200),
      body: JSON.stringify({messages}),
    });
    if (!response.ok) console.warn('preview-point validate-' + type + ' status=' + response.status);
    return response.ok;
  };
  if (!(await Promise.all([validate('push', cards), validate('reply', result.messages)])).every(Boolean)) return null;
  return { to:member.lineUserId, messages:cards };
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

export async function takeIssued() {
  for (const [slot, state] of [['1','issued'],['2','accepted-1']]) {
    const {count} = await prisma.statusAuditLog.updateMany({
      where:{id:run(), entityType:traceType, newStatus:state},
      data:{newStatus:'received-'+slot},
    });
    if (count === 1) return slot;
  }
  return null;
}
export async function finishTrace(slot:string, status:'accepted'|'failed', times: Record<string,number>) {
  await prisma.statusAuditLog.updateMany({
    where:{id:run(),entityType:traceType,newStatus:'received-'+slot},
    data:{newStatus:status+'-'+slot,metadataJson:JSON.stringify(times)},
  });
}

export async function issueCard() {
  const cfg = windowConfig();
  if (!cfg || (await getCurrentUser())?.role !== 'admin') return;
  if (await readTrace()) return;
  const id = 'receipt-buttons';
  if (!await testBot(cfg.token)) return;
  const endpoint = await fetch(route+'channel/webhook/endpoint', {
    headers:{ Authorization:'Bearer '+cfg.token }, cache:'no-store', redirect:'error', signal:AbortSignal.timeout(3800),
  });
  if (!endpoint.ok) { console.warn('preview-point endpoint check failed'); return; }
  const link = await endpoint.json();
  if (link.active !== true || !/^https:\/\/furmosa-payment-stage-check-[a-z0-9]{9}-aa89976566s-projects\.vercel\.app\/api\/line-test-my783tjs$/.test(link.endpoint)) {
    console.warn('preview-point endpoint not active'); return;
  }
  const payload = await prepareCard(cfg.token);
  if (!payload || !windowConfig()) return;
  console.info("preview-point ready liveMember=1 format=message validated=1");
  const lock = await prisma.statusAuditLog.createMany({data:[{
    id:run(), entityId:id, entityType:traceType, newStatus:'sending', actorType:'system',
  }],skipDuplicates:true});
  if (lock.count !== 1) return;
  console.info('preview-point issue sample=' + id);
  const sent = await fetch(route + 'message/push', {
    method:'POST', headers:{ Authorization:'Bearer '+cfg.token, 'Content-Type':'application/json',
      'X-Line-Retry-Key':randomUUID() },
    body:JSON.stringify(payload), cache:'no-store', redirect:'error', signal:AbortSignal.timeout(5000),
  }).catch(()=>null);
  const status = sent?.ok ? 'issued' : 'unconfirmed';
  await prisma.statusAuditLog.updateMany({where:{id:run(), entityId:id, newStatus:'sending'},data:{newStatus:status}});
  console.info('preview-point ' + status + ' sample=' + id + ' result=' + (sent?.status ?? 0));
}
