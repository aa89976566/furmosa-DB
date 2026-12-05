import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

import { FALLBACK_PARTNER_STORES } from '../partner-stores';
import { merchantToStoreSlug } from '../sync-merchant-stores';

const migrationUrl = new URL(
  '../../../prisma/migrations/20261205150000_add_haohao_partner_store/migration.sql',
  import.meta.url,
);

test('好好寵物美容在 HQ、POS 與 LINE 使用同一個正式店家識別', () => {
  const store = FALLBACK_PARTNER_STORES.find((item) => item.slug === 'mer_0029');
  assert.deepEqual(store, { slug: 'mer_0029', name: '好好寵物美容' });
  assert.equal(merchantToStoreSlug('MER-0029'), 'mer_0029');

  assert.equal(existsSync(migrationUrl), true, 'missing production master-data migration');
  const migration = readFileSync(migrationUrl, 'utf8');
  assert.match(migration, /'MER-0029'/);
  assert.match(migration, /'好好寵物美容'/);
  assert.match(migration, /'mer_0029'/);
  assert.match(migration, /ARRAY\['jar_exchange'\]::TEXT\[\]/);
  assert.match(migration, /"merchant_commercial_modules"/);
  assert.match(migration, /'jar_exchange'/);
  assert.match(migration, /"stores"/);
  assert.doesNotMatch(migration, /merchant_users|password_hash|encrypted_password/i);
});
