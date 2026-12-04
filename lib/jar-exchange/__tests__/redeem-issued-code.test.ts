import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { canCustomerRedeemJar } from '@/lib/jar-exchange/redeem-code';

describe('LINE 輸入新罐序號集點資格', () => {
  it('允許未使用序號，以及已由 POS 發給同一會員的新罐序號', () => {
    assert.equal(canCustomerRedeemJar({ status: 'unused', redeemedByCustomerId: null }, 'customer_1'), true);
    assert.equal(canCustomerRedeemJar({ status: 'issued', redeemedByCustomerId: 'customer_1' }, 'customer_1'), true);
  });

  it('拒絕別人的已發放序號與已核銷序號', () => {
    assert.equal(canCustomerRedeemJar({ status: 'issued', redeemedByCustomerId: 'customer_2' }, 'customer_1'), false);
    assert.equal(canCustomerRedeemJar({ status: 'used', redeemedByCustomerId: 'customer_1' }, 'customer_1'), false);
  });
});
