import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  createRefillLineSession,
  matchesRefillOwner,
  readRefillLineSession,
  REFILL_LINE_SESSION_TTL_SECONDS,
  refillLineSessionCookieOptions,
} from '@/lib/refill/line-session';

const NOW = new Date('2026-11-18T00:00:00.000Z');
const issued = NOW.getTime() / 1000;
const owner = {
  customerId: 'mock-hq-original', lineUserId: 'U123', channelId: 'mock-channel',
  verifiedUntil: issued + 3600,
};
const raw = 'mock-line-token-a';

async function issue() {
  const session = await createRefillLineSession(raw, owner, NOW);
  assert.ok(session);
  return session;
}

test('reuses a short-lived session only for the same LINE ID token and channel', async () => {
  const { token } = await issue();
  const cached = await readRefillLineSession(token, raw, owner.channelId, NOW);
  assert.equal(cached?.lineUserId, 'U123');
  assert.equal(await readRefillLineSession(token, 'mock-token-b', owner.channelId, NOW), null);
  assert.equal(await readRefillLineSession(token, raw, 'other-channel', NOW), null);
});

test('expires the LINE refill session at ten minutes', async () => {
  const { token, maxAge } = await issue();
  assert.equal(maxAge, REFILL_LINE_SESSION_TTL_SECONDS);
  const end = NOW.getTime() + REFILL_LINE_SESSION_TTL_SECONDS * 1000;
  assert.ok(await readRefillLineSession(token, raw, owner.channelId, new Date(end - 1)));
  assert.equal(await readRefillLineSession(token, raw, owner.channelId, new Date(end)), null);
});

test('stores fingerprints instead of token or HQ identifier in the signed session', async () => {
  const { token } = await issue();
  const payload = Buffer.from(token.split('.')[1], 'base64url').toString('utf8');
  assert.ok(!payload.includes(raw));
  assert.ok(!payload.includes(owner.customerId));
  assert.match(payload, /tokenFingerprint/);
  assert.match(payload, /ownerFingerprint/);
});

test('uses a browser-inaccessible, refill-scoped cookie', () => {
  const options = refillLineSessionCookieOptions();
  assert.equal(options.httpOnly, true);
  assert.equal(options.sameSite, 'lax');
  assert.equal(options.path, '/api/refill');
  assert.equal(options.maxAge, 600);
});

test('rejects malformed or tampered sessions without throwing', async () => {
  assert.equal(await readRefillLineSession('not-a-jwt', raw, owner.channelId, NOW), null);
  const { token } = await issue();
  const [header, body, sig] = token.split('.');
  const altered = (sig.startsWith('a') ? 'b' : 'a') + sig.slice(1);
  assert.equal(await readRefillLineSession([header, body, altered].join('.'), raw, owner.channelId, NOW), null);
});

test('registration primes the refill session with verified member and expiry for immediate redirect', () => {
  const source = fs.readFileSync(
    path.join(process.cwd(), 'app/api/line/liff/register/route.ts'), 'utf8',
  );
  assert.match(source, /createRefillLineSession\(idToken, result\)/);
  assert.match(source, /response\.cookies\.set\(/);
  assert.match(source, /refillLineSessionCookieOptions\(session\.maxAge\)/);
});

test('refuses a different or missing HQ owner and accepts legitimate retries', async () => {
  const { token } = await issue();
  const cached = await readRefillLineSession(token, raw, owner.channelId, NOW);
  assert.ok(cached);
  for (let i = 0; i < 2; i++) {
    assert.equal(matchesRefillOwner(cached, raw, owner.customerId, NOW), true);
    assert.equal(matchesRefillOwner(cached, raw, 'mock-hq-reassigned', NOW), false);
    assert.equal(matchesRefillOwner(cached, raw, '', NOW), false);
  }
});

test('session and cookie never extend the verified token expiry, even during lookup', async () => {
  const session = await createRefillLineSession(raw, { ...owner, verifiedUntil: issued + 3 }, NOW);
  assert.ok(session);
  assert.equal(refillLineSessionCookieOptions(session.maxAge).maxAge, 3);
  const cached = await readRefillLineSession(session.token, raw, owner.channelId, NOW);
  assert.ok(cached);
  const end = new Date(NOW.getTime() + 3000);
  assert.equal(matchesRefillOwner(cached, raw, owner.customerId, end), false);
  assert.equal(await readRefillLineSession(session.token, raw, owner.channelId, end), null);
});

test('never issues a cache with missing identity or invalid verification deadline', async () => {
  for (const patch of [{ customerId: '' }, { lineUserId: ' U123' }, { channelId: '' },
    { verifiedUntil: null }, { verifiedUntil: issued }, { verifiedUntil: NaN }]) {
    assert.equal(await createRefillLineSession(raw, { ...owner, ...patch }, NOW), null);
  }
});
