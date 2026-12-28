import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHmac, randomUUID } from 'node:crypto';
import Module, { createRequire } from 'node:module';
import { prisma } from '@/lib/prisma';
import { recordLineReply, timeLineEvent, timeLineRead } from '../webhook-timing';

test('同事件只處理一次，新按一次有回覆，區分收件、讀取、回覆和錯誤', async t => {
  const load = createRequire(import.meta.url);
  function substitute(name: string, value: unknown) {
    const path = load.resolve(name);
    const previous = load.cache[path];
    const fake = new Module(path);
    fake.exports = value;
    fake.loaded = true;
    load.cache[path] = fake;
    t.after(() => { if (previous) load.cache[path] = previous; else delete load.cache[path]; });
  }
  const logs: unknown[][] = [];
  for (const level of ['info', 'warn', 'error'] as const) {
    t.mock.method(console, level, (...data: unknown[]) => { logs.push(data); });
  }
  const pending: Promise<unknown>[] = [];
  const sent: string[] = [];
  const seen = new Set<string>();
  let write = 0, loading = 0, offline = false, unreadable = false, broken = false, allowed = true;
  let afterReplyError = false, importError = false, claimStarted = false, moduleLoaded = false;
  let release!: () => void, notifyLoaded!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const loaded = new Promise<void>(resolve => { notifyLoaded = resolve; });
  substitute('@/lib/prisma', { prisma: { statusAuditLog: { createMany: async ({ data, skipDuplicates }: {
    data: { id: string }[]; skipDuplicates: boolean;
  }) => {
    claimStarted = true;
    await gate;
    if (offline) throw Error('private-error');
    assert.equal(skipDuplicates, true);
    assert.match(data[0].id, /^line_event_[0-9a-f]{64}$/);
    if (seen.has(data[0].id)) return { count: 0 };
    seen.add(data[0].id);
    return { count: 1 };
  } } } });
  const { resetLineWebhookDedupeForTest } = load('../webhook-dedupe') as typeof import('../webhook-dedupe');
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    sent.push(String(init.body));
    return new Response('private-reply', { status: broken ? 400 : 200 });
  });
  substitute('@/lib/line/config', {
    isLineWebhookConfigured: () => true,
    getLineChannelSecret: () => 'synthetic-only', getLineChannelAccessToken: () => 'private-token',
  });
  substitute('@/lib/external-effects', { allowsExternalEffects: () => allowed });
  substitute('@/lib/line/defer', { runAfterReply: (p: Promise<unknown>) => pending.push(p) });
  substitute('@/lib/line/loading', { showLineLoadingAnimation: async () => { loading++; } });
  const { replyLineText } = load('../reply') as typeof import('../reply');
  const handle = async () => {
    await timeLineRead(async () => { if (unreadable) throw Error('private-read'); });
    write++;
    await replyLineText('private-token', 'private-receipt');
    if (afterReplyError) throw Error('private-after-reply');
  };
  substitute('@/lib/line/handle-event', { get handleLineWebhookEvent() {
    moduleLoaded = true;
    notifyLoaded();
    if (importError) throw Error('private-module');
    return handle;
  } });
  const { POST } = load('../../../app/api/line/webhook/route') as typeof import('../../../app/api/line/webhook/route');
  const submit = async (id?: string, signed = true) => {
    const body = JSON.stringify({ events: [{
      webhookEventId: id, type: 'postback', source: { type: 'user', userId: 'private-user' },
      replyToken: 'private-token', postback: { data: 'private-code' },
    }] });
    const signature = createHmac('sha256', 'synthetic-only').update(body).digest('base64');
    return (await POST(new Request('https://example.invalid/', {
      method: 'POST', body, headers: { 'x-line-signature': signed ? signature : 'invalid' },
    }))).status;
  };
  async function finish() { while (pending.length) await Promise.all(pending.splice(0)); }
  resetLineWebhookDedupeForTest();
  t.after(resetLineWebhookDedupeForTest);
  assert.equal(await submit('private-1', false), 401);
  assert.equal(pending.length, 0);
  assert.equal(moduleLoaded, false);
  assert.deepEqual(await Promise.all([submit('private-1'), submit('private-1')]), [200, 200]);
  // Loading overlaps the blocked durable insert. Neither handler, loading UI
  // nor reply is allowed to start until this process wins the receipt.
  await loaded;
  assert.equal(claimStarted, true);
  assert.deepEqual([write, loading, sent.length], [0, 0, 0]);
  release();
  await finish();
  assert.deepEqual([write, loading, sent.length], [1, 1, 1]);
  resetLineWebhookDedupeForTest();
  await submit('private-1');
  await submit('private-2');
  await finish();
  assert.deepEqual([write, loading, sent.length], [2, 2, 2]);
  await submit();
  await finish();
  assert.match(sent.at(-1)!, /操作資料不完整/);
  offline = true;
  await submit('private-3');
  await finish();
  assert.match(sent.at(-1)!, /請稍後再試/);
  assert.equal(write, 2);
  offline = false;
  broken = true;
  await submit('private-3');
  await finish();
  resetLineWebhookDedupeForTest();
  broken = false;
  await submit('private-3');
  await finish();
  assert.equal(write, 3);
  unreadable = true;
  await submit('private-4');
  await finish();
  assert.match(sent.at(-1)!, /勿重複付款/);
  assert.equal(write, 3);
  unreadable = false;
  allowed = false;
  await submit('private-5');
  await finish();
  assert.doesNotMatch(JSON.stringify(logs), /private-|synthetic-only/);
  const records = logs.filter(([tag]) => tag === '[line/webhook] timing').map(row => row[1] as Record<string, any>);
  const ok = records[0];
  assert.ok(ok.firstReadMs >= 0 && ok.lastReadMs >= ok.firstReadMs &&
    ok.replyStartedMs >= ok.lastReadMs && ok.acceptedMs >= ok.replyStartedMs && ok.totalMs >= ok.acceptedMs);
  assert.equal(ok.reply, 'accepted');
  assert.equal(records.filter(row => row.outcome === 'duplicate').length, 2);
  assert.equal(records.filter(row => row.outcome === 'claim_failed').length, 2);
  assert.ok(records.some(row => row.outcome === 'handler_failed' && row.readFailed));
  assert.ok(records.some(row => row.reply === 'failed' && row.acceptedMs === undefined));
  assert.ok(records.some(row => row.reply === 'disabled' && row.acceptedMs === undefined));
  allowed = true;
  const before = sent.length;
  afterReplyError = true;
  await submit('private-6');
  await finish();
  assert.equal(sent.length, before + 1, 'accepted reply must not trigger a fallback');
  afterReplyError = false;
  const previousWrites = write;
  importError = true;
  await submit('private-7');
  await finish();
  importError = false;
  resetLineWebhookDedupeForTest();
  await submit('private-7');
  await finish();
  assert.equal(write, previousWrites);
  assert.equal(sent.length, before + 2, 'module failure and redelivery produce a single fallback');
  assert.doesNotMatch(JSON.stringify(logs), /private-|synthetic-only/);
});

test('獨立 Preview 只記相對時間，去重與預載並行，未接受的回覆不算送達', async t => {
  const logs: Record<string, number>[] = [];
  t.mock.method(console, 'info', (_tag: string, row: Record<string, number>) => { logs.push(row); });
  const preview = { APP_ENV: 'preview', VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'codex/rf1216' };
  const start = performance.now() - 10;
  const arrival = Math.round(performance.timeOrigin + start);
  const emit = async (env: Record<string, string>, timestamp: unknown, accept = true) => {
    await timeLineEvent(start, 'postback', async mark => {
      mark('claimStart');
      mark('loaded');
      mark('claimed');
      mark('handling');
      recordLineReply('start');
      if (accept) recordLineReply('accepted');
      return 'handled';
    }, timestamp, env);
    return logs.at(-1)!;
  };
  for (const other of [{ APP_ENV: 'production' }, { VERCEL_ENV: 'production' }, { VERCEL_GIT_COMMIT_REF: 'other' }]) {
    const row = await emit({ ...preview, ...other }, arrival - 200);
    for (const key of ['eventToPostMs', 'claimMs', 'loadMs', 'handlerStartedMs', 'eventToHandlerMs',
      'replyApiMs', 'eventToAcceptedMs']) assert.ok(!(key in row));
  }
  const row = await emit(preview, arrival - 200);
  assert.equal(row.eventToPostMs, 200);
  assert.ok(row.claimMs >= row.loadMs && row.loadMs >= 0);
  assert.equal(row.eventToHandlerMs, 200 + row.handlerStartedMs);
  assert.equal(row.eventToAcceptedMs, 200 + row.acceptedMs);
  assert.equal(row.replyApiMs, row.acceptedMs - row.replyStartedMs);
  const failed = await emit(preview, arrival - 200, false);
  assert.equal(failed.eventToAcceptedMs, undefined);
  assert.equal(failed.replyApiMs, undefined);
  for (const invalid of [undefined, 'private-timestamp', arrival + 1, arrival - 60001, arrival - 0.1]) {
    const bad = await emit(preview, invalid);
    assert.equal(bad.eventToPostMs, undefined);
    assert.equal(bad.eventToAcceptedMs, undefined);
  }
  assert.doesNotMatch(JSON.stringify(logs), /private-|\d{13}/);
});

const enabled = process.env.RF_ISOLATED_NAVIGATION_TEST === '1' &&
  process.env.CI === 'true' && process.env.NODE_ENV === 'test' && process.env.APP_ENV === 'test' &&
  process.env.EXTERNAL_EFFECTS_MODE === 'disabled';

test('隔離資料庫：兩個程序同時接收與程序重啟後重送，同一事件只寫一筆', {
  skip: enabled ? false : 'requires the opt-in disposable CI database',
}, async t => {
  const url = process.env.DATABASE_URL;
  assert.ok(url && URL.canParse(url) && url === process.env.DIRECT_URL);
  const target = new URL(url);
  assert.ok(target.protocol === 'postgresql:' && target.hostname === '127.0.0.1' &&
    target.username === 'ci' && target.pathname === '/ci' && !target.search && !target.hash);
  const ref = randomUUID();
  const customer = await prisma.customer.create({ data: { customerId: ref, name: '合成會員' } });
  const id = 'line_event_' + (await import('node:crypto')).createHash('sha256').update(ref).digest('hex');
  t.after(async () => {
    await prisma.statusAuditLog.deleteMany({ where: { id } });
    await prisma.customer.delete({ where: { id: customer.id } });
  });
  const run = () => promisify(execFile)(process.execPath, ['--import', 'tsx', '--eval', [
    "const { acceptSharedLineEvent } = require('./lib/line/webhook-dedupe.ts')",
    "const { prisma } = require('./lib/prisma.ts')",
    "async function receive() {",
    "  const [sourceRefId,customerId] = process.argv.slice(1)",
    "  if (await acceptSharedLineEvent(sourceRefId)) await prisma.memberPointsLedger.create({",
    "    data: { customerId, sourceRefId, sourceType: 'manual_adjustment', pointsChange: 1, balanceAfter: 1 }",
    "  })",
    "}",
    "receive().catch(() => {process.exitCode = 1}).finally(() => prisma.$disconnect())",
  ].join('\n'), ref, customer.id], { timeout: 15000 });
  await Promise.all([run(), run()]);
  await run();
  assert.equal(await prisma.statusAuditLog.count({ where: { id } }), 1);
  const rows = await prisma.memberPointsLedger.findMany({ where: { customerId: customer.id } });
  assert.deepEqual(rows.map(row => row.pointsChange), [1]);
});
