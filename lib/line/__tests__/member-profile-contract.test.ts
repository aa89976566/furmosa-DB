import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const profileSource = readFileSync(
  new URL('../../../app/liff/profile/profile-client.tsx', import.meta.url),
  'utf8',
);

test('member centre shows the member identity and bound partner store', () => {
  assert.match(profileSource, /會員編號/);
  assert.match(profileSource, /dashboard\.customerCode/);
  assert.match(profileSource, /綁定合作店家/);
});

test('member centre explains that points come from the new jar serial, not an empty jar', () => {
  assert.match(profileSource, /新罐罐底的 8 位序號/);
  assert.doesNotMatch(profileSource, /空罐序號/);
});

test('an unregistered visitor gets one clear registration action that returns to the member centre', () => {
  assert.match(profileSource, /href="\/liff\/register\?return=%2Fliff%2Fprofile"/);
  assert.match(profileSource, /完成會員註冊/);
});
