import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import test from 'node:test';

test('LINE 新註冊、補店、舊按鈕、預購與歷史綁定使用一致的有效店家', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network request'));
  const active = { mode: 'jar_exchange', effectiveFrom: new Date(0), effectiveUntil: null };
  const ended = { ...active, effectiveUntil: new Date(1) };
  const future = { ...active, effectiveFrom: new Date('2100-01-01') };
  const source = [
    { slug: 'mer_current', name: '合成甲店', periods: [ended, active] },
    { slug: 'legacy', name: '合成乙店', periods: [], code: 'MER-B' },
    { slug: 'ended', name: '合成過期店', periods: [ended] },
    { slug: 'future', name: '合成未開店', periods: [future] },
    { slug: 'off', name: '合成下架店', periods: [active], status: 'inactive' },
    { slug: 'mer_refill', name: '合成隱藏店', periods: [] },
    { slug: 'other', name: '合成測試店', periods: [] },
    { slug: 'same', name: '同名合作店', periods: [] },
    { slug: 'same2', name: '同名合作店', periods: [] },
    { slug: 'consign', name: '合成純寄賣', periods: [{ ...active, mode: 'consignment' }] },
  ];
  const merchants = source.map(row => ({
    id: 'm-' + row.slug, merchantId: row.code ?? row.slug.toUpperCase().replace('_', '-'),
    name: row.name, status: row.status ?? 'active', commercialModules: row.periods,
  }));
  const stores = source.map(({ slug, name }) => ({ id: 's-' + slug, slug, name }));
  stores.push({ id: 's-orphan', slug: 'orphan', name: '未對應店' });
  const replies: unknown[] = [];
  type Binding = { storeId: string | null; storeName: string | null; signupStore: string | null };
  const empty: Binding = { storeId: null, storeName: null, signupStore: null };
  let member: Binding | null = null;
  const draft = { name: '甲', phone: 'synthetic', petName: '小甲', petSpecies: 'dog' };
  const chat = { lineUserId: 'offline', step: 'store', flow: 'register', payload: JSON.stringify(draft), updatedAt: new Date() };
  let inRegistration = false;
  let master: 'available' | 'empty' | 'error' = 'available';
  let suspendOnCommit = false;
  let stockReads = 0;
  let writes = 0;
  const db = {
    store: {
      findMany: async () => {
        if (master === 'error') throw new Error('unavailable');
        return master === 'empty' ? [] : stores;
      },
      findUnique: async ({ where }: { where: { slug: string } }) => stores.find(row => row.slug === where.slug),
    },
    merchant: {
      findMany: async ({ where }: { where?: { status?: string; OR?: unknown; name?: { equals: string } } }) => {
        if (where?.OR) return [];
        return merchants.filter(row => (!where?.status || row.status === where.status) &&
          (!where?.name || where.name.equals === row.name));
      },
      findUnique: async ({ where }: { where: { id: string } }) => merchants.find(row => row.id === where.id),
    },
    merchantCommercialModule: {
      findMany: async ({ where }: { where: { merchantId: string } }) =>
        merchants.find(m => m.id === where.merchantId)?.commercialModules,
    },
    customer: {
      findMany: async () => [],
      findUnique: async () => member,
      findFirst: async () => member ? { ...member, id: 'member' } : null,
      create: async ({ data }: { data: Binding }) => {
        writes++;
        member = data;
        return { id: 'member' };
      },
      updateMany: async ({ data, where }: { data: Binding; where: Binding & { id: string; lineUserId: string } }) => {
        assert.deepEqual(where, { ...empty, id: 'member', lineUserId: 'offline' });
        if (member?.storeId) return { count: 0 };
        writes++;
        member = data;
        return { count: 1 };
      },
    },
    lineChatSession: {
      findUnique: async () => inRegistration ? chat : null,
      updateMany: async ({ data }: { data: Partial<typeof chat> }) => {
        Object.assign(chat, data);
        return { count: 1 };
      },
    },
    refillFlavour: { findMany: async () => [] },
    refillOrder: { findMany: async () => [] },
    jarCode: { count: async () => 0 },
    merchantRefillStock: { findMany: async () => { stockReads++; return []; } },
    $transaction: async (run: (tx: unknown) => Promise<unknown>) => {
      if (suspendOnCommit) merchants[0].status = 'inactive';
      return run(db);
    },
  };
  const loader = Module as typeof Module & { _load: (...args: unknown[]) => unknown };
  const original = loader._load.bind(Module);
  const mock = t.mock.method(loader, '_load', (request: unknown, ...args: unknown[]) => {
    if (request === '@/lib/prisma') return { prisma: db };
    if (request === '@/lib/line/verify-id-token') return { verifyLineIdToken: async () => ({ sub: 'offline' }) };
    if (request === '@/lib/line/reply') return {
      replyLineText: async (_: string, text: string) => replies.push(text),
      replyLineMessage: async (_: string, messages: unknown[]) => replies.push(...messages),
    };
    return original(request, ...args);
  });
  const load = createRequire(import.meta.url);
  const signup = load('../../stores/signup-stores') as typeof import('../../stores/signup-stores');
  const { handleRegisterFlowMessage, handleRegisterPostback } = load('../register-from-chat') as typeof import('../register-from-chat');
  const { handleLinePostback } = load('../postback-actions') as typeof import('../postback-actions');
  const { completeMissingLineCustomerStore } = load('../liff-customer') as typeof import('../liff-customer');
  const { createLineCustomerRecord } = load('../../customers/create-customer') as typeof import('../../customers/create-customer');
  const { getRefillEligibility } = load('../../refill/service') as typeof import('../../refill/service');
  const { toRefillHttp } = load('../../refill/errors') as typeof import('../../refill/errors');
  mock.mock.restore();
  const tap = async (data: string) => {
    await handleRegisterPostback('reply', 'offline', new URLSearchParams(data));
    return JSON.stringify(replies.at(-1));
  };
  const bind = (signupStore: string) => completeMissingLineCustomerStore({ idToken: 'offline', signupStore });
  const register = (signupStore: string) => createLineCustomerRecord({ name: '合成會員', lineUserId: 'offline', signupStore });
  const eligible = () => getRefillEligibility({ customerId: 'member', customerName: '合成會員' });

  await t.test('舊店對應必須唯一，期間未到、已過、停用、內部及無對應店不開放', async () => {
    assert.deepEqual((await signup.listSignupStores()).map(row => row.slug), ['mer_current', 'legacy']);
    for (const { slug } of stores.slice(2)) {
      assert.equal(await signup.isSignupStoreId(slug), false);
      await assert.rejects(register(slug), signup.SignupStoreUnavailableError);
    }
    await handleLinePostback('reply', 'offline', 'jd=jar_stores');
    const list = JSON.stringify(replies.at(-1));
    assert.match(list, /合成甲店/);
    assert.doesNotMatch(list, /下架店|過期店|未開店|測試店|隱藏店|同名合作店|未對應店|純寄賣/);
    assert.equal(writes, 0);
  });

  await t.test('主檔空白或中斷時，舊按鈕不會寫入，重試後可重選', async () => {
    inRegistration = true;
    for (const state of ['empty', 'error'] as const) {
      master = state;
      member = { ...empty };
      assert.deepEqual(await signup.listSignupStores(), []);
      await assert.rejects(bind('mer_current'), /重新載入/);
      await assert.rejects(register('mer_current'), /重新載入/);
      assert.match(await tap('jd=store&c=mer_current'), /重新載入合作店家/);
      assert.equal(chat.step, 'store');
    }
    master = 'available';
    assert.match(await tap('jd=store&c='), /jd=store&c=mer_current/);
    assert.equal(writes, 0);
  });

  await t.test('手打與舊按鈕重新檢查有效性，寫入前下架要保留註冊資料並重選', async () => {
    member = null;
    await handleRegisterFlowMessage('reply', 'offline', '合成過期店');
    assert.equal(chat.step, 'store');
    assert.doesNotMatch(await tap('jd=store&c=mer_refill'), /合成隱藏店/);
    await handleRegisterFlowMessage('reply', 'offline', '合成甲店');
    assert.equal(chat.step, 'confirm');
    suspendOnCommit = true;
    const retry = await tap('jd=reg_ok');
    suspendOnCommit = false;
    assert.equal(chat.step, 'store');
    assert.deepEqual(JSON.parse(chat.payload), draft);
    assert.doesNotMatch(retry, /合成甲店/);
    assert.match(retry, /合成乙店/);
    assert.equal(writes, 0);
    merchants[0].status = 'active';
    await tap('jd=store&c=mer_current');
    assert.equal(chat.step, 'confirm');
    merchants[0].status = 'inactive';
    assert.match(await tap('jd=reg_ok'), /合成乙店/);
    assert.equal(chat.step, 'store');
    assert.equal(writes, 0);
    merchants[0].status = 'active';
    await register('mer_current');
    assert.equal(writes, 1);
    await assert.rejects(register('legacy'), /已經是會員/);
    assert.equal(writes, 1);
  });

  await t.test('僅補一次，保留舊店與舊店名綁定。停用優先於缺貨，啟用才查庫存', async () => {
    member = { ...empty };
    await assert.rejects(eligible, { code: 'STORE_NOT_BOUND' });
    await assert.rejects(bind('off'), /重新載入/);
    await assert.rejects(bind('mer_refill'), /重新載入/);
    assert.equal((await bind('mer_current')).updated, true);
    assert.equal((await bind('legacy')).updated, false);
    assert.equal((await eligible()).store.name, '合成甲店');
    assert.equal(stockReads, 1);
    merchants[0].status = 'inactive';
    await assert.rejects(eligible, error => {
      assert.deepEqual(toRefillHttp(error), {
        status: 409, body: { code: 'STORE_NOT_READY', error: '這間店暫停換罐，請聯絡匠寵協助換店。' },
      });
      return true;
    });
    assert.equal((await bind('legacy')).updated, false);
    member = { ...empty, storeName: '合成下架店' };
    assert.equal((await bind('legacy')).updated, false);
    await assert.rejects(eligible, { code: 'STORE_NOT_READY' });
    member = { storeId: 'consign', signupStore: 'consign', storeName: '合成純寄賣' };
    await assert.rejects(eligible, { code: 'STORE_NOT_READY' });
    assert.equal(stockReads, 1);
    assert.equal(writes, 2);
  });
  assert.equal(fetch.mock.callCount(), 0);
});
