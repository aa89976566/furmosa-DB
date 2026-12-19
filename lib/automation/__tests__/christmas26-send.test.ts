import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runChristmasSend } from '../christmas26-send.ts';

const start = Date.parse('2026-12-20T04:30:00Z');
const cover = readFileSync(new URL('../../../public/line/events/xmas26-door.jpg', import.meta.url));
const origin = 'https://furmosa-hq-production.up.railway.app';
const key = '515a5707-8ad7-42ff-8558-a78edaaa8ca2';

function harness() {
  const env = {
    RAILWAY_SERVICE_ID: 'f0c49ea1-9ae3-4733-9921-f4ff27ffa5cd',
    RAILWAY_ENVIRONMENT_ID: '784b0447-11a7-4aa7-8cce-c1eb13b22624',
    RAILWAY_REPLICA_ID: 'test', LINE_CHANNEL_ACCESS_TOKEN: 'stub',
  };
  const options = {
    time: start - 60_000, used: 0, quota: 200, name: '匠寵', active: true, valid: true,
    correctCover: true, apiStatus: 202, timeout: false, late: false, phase: 'succeeded',
  };
  type Row = { id: string, metadataJson: string, newStatus: string };
  const rows = new Map<string, Row>();
  const db = { statusAuditLog: {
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
    switch (String(url).replace('https://api.line.me/v2/bot/', '')) {
      case 'info': return Response.json({ displayName: options.name, basicId: '@902rkfzv', premiumId: '@furmosa' });
      case 'channel/webhook/endpoint': return Response.json({ active: options.active, endpoint: origin + '/hook' });
      case 'message/quota': return Response.json({ type: 'limited', value: options.quota });
      case 'message/quota/consumption': return Response.json({ totalUsage: options.used });
      case 'message/validate/narrowcast':
        assert.equal(headers.has('X-Line-Retry-Key'), false);
        return Response.json({}, { status: options.valid ? 200 : 400 });
      case 'message/narrowcast':
        sends.push(String(init?.body));
        assert.equal(init?.method, 'POST');
        assert.equal(headers.get('X-Line-Retry-Key'), key);
        if (options.timeout) throw new Error('unknown result');
        return new Response(null, { status: options.apiStatus, headers: {
          [options.apiStatus === 409 ? 'x-line-accepted-request-id' : 'x-line-request-id']: 'request-1',
        } });
      case 'message/progress/narrowcast?requestId=request-1':
        assert.equal(init?.method, 'GET');
        return Response.json({ phase: options.phase, targetCount: 200, successCount: 198, failureCount: 2 });
      default: throw new Error('unexpected URL');
    }
  };
  return { env, options, rows, calls, sends, run: () => runChristmasSend(db, env, () => options.time, request) };
}

test('only a live production worker can preflight, and the schedule expires', async () => {
  for (const overrides of [{ RAILWAY_SERVICE_ID: 'web' }, { RAILWAY_ENVIRONMENT_ID: 'preview' }, { RAILWAY_REPLICA_ID: '' }]) {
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
  assert.equal((await h.run())?.status, 'ready');
  const n = h.calls.length;
  h.options.time = start - 1;
  await h.run();
  assert.equal(h.calls.length, n);
  assert.equal(h.sends.length, 0);
  h.options.time = start;
  await Promise.all([h.run(), h.run()]);
  assert.equal(h.sends.length, 1);
  const body = JSON.parse(h.sends[0]);
  assert.deepEqual(Object.keys(body).sort(), ['limit', 'messages']);
  assert.deepEqual(body.limit, { max: 200, upToRemainingQuota: true });
  assert.equal(body.messages.length, 1);
  assert.equal(body.messages[0].type, 'flex');
  assert.match(body.messages[0].altText, /你回到家/);
  h.options.time += 330_000;
  assert.deepEqual(JSON.parse(JSON.stringify(await h.run())), {
    status: 'progress', phase: 'succeeded', targetCount: 200, successCount: 198, failureCount: 2,
  });
  const count = h.calls.length;
  await h.run();
  assert.equal(h.calls.length, count);
  assert.equal(h.sends.length, 1);
});

test('checks free quota again and uses the same key for an already accepted request', async () => {
  const h = harness();
  await h.run();
  Object.assign(h.options, { time: start + 55_000, used: 23, apiStatus: 409 });
  assert.equal((await h.run())?.status, 'accepted');
  assert.deepEqual(JSON.parse(h.sends[0]).limit, { max: 177, upToRemainingQuota: true });
  assert.equal((await h.run())?.status, 'progress');
  assert.equal(h.sends.length, 1);
});

test('fail closed for late tick, changed account, plan, quota, cover, card or webhook', async () => {
  for (const change of [
    { time: start + 300_000 }, { late: true }, { name: 'other' }, { quota: 6000 },
    { used: -1 }, { used: 200 }, { used: 2.5 }, { active: false }, { correctCover: false }, { valid: false },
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
