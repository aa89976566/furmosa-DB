import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const memberReturnSource = readFileSync(new URL('../../../app/liff/register/member-return.ts', import.meta.url), 'utf8');
const profileSource = readFileSync(
  new URL('../../../app/liff/profile/profile-client.tsx', import.meta.url),
  'utf8',
);
const refillPageSource = readFileSync(
  new URL('../../../app/liff/refill/page.tsx', import.meta.url),
  'utf8',
);
const profilePageSource = readFileSync(
  new URL('../../../app/liff/profile/page.tsx', import.meta.url),
  'utf8',
);
const registerSource = readFileSync(
  new URL('../../../app/liff/register/register-client.tsx', import.meta.url),
  'utf8',
);
const posAccountSource = readFileSync(
  new URL('../../../app/pos/account/page.tsx', import.meta.url),
  'utf8',
);
const useLiffSource = readFileSync(
  new URL('../../../components/liff/use-liff.ts', import.meta.url),
  'utf8',
);

test('member centre shows the member identity and bound partner store', () => {
  assert.match(profileSource, /會員編號/);
  assert.match(profileSource, /dashboard\.customerCode/);
  assert.match(profileSource, /綁定合作店家/);
});

test('an existing member without a store gets one clear completion action', () => {
  assert.match(profileSource, /!dashboard\.storeName/);
  assert.match(profileSource, /const completeStore = missingStore && [\s\S]*href=\{memberEntries\[intent\]\.registration\}/);
  assert.match(memberReturnSource, /registration: '\/liff\/register\?return=%2Fliff%2Frefill%3Fview%3Dprofile'/);
  assert.match(profileSource, /補上合作店家/);
  assert.match(profileSource, /只補上目前空白的店家/);
});

test('member centre explains that points come from the new jar serial, not an empty jar', () => {
  assert.match(profileSource, /新罐罐底的 8 位序號/);
  assert.doesNotMatch(profileSource, /空罐序號/);
});

test('an unregistered visitor gets one clear registration action that returns to the member centre', () => {
  assert.match(profileSource, /if \(!dashboard\.registered\)[\s\S]*href=\{memberEntries\[intent\]\.registration\}/);
  assert.match(memberReturnSource, /registration: '\/liff\/register\?return=%2Fliff%2Frefill%3Fview%3Dprofile'/);
  assert.match(profileSource, /完成會員註冊/);
});

test('member centre reuses the active refill LIFF instead of the retired profile LIFF', () => {
  assert.match(refillPageSource, /view === 'profile'/);
  assert.match(refillPageSource, /LiffProfileClient/);
  assert.match(profilePageSource, /redirect\(`\/liff\/refill\?\$\{query\}`\)/);
  assert.match(registerSource, /href="\/liff\/refill\?view=profile"/);
  assert.match(posAccountSource, /getLiffUrlIfConfigured\('refill'\)/);
  assert.match(posAccountSource, /view: 'profile', mode: 'merchant-bind'/);
});

test('shared LIFF preserves the requested member sub-view before external login redirects', () => {
  const launch = readFileSync(new URL('../receipt-launch.ts', import.meta.url), 'utf8');
  assert.ok(launch.includes('sessionStorage.setItem(reconnectKey, expectedPath)'));
  const persistIndex = useLiffSource.indexOf('rememberPath(expectedPath, liffId,');
  const initIndex = useLiffSource.indexOf('await liff.init');
  assert.ok(persistIndex >= 0, 'expected reconnect path to be persisted');
  assert.ok(initIndex >= 0, 'expected LIFF initialization');
  assert.ok(persistIndex < initIndex, 'reconnect path must be saved before LIFF init can redirect');
  assert.match(useLiffSource, /window\.location\.pathname \+ window\.location\.search/);
});
