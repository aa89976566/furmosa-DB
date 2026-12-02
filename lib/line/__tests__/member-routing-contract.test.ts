import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const handleEventSource = readFileSync(new URL('../handle-event.ts', import.meta.url), 'utf8');
const postbackSource = readFileSync(new URL('../postback-actions.ts', import.meta.url), 'utf8');
const registerSource = readFileSync(new URL('../register-from-chat.ts', import.meta.url), 'utf8');

test('LINE refill entry resolves membership before building the hub', () => {
  const messageHub = handleEventSource.match(
    /if \(parsed\.kind === 'hub_jar'\) \{([\s\S]*?)\n\s*\} else if/,
  );
  assert.ok(messageHub, 'message refill hub branch is missing');
  assert.match(messageHub[1], /findCustomerByLineUserId\(lineUserId\)/);
  assert.match(messageHub[1], /buildComicJarMessages\(Boolean\(customer\)\)/);

  const postbackHub = postbackSource.match(
    /if \(action === 'hub_jar'\) \{([\s\S]*?)\n\s*\}\n\s*if \(action === 'hub_chaos'\)/,
  );
  assert.ok(postbackHub, 'postback refill hub branch is missing');
  assert.match(postbackHub[1], /findCustomerByLineUserId\(lineUserId\)/);
  assert.match(postbackHub[1], /registered: Boolean\(customer\)/);
});

test('repeat registration routes an existing member forward instead of restarting the form', () => {
  const existingBranch = registerSource.match(
    /if \(existing\) \{([\s\S]*?)\n\s*\}\n\n\s*\/\/ 開戶接手/,
  );
  assert.ok(existingBranch, 'existing member branch is missing');
  assert.match(existingBranch[1], /buildJarStartMessages\(\{/);
  assert.match(existingBranch[1], /registered: true/);
  assert.doesNotMatch(existingBranch[1], /upsertLineChatSession\([^)]*'register'/);
});

test('following the account also checks an existing member before replying', () => {
  const followBranch = handleEventSource.match(
    /if \(event\.type === 'follow'[\s\S]*?\n\s*return;\n\s*\}/,
  );
  assert.ok(followBranch, 'follow branch is missing');
  assert.match(followBranch[0], /findCustomerByLineUserId\(lineUserId\)/);
  assert.match(followBranch[0], /registered: Boolean\(customer\)/);
});
