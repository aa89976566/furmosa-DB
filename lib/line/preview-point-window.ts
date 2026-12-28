import { prisma } from '@/lib/prisma';
import { readLinePointsCard } from '@/lib/line/member-context';
import { memberEntryMessages } from '@/lib/line/member-entry';
import { isIsolatedPreview } from '@/lib/refill/preview-payment-reconciliation';
import { previewOrdersIntent } from '@/lib/line/receipt-launch';

import { createHash } from 'node:crypto';
import { getCurrentUser } from '@/lib/auth';

// One private test member. No serial redemption, payment, coupon or order actions.
export const begin = Date.parse('2026-12-28T15:16:00.795Z');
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

// Bind the two authenticated message events to the bot that was checked at activation.
const binding = (bot:string) => createHash('sha256').update(bot).digest('hex');
export async function takeIssued(destination:string) {
  for (const [slot, state] of [['1','issued'],['2','accepted-1']]) {
    const {count} = await prisma.statusAuditLog.updateMany({
      where:{id:run(), entityId:binding(destination), entityType:traceType, newStatus:state},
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

export async function connectExisting() {
  const cfg = windowConfig();
  if (!cfg || (await getCurrentUser())?.role !== 'admin') return;
  if (await readTrace()) return;
  const bot = await testBot(cfg.token);
  const uid = await recipient();
  if (!bot || !uid || !(await balanceCard(uid))?.expected) return;
  const id = binding(bot);
  const endpoint = await fetch(route+'channel/webhook/endpoint', {
    headers:{ Authorization:'Bearer '+cfg.token }, cache:'no-store', redirect:'error', signal:AbortSignal.timeout(3800),
  });
  if (!endpoint.ok) { console.warn('preview-point endpoint check failed'); return; }
  const link = await endpoint.json();
  if (link.active !== true || !/^https:\/\/furmosa-payment-stage-check-[a-z0-9]{9}-aa89976566s-projects\.vercel\.app\/api\/line-test-my7f6aor$/.test(link.endpoint)) {
    console.warn('preview-point endpoint not active'); return;
  }
  if (!windowConfig()) return;
  const lock = await prisma.statusAuditLog.createMany({data:[{
    id:run(), entityId:id, entityType:traceType, newStatus:'issued', actorType:'system',
  }],skipDuplicates:true});
  if (lock.count===1) console.info("preview-point ready liveMember=1 format=message validated=1 existing=1");
}
