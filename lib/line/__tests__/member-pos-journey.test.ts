import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import Module, { createRequire } from 'node:module';
import test from 'node:test';

const enabled = process.env.RF_ISOLATED_SIGNUP_TEST === '1' &&
  process.env.CI === 'true' && process.env.NODE_ENV === 'test' && process.env.APP_ENV === 'test' &&
  process.env.EXTERNAL_EFFECTS_MODE === 'disabled';

test('隔離資料庫：LINE 註冊及補店後，未交易即列入本店 POS，保留停用店歷史', {
  skip: enabled ? false : 'requires the opt-in disposable CI database',
}, async t => {
  // Validate the disposable CI target before importing Prisma or app pages.
  const url = process.env.DATABASE_URL;
  assert.ok(url && URL.canParse(url) && url === process.env.DIRECT_URL);
  const target = new URL(url);
  assert.ok(target.protocol === 'postgresql:' && target.hostname === '127.0.0.1' &&
    target.username === 'ci' && target.pathname === '/ci' && !target.search && !target.hash);
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected external request'));
  t.after(() => assert.equal(fetch.mock.callCount(), 0));

  const key = randomUUID();
  const firstLine = 'first-' + key;
  const secondLine = 'second-' + key;
  const load = createRequire(import.meta.url);
  const { renderToStaticMarkup } = load('react-dom/server') as typeof import('react-dom/server');
  const { JSDOM } = load('jsdom');
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'React');
  Object.assign(globalThis, { React: load('react') });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'React', previous);
    else Reflect.deleteProperty(globalThis, 'React');
  });
  // Only external identities and the client-side shell are synthetic. Load the real POS
  // server page, merchant mapping, tenant-scoped member query and member list markup.
  let merchantId = '';
  const loader = Module as typeof Module & { _load: (...args: unknown[]) => unknown };
  const original = loader._load.bind(Module);
  const mock = t.mock.method(loader, '_load', (request: unknown, ...args: unknown[]) => {
    if (request === '@/lib/merchant-auth') return {
      requireMerchantSession: async () => ({ merchantId, username: 'offline' }),
    };
    if (request === '@/components/pos/refill-workspace') return { RefillWorkspace: () => null };
    if (request === '@/lib/line/verify-id-token') return {
      verifyLineIdToken: async (idToken: string) => {
        assert.ok(idToken === firstLine || idToken === secondLine);
        return { sub: idToken };
      },
    };
    return original(request, ...args);
  });
  const { registerOrUpdateLineCustomer, completeMissingLineCustomerStore, getLineMemberDashboard } =
    load('../liff-customer') as typeof import('../liff-customer');
  const { default: page } = load('@/app/pos/refill/page') as typeof import('@/app/pos/refill/page');
  mock.mock.restore();
  const { prisma } = await import('@/lib/prisma');
  const { listSignupStores } = await import('@/lib/stores/signup-stores');
  const { getRefillEligibility } = await import('@/lib/refill/service');
  const { readLinePointsCard } = await import('../member-context');
  const { memberEntryMessages } = await import('../member-entry');

  const merchants: string[] = [];
  const stores: string[] = [];
  t.after(async () => {
    try {
      const users = await prisma.customer.findMany({
        where: { lineUserId: { in: [firstLine, secondLine] } }, select: { id: true },
      });
      const ids = { in: users.map(row => row.id) };
      await prisma.$transaction([
        prisma.refillOrder.deleteMany({ where: { customerId: ids } }),
        prisma.groomingCoupon.deleteMany({ where: { customerId: ids } }),
        prisma.customer.deleteMany({ where: { id: ids } }),
        prisma.store.deleteMany({ where: { id: { in: stores } } }),
        prisma.merchant.deleteMany({ where: { id: { in: merchants } } }),
      ]);
    } finally {
      await prisma.$disconnect();
    }
  });
  async function partner(label: string, name: string) {
    const row = await prisma.merchant.create({ data: {
      merchantId: 'CI-' + label + '-' + key, name, status: 'active',
      commercialModules: { create: { mode: 'jar_exchange', effectiveFrom: new Date('2024-01-01') } },
    } });
    merchants.push(row.id);
    return row;
  }
  async function store(name: string, slug: string) {
    const row = await prisma.store.create({ data: { name, slug, secretToken: randomUUID() } });
    stores.push(row.id);
    return row.slug;
  }
  const main = await partner('A', '合成甲店 ' + key);
  const legacy = await partner('B', '合成乙店 ' + key);
  const slug = await store(main.name, 'ci_a_' + key.replaceAll('-', '_'));
  const oldSlug = await store(legacy.name, 'historic_' + key.replaceAll('-', '_'));
  const selectable = async (value: string) => (await listSignupStores()).some(row => row.slug === value);
  assert.ok(await selectable(slug));
  assert.ok(await selectable(oldSlug));

  async function roster(id: string, member = '', ready = true) {
    merchantId = id;
    const view = await page({ searchParams: Promise.resolve({ member }) });
    assert.equal(view.props.account.merchantId, id);
    const fragment: DocumentFragment = JSDOM.fragment(renderToStaticMarkup(view.props.memberList));
    assert.equal(fragment.querySelector('h2')?.textContent, '本店會員');
    assert.equal(Boolean(fragment.querySelector('input[name=member]')), ready);
    // A failed search echoes the search text in the input. Only list rows count as a hit.
    return Array.from(fragment.querySelectorAll('li'), li => Array.from(
      li.querySelectorAll('span'), span => span.textContent,
    ));
  }
  const name = '同名會員';
  assert.deepEqual(await getLineMemberDashboard(firstLine), { registered: false });
  const first = await registerOrUpdateLineCustomer({
    idToken: firstLine, registerOnly: true, name, signupStore: slug,
    petSpecies: 'dog', petSpeciesOther: null, petName: '甲', petBreed: null, petAgeYears: null, petBirthday: null,
  });
  assert.equal(first.isNew, true);
  const firstRow = [[name, first.customerCode]];
  assert.deepEqual(await roster(main.id), firstRow);
  assert.deepEqual(await roster(main.id, first.customerCode.toUpperCase()), firstRow);
  assert.deepEqual(await roster(legacy.id, first.customerCode), []);

  const second = await prisma.customer.create({
    data: { name, customerId: 'legacy-' + key, lineUserId: secondLine },
  });
  const eligibility = (customerId: string) => getRefillEligibility({ customerId, customerName: name });
  const bind = (signupStore: string) => completeMissingLineCustomerStore({ idToken: secondLine, signupStore });
  assert.equal((await readLinePointsCard(secondLine)).member.state, 'member_missing_store');
  await assert.rejects(eligibility(second.id), { code: 'STORE_NOT_BOUND' });
  assert.deepEqual(await roster(legacy.id, second.customerId), []);
  assert.equal((await bind(oldSlug)).updated, true);
  assert.equal((await bind(oldSlug)).updated, false);
  assert.equal((await bind(slug)).updated, false);
  assert.equal((await readLinePointsCard(secondLine)).member.state, 'member_ready');
  assert.equal((await eligibility(second.id)).store.merchantId, legacy.id);
  const secondRow = [[name, second.customerId]];
  assert.deepEqual(await roster(legacy.id, second.customerId), secondRow);
  assert.deepEqual(await roster(main.id, second.customerId), []);
  assert.deepEqual(await roster(legacy.id, name), secondRow);
  assert.deepEqual(await roster(main.id, name), firstRow);
  const members = { in: [first.customerId, second.id] };
  const where = { customerId: members };
  assert.deepEqual(await Promise.all([
    prisma.order.count({ where }), prisma.refillOrder.count({ where }),
    prisma.jarCode.count({ where: { redeemedByCustomerId: members } }),
    prisma.memberPointsLedger.count({ where }), prisma.groomingCoupon.count({ where }),
  ]), [0, 0, 0, 0, 0]);

  const customerId = first.customerId;
  await prisma.memberPointsLedger.create({ data: {
    customerId, sourceType: 'manual_adjustment', pointsChange: 9, balanceAfter: 9, createdAt: new Date(0),
  } });
  await prisma.groomingCoupon.create({ data: {
    customerId, couponCode: key, storeId: slug, storeName: main.name, discountAmount: 200,
    pointsUsed: 10, expiresAt: new Date(Date.now() + 86400000),
  } });
  const order = await prisma.refillOrder.create({ data: {
    customerId, merchantId: main.id, orderType: 'first', deliveryMode: 'first',
    baseAmount: 129, totalAmount: 129, status: 'completed',
  } });
  await prisma.memberPointsLedger.create({ data: {
    customerId, sourceType: 'refill_completed', sourceRefId: order.id, pointsChange: 1, balanceAfter: 10,
  } });
  const before = await getLineMemberDashboard(firstLine);
  assert.equal(before.registered, true);
  assert.equal(before.storeUnavailable, false);
  assert.equal(before.totalPointsBalance, 10);
  assert.equal(before.pointsBalance, 1, '來源店家不明的舊點數只保留總帳');
  assert.equal(before.rewardProgress.remaining, 9);
  assert.equal(before.rewardProgress.canRedeem, false);
  assert.equal(before.availableCoupons[0]?.couponCode, key);
  assert.equal(before.recentPreorders[0]?.id, order.id);
  await prisma.merchant.update({ where: { id: main.id }, data: { status: 'inactive' } });
  assert.equal(await selectable(slug), false);
  assert.equal((await completeMissingLineCustomerStore({ idToken: firstLine, signupStore: oldSlug })).updated, false);
  await assert.rejects(eligibility(customerId), { code: 'STORE_NOT_READY' });
  const card = await readLinePointsCard(firstLine);
  assert.equal(card.storePointsBalance, before.pointsBalance);
  assert.equal(card.pointsBalance, before.totalPointsBalance);
  const savings = JSON.stringify(await memberEntryMessages(card.member, 'savings', { points: card }));
  assert.match(savings, /本店目前點數：1.*全部點數：10 點.*再集 9 點/);
  assert.doesNotMatch(savings, /jd=cp_groom/);
  const chat = JSON.stringify(await memberEntryMessages(card.member, 'refill', { points: card }));
  assert.match(chat, /聯絡匠寵/);
  assert.doesNotMatch(chat, /缺貨|無庫存|jd=jar_reg/);
  assert.deepEqual(await getLineMemberDashboard(firstLine), { ...before, storeUnavailable: true });
  assert.deepEqual(await roster(legacy.id, first.customerCode), []);

  // A submitted surcharge is a lookup only. Do not send any provider
  // response to the client or show the customer a new payment instruction.
  const due = await prisma.refillOrder.create({ data: {
    customerId: second.id, merchantId: legacy.id, orderType: 'exchange', deliveryMode: 'exchange',
    paidAt: new Date(), baseAmount: 99, totalAmount: 99, status: 'awaiting_extra_payment',
    payments: { create: { purpose: 'refill', amount: 99, status: 'paid', merchantTradeNo: randomUUID() } },
  } });
  const latest = async () => {
    const member = await getLineMemberDashboard(secondLine);
    assert.ok(member.registered);
    const row = member.recentPreorders[0];
    assert.equal(row.id, due.id);
    assert.ok(!JSON.stringify(row).includes('callbackPayload') && !('payments' in row));
    return row.statusLabel;
  };
  assert.equal(await latest(), '等待補款');
  const extra = await prisma.paymentOrder.create({ data: {
    refillOrderId: due.id, purpose: 'extra_topup', amount: 30, merchantTradeNo: randomUUID(), status: 'pending',
  } });
  assert.equal(await latest(), '補款確認中');
  await prisma.paymentOrder.update({ where: { id: extra.id }, data: { status: 'failed', callbackPayload: { RtnCode: '10300066' } } });
  assert.equal(await latest(), '補款確認中');
  await prisma.paymentOrder.update({ where: { id: extra.id }, data: { callbackPayload: { RtnCode: '10100251' } } });
  assert.equal(await latest(), '等待補款');

  // The historic slug is safe only while it belongs to one uniquely identifiable merchant.
  const duplicate = await partner('C', legacy.name);
  assert.equal(await selectable(oldSlug), false);
  assert.deepEqual(await roster(legacy.id, second.customerId, false), []);
  assert.deepEqual(await roster(duplicate.id, second.customerId, false), []);
  await assert.rejects(eligibility(second.id), { code: 'STORE_NOT_READY' });
});
