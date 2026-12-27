import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { parseReviewReadKeys, rememberReviewKey, reviewReadStorageKey } from '@/lib/reviews/read-state';

test('new review is unread, selected item is remembered without clearing other unread items', () => {
  const fresh = parseReviewReadKeys(null);
  assert.deepEqual(fresh, []);
  const seen = rememberReviewKey(fresh, 'restock-ci-one');
  assert.deepEqual(parseReviewReadKeys(JSON.stringify(seen)), ['restock-ci-one']);
  assert.equal(seen.includes('restock-ci-two'), false);
  assert.deepEqual(rememberReviewKey(seen, 'restock-ci-one'), seen);
});
test('read receipt storage is isolated to the current HQ account and tolerates corrupt data', () => {
  assert.notEqual(reviewReadStorageKey('admin'), reviewReadStorageKey('staff'));
  assert.deepEqual(parseReviewReadKeys('{invalid'), []);
  assert.deepEqual(parseReviewReadKeys('["restock-one",42,"restock-one"]'), ['restock-one']);
  assert.equal(rememberReviewKey(Array.from({ length: 1000 }, (_, i) => String(i)), 'new').length, 1000);
});
test('review counters use server counts and reading a row changes only local storage', () => {
  const workbench = readFileSync(new URL('../../../components/reviews/review-workbench.tsx', import.meta.url), 'utf8');
  assert.match(workbench, /Object\.values\(counts\)\.reduce/);
  assert.match(workbench, /localStorage\.setItem\(storageKey, JSON\.stringify\(next\)\)/);
  assert.match(workbench, /aria-label="未讀"/);
  const countRoute = readFileSync(new URL('../../../app/api/reviews/count/route.ts', import.meta.url), 'utf8');
  assert.match(countRoute, /getCurrentUser\(\)/);
  assert.match(countRoute, /reviewInboxTotal\(await countReviewInbox\(\)\)/);
  assert.doesNotMatch(countRoute, /export async function (POST|PUT|PATCH|DELETE)/);
});
test('monitor allows only the specific read-only HQ count request and never POS or a write', async () => {
  const { requestDecision } = await import('../../../scripts/authenticated-monitor-policy.mjs');
  const origin = 'https://example.invalid';
  const base = { origin, role: 'hq', url: origin + '/api/reviews/count', method: 'GET', resourceType: 'fetch', actionIds: new Set<string>() };
  assert.equal(requestDecision(base), 'read');
  assert.equal(requestDecision({ ...base, role: 'pos' }), 'deny');
  assert.equal(requestDecision({ ...base, method: 'POST' }), 'deny');
  assert.equal(requestDecision({ ...base, url: base.url + '?unexpected=1' }), 'deny');
});
