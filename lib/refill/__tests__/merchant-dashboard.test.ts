import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildTaipeiRefillSummaryRange,
  maskJarCode,
} from '@/lib/refill/merchant-dashboard';
import { isGroomingCouponReward } from '@/lib/jar-exchange/redeem-reward';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

describe('merchant refill dashboard', () => {
  it('POS 只顯示序號末四碼', () => {
    assert.equal(maskJarCode('12345678'), '•••• 5678');
  });

  it('跨月時以台北日曆月計算，並保留近 30 日真實交易區間', () => {
    const now = new Date('2026-11-01T08:25:00.000Z');
    const range = buildTaipeiRefillSummaryRange(now);

    assert.equal(range.todayStartedAt.toISOString(), '2026-10-31T16:00:00.000Z');
    assert.equal(range.monthStartedAt.toISOString(), '2026-10-31T16:00:00.000Z');
    assert.equal(range.last30DaysStartedAt.toISOString(), '2026-10-02T08:25:00.000Z');
    assert.equal(range.todayLabel, '11/01');
    assert.equal(range.monthLabel, '11月');
  });

  it('10 點美容券使用正式店家綁定券流程', () => {
    assert.equal(
      isGroomingCouponReward({ rewardType: 'grooming_coupon', pointsRequired: 10 }),
      true,
    );
    assert.equal(
      isGroomingCouponReward({ rewardType: 'grooming_coupon', pointsRequired: 5 }),
      false,
    );
  });

  it('POS 交易紀錄只採實際發出或回收店家，不用開戶店家猜測', () => {
    const source = readFileSync(resolve(process.cwd(), 'lib/refill/merchant-dashboard.ts'), 'utf8');
    const transactionQuery = source.slice(source.indexOf('const where: Prisma.JarCodeWhereInput'), source.indexOf('const now = new Date()'));
    assert.match(transactionQuery, /returnedMerchantId/);
    assert.match(transactionQuery, /issuedMerchantId/);
    assert.doesNotMatch(transactionQuery, /signupStore|storeName|customerFallback/);
  });

  it('POS 交付必須把新罐序號綁定訂單，但不在交付時加點', () => {
    const workspace = readFileSync(resolve(process.cwd(), 'components/pos/refill-workspace.tsx'), 'utf8');
    const route = readFileSync(resolve(process.cwd(), 'app/api/merchant/refill-orders/[id]/complete/route.ts'), 'utf8');
    const service = readFileSync(resolve(process.cwd(), 'lib/refill/merchant.ts'), 'utf8');
    assert.match(workspace, /newSerial/);
    assert.match(route, /newSerialRaw/);
    assert.match(service, /newContainerSerial: newSerial/);
    assert.match(service, /issuedMerchantId: input\.merchantId/);
    assert.match(service, /redeemedByCustomerId: order\.customerId/);
    const delivery = service.slice(service.indexOf('export async function completeRefillDelivery'), service.indexOf('const LOOKUP_STATUSES'));
    assert.doesNotMatch(delivery, /appendPointsLedger/);
  });
});
