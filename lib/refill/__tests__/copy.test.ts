import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { REFILL_COPY, mapRefillErrorToCopy } from '../copy';

describe('換罐顧客文案', () => {
  it('不再把換罐綁定美容預約', () => {
    const raw = JSON.stringify(REFILL_COPY);
    assert.doesNotMatch(raw, /美容預約/);
    assert.equal(mapRefillErrorToCopy('NO_BOOKING'), '目前找不到可使用的換罐預購');
    assert.equal(mapRefillErrorToCopy('BOOKING_NOT_CONFIRMED'), '這筆換罐預購尚未確認，確認後就能付款');
  });
});
