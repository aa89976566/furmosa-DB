import { prisma } from '@/lib/prisma';
import { readLinePointsCard } from '@/lib/line/member-context';
import { memberEntryMessages } from '@/lib/line/member-entry';
import { isIsolatedPreview } from '@/lib/refill/preview-payment-reconciliation';
import { previewOrdersIntent } from '@/lib/line/receipt-launch';

import { randomUUID } from 'node:crypto';
import { getCurrentUser } from '@/lib/auth';
import { previewReceiptPair, receiptClaim, receiptRow, receiptSources, type ReceiptSource } from './preview-point-trace';

// One private test member. No serial redemption, payment, coupon or order actions.
export const begin = Date.parse('2026-12-30T02:17:23.840Z');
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


const run = () => process.env.VERCEL_GIT_COMMIT_SHA!;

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
  const { ids, messages:cards } = previewReceiptPair(result.balances);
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
  return { to:member.lineUserId, messages:cards, ids };
}

// Two independent Preview audit rows. Never expose the hidden button data.
export async function readTrace() {
  if (!windowConfig() || (await getCurrentUser())?.role !== 'admin') return null;
  const rows = await prisma.statusAuditLog.findMany({
    where:{OR: receiptSources.map(source => receiptRow(run(),source))},
    select:{id:true,newStatus:true,metadataJson:true},
  });
  if (!rows.length) return null;
  return receiptSources.map(source => {
    const row = rows.find(r => r.id === receiptRow(run(),source).id);
    return { source, state:row?.newStatus ?? 'missing', timing:row?.metadataJson };
  });
}
export async function recipient() {
  const member = await prisma.customer.findUnique({where:{customerId:testMember}, select:{lineUserId:true}});
  return member?.lineUserId;
}

export async function takeIssued(source: ReceiptSource, id: string, bot: string, uid: string) {
  const key = receiptClaim(run(), source, id, bot, uid);
  const updated = await prisma.statusAuditLog.updateMany({
    where:{...key,newStatus:'issued'},data:{newStatus:'received'},
  });
  return updated.count === 1 ? key : null;
}

export async function finishTrace(key: ReturnType<typeof receiptClaim>, status:'accepted'|'failed', times: Record<string,number>) {
  const updated = await prisma.statusAuditLog.updateMany({
    where:{...key,newStatus:'received'},data:{newStatus:status,metadataJson:JSON.stringify(times)},
  });
  return updated.count === 1;
}

export async function issueCard() {
  const cfg = windowConfig();
  if (!cfg || (await getCurrentUser())?.role !== 'admin') return;
  if (await readTrace()) return;
  const bot = await testBot(cfg.token);
  if (!bot) return;
  const endpoint = await fetch(route+'channel/webhook/endpoint', {
    headers:{ Authorization:'Bearer '+cfg.token }, cache:'no-store', redirect:'error', signal:AbortSignal.timeout(3800),
  });
  if (!endpoint.ok) { console.warn('preview-point endpoint check failed'); return; }
  const link = await endpoint.json();
  if (link.active !== true || !/^https:\/\/furmosa-payment-stage-check-[a-z0-9]{9}-aa89976566s-projects\.vercel\.app\/api\/line-test-my9i8ozk$/.test(link.endpoint)) {
    console.warn('preview-point endpoint not active'); return;
  }
  const payload = await prepareCard(cfg.token);
  if (!payload || !windowConfig()) return;
  const { ids, to, messages } = payload;
  const rows = receiptSources.map(source => receiptClaim(run(),source,ids[source],bot,to));
  const lock = await prisma.statusAuditLog.createMany({
    data:rows.map(row => ({...row,newStatus:'sending',actorType:'system'})),skipDuplicates:true,
  });
  if (lock.count !== rows.length || !windowConfig()) return;
  console.info('preview-point ready liveMember=1 format=postback validated=1 independent=2');
  const sent = await fetch(route + 'message/push', {
    method:'POST', headers:{ Authorization:'Bearer '+cfg.token, 'Content-Type':'application/json',
      'X-Line-Retry-Key':randomUUID() },
    body:JSON.stringify({to,messages}), cache:'no-store', redirect:'error', signal:AbortSignal.timeout(5000),
  }).catch(()=>null);
  const status = sent?.ok ? 'issued' : 'unconfirmed';
  const updated = await prisma.statusAuditLog.updateMany({
    where:{OR:rows,newStatus:'sending'},data:{newStatus:status},
  });
  console.info('preview-point ' + status + ' sample=receipt-buttons count=' + updated.count + ' result=' + (sent?.status ?? 0));
}
