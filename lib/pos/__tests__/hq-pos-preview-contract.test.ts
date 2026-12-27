import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
test('HQ POS preview uses the same inventory and restock loaders as POS', () => {
  const preview = read('../../../app/(main)/merchants/[id]/pos-preview/page.tsx');
  const pos = read('../../../app/pos/stock/page.tsx');
  const progress = read('../../../app/pos/restock/progress/page.tsx');
  assert.match(preview, /loadMerchantInventory\(merchant\.id\)/);
  assert.match(pos, /loadMerchantInventory\(session\.merchantId\)/);
  assert.match(preview, /loadMerchantRestockProgress\(merchant\.id\)/);
  assert.match(progress, /loadMerchantRestockProgress\(merchantId\)/);
  assert.match(preview, /posRestockProgressStatusLabel\(row\.status, row\.shipment\?\.status\)/);
  assert.match(progress, /posRestockProgressStatusLabel\(r\.status, r\.shipment\?\.status\)/);
  assert.match(preview, /dynamic = 'force-dynamic'/);
});
test('preview never mounts the interactive POS workspace or exposes mutation callbacks', () => {
  const preview = read('../../../app/(main)/merchants/[id]/pos-preview/page.tsx');
  const view = read('../../../components/merchants/hq-pos-preview-inventory.tsx');
  assert.match(preview, /readHqPosPreview\(/);
  assert.match(preview, /if \(!result\.allowed \|\| !result\.data\) notFound\(\)/);
  for (const source of [preview, view]) {
    assert.doesNotMatch(source, /from ['"][^'"]*\/actions['"]|RestockCartProvider|requireMerchantSession\(|<form\b|\bfetch\(|\.create\(|\.update\(|\.delete\(/);
    assert.doesNotMatch(source, /href=["']\/pos\//);
  }
  assert.match(view, /aria-pressed=\{group === id\}/);
  assert.match(view, /filterInventoryItems\(items,/);
});
