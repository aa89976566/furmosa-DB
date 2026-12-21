import assert from 'node:assert/strict';
import test from 'node:test';
import { previewReadTime } from '../preview-read-time';

test('only independent Preview emits LIFF durations and no account or connection details', t => {
  const log = t.mock.method(console, 'info', () => {});
  const env = {
    VERCEL_ENV: 'preview', APP_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'codex/rf1216',
    VERCEL_REGION: 'hnd1', DATABASE_URL: 'postgresql://not-a-member@aws-1-ap-northeast-1.pooler.supabase.com/postgres',
  };
  for (const other of [{ VERCEL_ENV: 'production' }, { APP_ENV: 'production' }, { VERCEL_GIT_COMMIT_REF: 'other' }]) {
    previewReadTime('receipt', { ...env, ...other }).finish();
  }
  assert.equal(log.mock.callCount(), 0);
  const timer = previewReadTime('receipt', env);
  timer.mark('member');
  timer.mark('order');
  timer.finish();
  previewReadTime('profile', { ...env, DATABASE_URL: 'invalid-private-text', VERCEL_REGION: 'private' }).finish();
  assert.equal(log.mock.callCount(), 2);
  assert.match(String(log.mock.calls[0].arguments[0]), /^rf1216-read receipt hnd1 ap-northeast-1 member=\d+ order=\d+ total=\d+$/);
  assert.match(String(log.mock.calls[1].arguments[0]), /^rf1216-read profile unknown unknown total=\d+$/);
});
