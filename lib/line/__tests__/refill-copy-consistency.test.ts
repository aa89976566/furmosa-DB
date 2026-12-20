import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { REFILL_INTRO_COPY, REFILL_INTRO_PRODUCTS, REFILL_PLAN_FAQ } from '@/lib/jar-exchange/refill-plan-content';
import { JAR_EXPLAIN_DIALOGUE, JAR_FLOW_STORY } from '@/lib/line/brand-worlds';

describe('LINE 換罐文案一致性', () => {
  it('只介紹目前三款換罐內容', () => {
    assert.deepEqual(
      REFILL_INTRO_PRODUCTS.map((item) => item.name),
      ['棒棒牛', '菜菜雞', '脆脆鴨'],
    );
    const veggieChicken = REFILL_INTRO_PRODUCTS.find((item) => item.name === '菜菜雞');
    assert.match(veggieChicken?.description ?? '', /鴨喉嚨/);
  });

  it('所有主要入口都使用相同集點規則', () => {
    const copy = JSON.stringify({
      intro: REFILL_INTRO_COPY,
      faq: REFILL_PLAN_FAQ,
      dialogue: JAR_EXPLAIN_DIALOGUE,
      flow: JAR_FLOW_STORY,
    });
    assert.ok(copy.includes('第一罐 NT$129'));
    assert.ok(copy.includes('NT$99 續罐'));
    assert.match(copy, /完整空罐/);
    assert.match(copy, /口味都可以改選|其他口味/);
    assert.match(copy, /第一罐與續罐|每瓶新罐/);
    assert.match(copy, /8 位序號/);
    assert.doesNotMatch(copy, /首罐不計點/);
    assert.match(copy, /10 點/);
    assert.ok(copy.includes('NT$200'));
    assert.match(copy, /同一間/);
    assert.doesNotMatch(copy, /棒棒雞|7 種|每兩週|毛孩去美容|美容店確認預約|金額依.*門市/);
  });
});

it('換罐入口及已付款通知只說明到店領取，不發一般購物匯款指示', async t => {
  const { createRequire, default: Module } = await import('node:module');
  const load = createRequire(import.meta.url);
  const pushes: unknown[] = [];
  function replace(name: string, value: unknown) {
    const path = load.resolve(name);
    const previous = load.cache[path];
    const fake = new Module(path);
    fake.exports = value;
    fake.loaded = true;
    load.cache[path] = fake;
    t.after(() => { if (previous) load.cache[path] = previous; else delete load.cache[path]; });
  }
  t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network request'));
  const order = {
    id: 'refill-ci', customer: { lineUserId: 'local-user' }, merchant: { name: 'CI 門市' }, orderType: 'first',
    deliveryMode: 'first', paidAt: new Date(), status: 'paid_waiting_return', baseAmount: 129, extraAmount: 0, totalAmount: 129,
  };
  const jobs = new Map<string, { type: string; payload: unknown; status: string }>();
  replace('@/lib/prisma', { prisma: {
    refillOrder: { findUnique: async () => ({ ...order }) },
    automationJob: {
      upsert: async ({ create }: { create: { jobKey: string; type: string; payload: unknown } }) => {
        if (!jobs.has(create.jobKey)) jobs.set(create.jobKey, { ...create, status: 'pending' });
        return { id: create.jobKey };
      },
      updateMany: async ({ where }: { where: { id: string } }) => {
        const job = jobs.get(where.id);
        if (!job || job.status !== 'pending') return { count: 0 };
        job.status = 'processing';
        return { count: 1 };
      },
      findUniqueOrThrow: async ({ where }: { where: { id: string } }) => ({ id: where.id, ...jobs.get(where.id)! }),
      update: async ({ where, data }: { where: { id: string }; data: { status: string } }) => {
        jobs.get(where.id)!.status = data.status;
      },
    },
  } });
  replace('@/lib/line/push', { pushLineMessages: async (_uid: string, messages: unknown) => {
    pushes.push(messages);
    return { ok: true };
  } });
  const { notifyRefillPaid } = load('@/lib/refill/notify') as typeof import('@/lib/refill/notify');
  const { buildJarStartMessages } = load('@/lib/line/flex-hubs') as typeof import('@/lib/line/flex-hubs');
  const entry = buildJarStartMessages({ registered: true, refillLiffUrl: 'https://example.test/liff/refill' });
  assert.match(JSON.stringify(entry), /liff\/refill/);
  await notifyRefillPaid('refill-ci');
  assert.equal(pushes.length, 1);
  assert.match(JSON.stringify(pushes), /首罐 NT\$129/);
  assert.match(JSON.stringify(pushes), /CI 門市/);
  const { enqueueRefillPaidNotification, processAutomationJob } =
    load('@/lib/automation/line-jobs') as typeof import('@/lib/automation/line-jobs');
  for (const originalSent of [true, false]) {
    jobs.clear();
    pushes.length = 0;
    Object.assign(order, {
      orderType: 'exchange', deliveryMode: 'exchange', status: 'paid_waiting_return',
      baseAmount: 99, extraAmount: 0, totalAmount: 99,
    });
    const base = await enqueueRefillPaidNotification(order.id);
    if (originalSent) {
      await processAutomationJob(base.id);
      assert.match(JSON.stringify(pushes), /續罐 NT\$99.*記得帶空罐/);
      pushes.length = 0;
    }
    order.status = 'awaiting_extra_payment';
    await notifyRefillPaid(order.id);
    assert.deepEqual(pushes, []);
    Object.assign(order, { deliveryMode: 'first', status: 'paid_waiting_return', extraAmount: 30, totalAmount: 129 });
    const correction = await enqueueRefillPaidNotification(order.id, undefined, 'extra_topup');
    assert.notEqual(correction.id, base.id);
    assert.equal((await enqueueRefillPaidNotification(order.id, undefined, 'extra_topup')).id, correction.id);
    await processAutomationJob(base.id);
    assert.deepEqual(pushes, [], 'delayed base reminder must not ask for a jar');
    await Promise.all([processAutomationJob(correction.id), processAutomationJob(correction.id)]);
    assert.equal(pushes.length, 1);
    assert.match(JSON.stringify(pushes), /已補差額 NT\$30.*NT\$129.*不用帶空罐/);
    assert.doesNotMatch(JSON.stringify(pushes), /首罐|記得帶空罐|再付款/);
    for (const status of ['completed', 'cancelled', 'expired', 'payment_failed']) {
      order.status = status;
      await notifyRefillPaid(order.id, 'extra_topup');
      await notifyRefillPaid(order.id);
    }
    assert.equal(pushes.length, 1);
  }
  assert.doesNotMatch(JSON.stringify([entry, pushes]), /轉帳|匯款|末五碼|宅配|line-shop/);
});
