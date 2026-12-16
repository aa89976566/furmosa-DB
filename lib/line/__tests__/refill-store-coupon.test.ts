import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  buildGroomingRedeemConfirmMessages,
  buildGiftConfirmMessages,
  buildRewardReceiptMessages,
  buildStoreReceiptMessages,
  couponReviewTag,
  formatGroomingRedeemSuccessMessage,
} from '@/lib/line/coupon-menu';
import { expandLineMessages } from '../expand-messages';
import { buildRedeemPickerMessages } from '../flex-menu';
import { formatRedeemButtonLabel, formatRewardMenuText } from '../reward-menu';

describe('refill store coupon copy', () => {
  it('uses one private receipt, correct Taiwan date, friendly copy and no second spend action', () => {
    const input = {
      couponCode: 'TEST-ONLY', storeName: '測試店', discountAmount: 200,
      expiresAt: new Date('2027-01-14T16:05:00Z'), balanceAfter: 3, pointsSpent: 10,
    };
    const rows = expandLineMessages(buildStoreReceiptMessages(input));
    assert.equal(rows.length, 1);
    const row = rows[0];
    assert.ok(row.type === 'flex');
    assert.doesNotMatch(row.altText, /TEST-ONLY|測試店|剩餘/);
    const raw = JSON.stringify(row.contents);
    for (const field of ['10 點存得不容易', '罐子空了以後', '空罐也要帶', '少用一份新包裝',
      '謝謝你', 'TEST-ONLY', '2027/01/15 00:05', '已用 10 點',
      '測試店', 'NT$200', '剩餘點數：3 點', 'jd=cp_list', '結帳前']) assert.ok(raw.includes(field), field);
    assert.ok(raw.indexOf('少用一份新包裝') < raw.indexOf('NT$200'));
    assert.doesNotMatch(raw, /displayText|cp_groom_ok|jd=rd|分享給朋友/);
  });

  it('keeps 5-point gifts separate from store coupons', () => {
    const rows = expandLineMessages(buildRewardReceiptMessages('免費 50g', {
      couponCode: 'GIFT-TEST', balanceAfter: 8, pointsSpent: 5,
    }));
    assert.equal(rows.length, 1);
    const raw = JSON.stringify(rows);
    assert.match(raw, /免費 50g.*5 點.*8 點.*GIFT-TEST/);
    assert.doesNotMatch(raw, /10 點|200 元|適用店家|cp_list/);
  });

  const reward = { id: 'test-1', index: 1, rewardCode: 'T', isStoreCoupon: true,
    rewardName: 'NT$200 店家折價券', pointsRequired: 10 };
  const gift = { id: 'test-2', index: 2, rewardCode: 'G', isStoreCoupon: false,
    rewardName: '免費 50g', pointsRequired: 5 };
  const key = { tag: 'a'.repeat(20), nonce: 'b'.repeat(16) };
  it('leads with balance and wallet, then shows both outcomes before selection', () => {
    const rows = buildRedeemPickerMessages([reward, gift], 13, { availableCount: 1 });
    assert.equal(rows.length, 1);
    const raw = JSON.stringify(rows);
    assert.match(raw, /#FFDC45.*換罐點數.*13 點.*我的優惠券.*1.*jd=cp_list.*想換哪一個/);
    assert.match(raw, /10 點.*NT\$200 店家折價券.*換完剩 3 點.*jd=rd&rid=test-1/);
    assert.match(raw, /5 點.*50g 贈品.*換完剩 8 點.*差 2 點.*jd=rd&rid=test-2/);
    assert.doesNotMatch(raw, /displayText|cp_gift_ok|cp_groom_ok|用 5 點兌換/);
    assert.doesNotMatch(JSON.stringify(buildRedeemPickerMessages([reward, gift], 15)), /差 \d+ 點/);
    assert.doesNotMatch(JSON.stringify(buildRedeemPickerMessages([gift], 13)), /差 \d+ 點|200 店家/);
    const low = JSON.stringify(buildRedeemPickerMessages([reward, gift], 3));
    assert.match(low, /再集 7 點.*再集 2 點/);
    assert.doesNotMatch(low, /jd=rd|cp_gift_ok|cp_groom_ok/);
    assert.match(JSON.stringify(buildRedeemPickerMessages([], 0)), /jd=cp_list/);
  });
  it('requires explicit gift confirmation, includes consequences and a paired cancellation', () => {
    const rows = buildGiftConfirmMessages(gift, 13, 10, key);
    assert.equal(rows.length, 1);
    const raw = JSON.stringify(rows);
    assert.match(raw, /50g 贈品.*13 點.*5 點.*8 點.*再集 2 點/);
    assert.match(raw, /確認用 5 點兌換.*jd=cp_gift_ok&review=aaaaaaaaaaaaaaaaaaaa&rid=test-2/);
    assert.match(raw, /先不換.*jd=cp_wait&review=aaaaaaaaaaaaaaaaaaaa/);
    assert.doesNotMatch(raw, /displayText|cp_groom_ok/);
  });
  it('shows cost and face value together before a tap, including at the exact threshold', () => {
    const title = '10 點換 NT$200 店家折價券';
    for (const balance of [0, 3, 9, 10, 13]) {
      const [row] = buildRedeemPickerMessages([reward], balance);
      assert.ok(row.type === 'flex');
      const raw = JSON.stringify(row.contents);
      assert.match(raw, /"text":"10 點".*"text":"NT\$200 店家折價券"/);
      assert.match(raw, /限綁定店家使用/);
      assert.equal(raw.includes('jd=rd&rid=test-1'), balance >= 10);
      if (balance < 10) assert.ok(raw.includes(`再集 ${10 - balance} 點`));
      else {
        assert.ok(raw.indexOf('NT$200 店家折價券') < raw.indexOf('jd=rd&rid=test-1'));
        assert.ok(raw.includes(`換完剩 ${balance - 10} 點`));
      }
    }
    assert.equal(formatRedeemButtonLabel(reward), title);
    assert.ok(formatRewardMenuText([reward], 13).includes(title + '（限綁定店家）'));
  });

  it('wraps reward details, shows missing points, and checks store and balance before confirmation', () => {
    const insufficient = JSON.stringify(buildRedeemPickerMessages([reward], 3));
    assert.match(insufficient, /再集 7 點/);
    assert.doesNotMatch(insufficient, /jd=rd|cp_groom_ok/);
    const ready = JSON.stringify(buildRedeemPickerMessages([reward], 13));
    assert.ok(ready.includes(reward.rewardName));
    assert.match(ready, /jd=rd&rid=test-1/);
    assert.doesNotMatch(ready, /displayText|cp_groom_ok|…/);
    const input = { storeId: 's1', storeName: '合作店', pointsBalance: 13, discountAmount: 200, rewardId: 'test-1' };
    const raw = JSON.stringify(buildGroomingRedeemConfirmMessages(input, key));
    assert.match(raw, /10 點換 NT\$200 店家折價券/);
    assert.match(raw, /13 點.*3 點.*30 天/);
    assert.match(raw, /jd=cp_groom_ok&review=[0-9a-f]{20}&rid=test-1/);
    assert.doesNotMatch(raw, /displayText/);
    assert.match(raw, /jd=cp_wait/);
    for (const change of [{ storeId: 's2' }, { pointsBalance: 12 }, { discountAmount: 250 }, { rewardId: 'test-2' }]) {
      assert.notEqual(couponReviewTag(input), couponReviewTag({ ...input, ...change }));
    }
  });
  it('confirms an NT$200 coupon locked to the member store without beauty wording', () => {
    const raw = JSON.stringify(
      buildGroomingRedeemConfirmMessages({
        storeId: 'mer_0014',
        storeName: '柒沐寵物美容',
        pointsBalance: 10,
        discountAmount: 200,
      }, key),
    );

    assert.match(raw, /NT\$200 店家折價券/);
    assert.match(raw, /僅限 柒沐寵物美容/);
    assert.doesNotMatch(raw, /兌換美容折/);
  });

  it('shows store, expiry and remaining points after redemption', () => {
    const text = formatGroomingRedeemSuccessMessage({
      couponCode: 'FURMOSA-1234',
      storeName: '柒沐寵物美容',
      discountAmount: 200,
      expiresAt: new Date('2026-12-31T00:00:00.000Z'),
      balanceAfter: 0,
    });

    assert.match(text, /FURMOSA-1234/);
    assert.match(text, /200 元/);
    assert.match(text, /柒沐寵物美容/);
    assert.match(text, /剩餘點數：0 點/);
  });
});
