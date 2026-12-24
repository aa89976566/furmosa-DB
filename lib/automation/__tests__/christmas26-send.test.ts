import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runChristmasSend } from '../christmas26-send.ts';

const start = Date.parse('2026-12-20T04:30:00Z');
const cover = readFileSync(new URL('../../../public/line/events/xmas26-door.jpg', import.meta.url));
const origin = 'https://furmosa-hq-production.up.railway.app';
const key = '515a5707-8ad7-42ff-8558-a78edaaa8ca2';

const uid = (n: number) => 'U' + n.toString(16).padStart(32, '0');

function harness() {
  const env = {
    RAILWAY_SERVICE_ID: 'f0c49ea1-9ae3-4733-9921-f4ff27ffa5cd',
    RAILWAY_ENVIRONMENT_ID: '784b0447-11a7-4aa7-8cce-c1eb13b22624',
    APP_ENV: 'production', EXTERNAL_EFFECTS_MODE: 'enabled', RAILWAY_REPLICA_ID: 'test', LINE_CHANNEL_ACCESS_TOKEN: 'stub',
  };
  const options = {
    time: start - 60_000, used: 0, quota: 200, name: '匠寵', active: true, valid: true,
    correctCover: true, apiStatus: 200, timeout: false, late: false, candidates: 240, moveQuota: false, failCheck: false,
  };
  type Row = { id: string, metadataJson: string, newStatus: string };
  const rows = new Map<string, Row>();
  const db = { async $queryRaw(parts: TemplateStringsArray) {
    assert.match(parts[0], /triggerReplyAt"->>'welcome'/);
    assert.match(parts[0], /ORDER BY days DESC, recent DESC NULLS LAST, followed DESC, uid ASC/);
    return [{ uid: 'bad', days: 0 }, { uid: uid(1), days: 8 },
      ...Array.from({ length: options.candidates }, (_, i) => ({ uid: uid(i + 1), days: i < 10 ? 2 : 0 }))];
  }, statusAuditLog: {
    async findUnique({ where }: { where: { id: string } }) { return rows.get(where.id) ?? null; },
    async createMany({ data, skipDuplicates }: { data: Row[], skipDuplicates: boolean }) {
      assert.equal(skipDuplicates, true);
      if (rows.has(data[0].id)) return { count: 0 };
      rows.set(data[0].id, data[0]);
      if (options.late && data[0].newStatus === 'claimed') options.time = start + 300_000;
      return { count: 1 };
    },
  } } as unknown as Parameters<typeof runChristmasSend>[0];
  const calls: string[] = [];
  const sends: string[] = [];
  const request: typeof fetch = async (url, init) => {
    calls.push(String(url));
    assert.equal(init?.redirect, 'error');
    const headers = new Headers(init?.headers);
    if (String(url) === origin + '/line/events/xmas26-door.jpg') {
      assert.equal(headers.has('Authorization'), false);
      return new Response(options.correctCover ? new Uint8Array(cover) : 'wrong image');
    }
    assert.equal(headers.get('Authorization'), 'Bearer stub');
    const path = String(url).replace('https://api.line.me/v2/bot/', '');
    if (path.startsWith('profile/')) {
      assert.equal(init?.method, 'GET');
      const userId = path.slice('profile/'.length);
      assert.match(userId, /^U[0-9a-f]{32}$/);
      if (options.failCheck) return Response.json({}, { status: 429 });
      if (options.moveQuota) options.used = 1;
      if (userId === uid(2)) return Response.json({}, { status: 404 });
      if (userId === uid(3)) return Response.json({ userId: 'other', displayName: 'mismatch' });
      return Response.json({ userId, displayName: userId === uid(4) ? '匠寵測試' : 'Friend' });
    }
    switch (path) {
      case 'info': return Response.json({ displayName: options.name, basicId: '@902rkfzv', premiumId: '@furmosa' });
      case 'channel/webhook/endpoint': return Response.json({ active: options.active, endpoint: origin + '/hook' });
      case 'message/quota': return Response.json({ type: 'limited', value: options.quota });
      case 'message/quota/consumption': return Response.json({ totalUsage: options.used });
      case 'message/validate/multicast':
        assert.equal(headers.has('X-Line-Retry-Key'), false);
        return Response.json({}, { status: options.valid ? 200 : 400 });
      case 'message/multicast':
        sends.push(String(init?.body));
        assert.equal(init?.method, 'POST');
        assert.equal(headers.get('X-Line-Retry-Key'), key);
        if (options.timeout) throw new Error('unknown result');
        return new Response(null, { status: options.apiStatus, headers: {
          [options.apiStatus === 409 ? 'x-line-accepted-request-id' : 'x-line-request-id']: 'request-1',
        } });
      default: throw new Error('unexpected URL');
    }
  };
  return { env, options, rows, calls, sends, run: () => runChristmasSend(db, env, () => options.time, request) };
}

test('only a live production worker can preflight, and the schedule expires', async () => {
  for (const overrides of [{ RAILWAY_SERVICE_ID: 'web' }, { RAILWAY_ENVIRONMENT_ID: 'preview' }, { RAILWAY_REPLICA_ID: '' }, { APP_ENV: 'preview' }, { EXTERNAL_EFFECTS_MODE: 'disabled' }]) {
    const h = harness();
    Object.assign(h.env, overrides);
    await h.run();
    assert.equal(h.calls.length + h.rows.size, 0);
  }
  const h = harness();
  for (const time of [start - 43_200_001, start, start + 300_000, start + 2_700_000, NaN]) {
    h.options.time = time;
    await h.run();
  }
  assert.equal(h.calls.length + h.rows.size, 0);
});

test('preflight is non-delivering, concurrent ticks share one claim, later ticks only read results', async () => {
  const h = harness();
  const ready = await h.run();
  assert.equal(ready?.status, 'direct_ready');
  assert.equal(JSON.stringify(ready).includes(uid(1)), false);
  const n = h.calls.length;
  h.options.time = start - 1;
  await h.run();
  assert.equal(h.calls.length, n);
  assert.equal(h.sends.length, 0);
  h.options.time = start;
  await Promise.all([h.run(), h.run()]);
  assert.equal(h.sends.length, 1);
  const body = JSON.parse(h.sends[0]);
  assert.deepEqual(Object.keys(body).sort(), ['messages', 'to']);
  assert.deepEqual(body.to, [uid(1), ...Array.from({ length: 199 }, (_, i) => uid(i + 5))]);
  assert.equal(new Set(body.to).size, 200);
  assert.equal(JSON.stringify([...h.rows.values()]).includes(uid(1)), false);
  assert.equal(body.messages.length, 1);
  assert.equal(body.messages[0].type, 'flex');
  assert.match(body.messages[0].altText, /你回到家/);
  h.options.time += 330_000;
  h.options.used = 200;
  assert.deepEqual(await h.run(), { status: 'account_usage', totalUsage: 200 });
  const count = h.calls.length;
  await h.run();
  assert.equal(h.calls.length, count);
  assert.equal(h.sends.length, 1);
});

test('keeps the original retry key and does not send again on a 409', async () => {
  const h = harness();
  await h.run();
  Object.assign(h.options, { time: start + 55_000, used: 0, apiStatus: 409 });
  assert.equal((await h.run())?.status, 'accepted');
  assert.equal(JSON.parse(h.sends[0]).to.length, 200);
  assert.equal(await h.run(), undefined);
  assert.equal(h.sends.length, 1);
});

test('fail closed for late tick, changed account, plan, quota, cover, card or webhook', async () => {
  for (const change of [
    { time: start + 300_000 }, { late: true }, { name: 'other' }, { quota: 6000 },
    { used: -1 }, { used: 200 }, { used: 2.5 }, { used: 23 }, { moveQuota: true }, { active: false }, { correctCover: false }, { valid: false },
  ]) {
    const h = harness();
    await h.run();
    Object.assign(h.options, { time: start + 299_999 }, change);
    await h.run();
    assert.equal(h.sends.length, 0);
  }
});

test('neither an ambiguous result nor a rejection allows a second submission', async () => {
  for (const timeout of [true, false]) {
    const h = harness();
    await h.run();
    Object.assign(h.options, { time: start + 1, timeout, apiStatus: 429 });
    if (timeout) await assert.rejects(h.run(), /unknown result/);
    else assert.equal((await h.run())?.status, 'stopped');
    assert.equal((await h.run())?.status, 'unconfirmed_do_not_resend');
    assert.equal(h.sends.length, 1);
  }
});

test('old random readiness cannot arm the replacement and no partial list is sent', async () => {
  const h = harness();
  const id = 'line-xmas26-20261220-1230-ready';
  h.rows.set(id, { id, metadataJson: '{}', newStatus: 'ready' });
  h.options.time = start;
  assert.equal((await h.run())?.status, 'not_preflighted');
  h.options.time = start - 60_000;
  h.options.candidates = 202;
  assert.equal((await h.run())?.status, 'insufficient_friends');
  h.options.candidates = 239;
  assert.equal((await h.run())?.status, 'direct_ready');
  h.options.candidates = 199;
  h.options.time = start + 40_000;
  assert.equal((await h.run())?.status, 'insufficient_friends');
  assert.equal(h.sends.length, 0);
});

test('profile service failures never fall back to random audience or bypass validation', async () => {
  const h = harness();
  await h.run();
  Object.assign(h.options, { time: start + 10_000, failCheck: true });
  await assert.rejects(h.run(), /profile check unavailable/);
  assert.equal(h.sends.length, 0);
  assert.ok(h.calls.every(x => !/narrowcast|broadcast|message\/push/.test(x)));
});
