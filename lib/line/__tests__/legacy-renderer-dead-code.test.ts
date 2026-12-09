import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { adaptLegacyLineEntry } from '../legacy-intent-adapter';

const productionRoutes = [
  new URL('../handle-event.ts', import.meta.url),
  new URL('../postback-actions.ts', import.meta.url),
].map((file) => readFileSync(file, 'utf8')).join('\n');

const retiredRendererSources = [
  new URL('../comic-menu.ts', import.meta.url),
  new URL('../flex-hubs.ts', import.meta.url),
  new URL('../line-copy.ts', import.meta.url),
].map((file) => readFileSync(file, 'utf8')).join('\n');

test('active webhook routes do not call retired world, campaign, or home presenters', () => {
  assert.doesNotMatch(
    productionRoutes,
    /buildComic(?:Home|Jar|Roam)Messages|buildHomeHubMessages|buildEventsCenterMessages|buildFrogProjectMessages|replyChaosItem/,
  );
});

test('legacy aliases are retained only as sanitized canonical redirects', () => {
  const adapter = readFileSync(new URL('../legacy-intent-adapter.ts', import.meta.url), 'utf8');
  assert.match(adapter, /chaos_/);
  assert.doesNotMatch(adapter, /merchantId|storeId|variant|sku/i);
  assert.deepEqual(
    adaptLegacyLineEntry({
      type: 'postback',
      value: 'jd=chaos_events&storeId=forged&variant=forged',
    }),
    { intent: 'main_menu', source: 'legacy_postback' },
  );
  for (const value of ['一起野放', '野放一下', '回家', '還有很多故事']) {
    assert.deepEqual(
      adaptLegacyLineEntry({ type: 'text', value }),
      { intent: 'main_menu', source: 'legacy_text' },
    );
  }
});

test('retired roam, home, and grooming navigation cannot be rendered', () => {
  assert.doesNotMatch(
    retiredRendererSources,
    /export function buildComic(?:Home|Roam)Messages|export function buildHomeHubMessages/,
  );
  assert.doesNotMatch(
    readFileSync(new URL('../line-copy.ts', import.meta.url), 'utf8'),
    /hubChaos:|hubWild:|activity:|contact:/,
  );
});
