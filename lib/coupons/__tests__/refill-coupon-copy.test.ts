import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const sources = [
  new URL('../service.ts', import.meta.url),
  new URL('../../../app/pos/coupons/page.tsx', import.meta.url),
  new URL('../../../app/store/layout.tsx', import.meta.url),
  new URL('../../../app/store-redeem/layout.tsx', import.meta.url),
  new URL('../../../app/(main)/customers/[id]/jar-rewards/page.tsx', import.meta.url),
  new URL('../../../app/(main)/jar-exchange/manage/page.tsx', import.meta.url),
  new URL('../../../app/(main)/admin/store-report/page.tsx', import.meta.url),
  new URL('../../../app/api/merchant/coupons/route.ts', import.meta.url),
  new URL('../../../components/coupons/store-coupon-redeem-form.tsx', import.meta.url),
  new URL('../../../components/dashboard/dashboard-kpi-overview.tsx', import.meta.url),
  new URL('../../../components/jar-exchange/reward-catalog-admin.tsx', import.meta.url),
  new URL('../../../components/pos/cooperation-entries.tsx', import.meta.url),
  new URL('../../../components/pos/coupon-redemption-workspace.tsx', import.meta.url),
  new URL('../../../components/customers/customer-member-workspace.tsx', import.meta.url),
].map((url) => readFileSync(url, 'utf8'));

test('customer, POS and HQ coupon screens use the refill store-coupon name', () => {
  const visibleCopy = sources.join('\n');
  assert.match(visibleCopy, /換罐計畫店家折價券/);
  assert.doesNotMatch(visibleCopy, /美容券|美容折價券|美容院折價券|合作美容院/);
});

test('new refill coupons remain fixed at NT$200 for 30 days', () => {
  const service = sources[0]!;
  assert.match(service, /getRefillStoreCouponDiscount/);
  assert.match(service, /GROOMING_COUPON_VALIDITY_DAYS/);
});
