import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const handleEventSource = readFileSync(new URL('../handle-event.ts', import.meta.url), 'utf8');
const postbackSource = readFileSync(new URL('../postback-actions.ts', import.meta.url), 'utf8');
const entrySource = readFileSync(new URL('../member-entry.ts', import.meta.url), 'utf8');
const registerSource = readFileSync(new URL('../register-from-chat.ts', import.meta.url), 'utf8');

test('LINE refill entry resolves membership before building the canonical refill intro', () => {
  const messageHub = handleEventSource.match(
    /if \(canonicalHubIntent === 'refill_plan'\) \{([\s\S]*?)\n\s*\} else \{/,
  );
  assert.ok(messageHub, 'canonical refill branch is missing');
  assert.match(handleEventSource, /resolveLineMemberContext\(lineUserId\)/);
  assert.match(messageHub[1], /buildJarIntroMessages\(\{ registered: member\.state !== 'guest' \}\)/);

  assert.match(postbackSource, /adaptLegacyLineEntry\(\{ type: 'postback', value: data \}\)/);
  assert.match(
    postbackSource,
    /buildJarExplainTopicMessages\('intro', \{ registered: member\.state !== 'guest' \}\)/,
  );
  assert.doesNotMatch(handleEventSource, /buildComicJarMessages|buildComicRoamMessages|buildComicHomeMessages/);
});

test('repeat registration routes an existing member forward instead of restarting the form', () => {
  const existingBranch = registerSource.match(
    /if \(existing\) \{([\s\S]*?)\n\s*\}\n\n\s*\/\/ 開戶接手/,
  );
  assert.ok(existingBranch, 'existing member branch is missing');
  assert.match(existingBranch[1], /member\.state === 'member_missing_store'/);
  assert.match(existingBranch[1], /mode: 'complete_store'/);
  assert.match(existingBranch[1], /getLiffUrlIfConfigured\('register'\)/);
  assert.match(existingBranch[1], /memberEntryMessages\(member, intent\)/);
  assert.match(entrySource, /buildJarStartMessages\(\{\s*registered: true/);
  assert.match(entrySource, /buildMemberHubMessages\(snapshot/);
  assert.doesNotMatch(existingBranch[1], /upsertLineChatSession\([^)]*'register'/);
});

test('following the account also checks an existing member before replying', () => {
  const followBranch = handleEventSource.match(
    /if \(event\.type === 'follow'[\s\S]*?\n\s*return;\n\s*\}/,
  );
  assert.ok(followBranch, 'follow branch is missing');
  assert.match(followBranch[0], /resolveLineMemberContext\(lineUserId\)/);
  assert.match(followBranch[0], /registered: member\.state !== 'guest'/);
});
