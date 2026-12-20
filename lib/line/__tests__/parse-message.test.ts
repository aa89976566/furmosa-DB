import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ecoNoteForJarCount,
  formatJarDepositSuccessMessage,
  formatHistoryStatusMessage,
  formatSavingsStatusMessage,
  formatVaultStatusMessage,
  rewardProgress,
} from '../jar-deposit-copy';
import { formatRedeemButtonLabel } from '../reward-menu';
import { parseLineUserText } from '../parse-message';
import { CUSTOMER_ID_EXAMPLE } from '../../customers/customer-id';

describe('parseLineUserText', () => {
  it('routes hybrid shopping entry and categories', () => {
    assert.equal(parseLineUserText('線上購物').kind, 'shop_home');
    assert.equal(parseLineUserText('查看購物車').kind, 'shop_cart');
    assert.deepEqual(parseLineUserText('逛零食'), { kind: 'shop_category', category: 'treats' });
    assert.deepEqual(parseLineUserText('逛玩具'), { kind: 'shop_category', category: 'toys' });
    assert.deepEqual(parseLineUserText('逛禮品'), { kind: 'shop_category', category: 'gifts' });
    assert.deepEqual(parseLineUserText('逛生活用品'), { kind: 'shop_category', category: 'lifestyle' });
    assert.deepEqual(parseLineUserText('逛全部'), { kind: 'shop_category', category: 'all' });
  });

  it('formats redeem button label with gift name and points', () => {
    assert.equal(
      formatRedeemButtonLabel({ rewardName: '洗澡折 250', pointsRequired: 10 }),
      '洗澡折 250（10點）',
    );
  });

  it('discards any identifier from old binding commands and distinguishes pickup from status', () => {
    assert.deepEqual(parseLineUserText(`綁定 ${CUSTOMER_ID_EXAMPLE}`), { kind: 'bind' });
    assert.deepEqual(parseLineUserText('綁定 0912345678'), { kind: 'bind' });
    assert.deepEqual(parseLineUserText('綁定狀態'), { kind: 'status' });
    assert.deepEqual(parseLineUserText('綁定合作店家'), { kind: 'menu_action', action: 'fm_pickup' });
  });

  it('recognizes three world hubs', () => {
    assert.equal(parseLineUserText('換罐計畫').kind, 'hub_jar');
    assert.equal(parseLineUserText('換罐計劃').kind, 'hub_jar');
    assert.equal(parseLineUserText('♻️ 換罐計畫').kind, 'hub_jar');
    assert.equal(parseLineUserText('一起搞事').kind, 'hub_chaos');
    assert.equal(parseLineUserText('🎉 一起搞事').kind, 'hub_chaos');
    assert.equal(parseLineUserText('🔥 一起搞事').kind, 'hub_chaos');
    assert.equal(parseLineUserText('野放中').kind, 'hub_wild');
  });

  it('routes legacy rich-menu labels into current features', () => {
    assert.equal(parseLineUserText('一起野放').kind, 'comic_roam');
    assert.equal(parseLineUserText('預約美容').kind, 'shop_home');
    assert.equal(parseLineUserText('漂亮一下').kind, 'shop_home');
    assert.equal(parseLineUserText('回家').kind, 'comic_home');
  });

  it('recognizes vault and legacy phrases', () => {
    assert.equal(parseLineUserText('開戶存罐罐').kind, 'bind_help');
    assert.equal(parseLineUserText('存罐攻略').kind, 'help');
    assert.equal(parseLineUserText('小金庫').kind, 'savings');
    assert.equal(parseLineUserText('毛孩罐庫').kind, 'savings');
    assert.equal(parseLineUserText('兌換好康').kind, 'rewards_list');
    assert.equal(parseLineUserText('嗷嗚計畫').kind, 'unboxing');
    assert.equal(parseLineUserText('嗷嗚計劃').kind, 'unboxing');
    assert.equal(parseLineUserText('青蛙誰在怕').kind, 'unboxing');
    assert.equal(parseLineUserText('開箱任務').kind, 'jiba_unbox');
    assert.equal(parseLineUserText('開箱').kind, 'jiba_unbox');
    assert.equal(parseLineUserText('UGC').kind, 'jiba_unbox');
    assert.equal(parseLineUserText('活動中心').kind, 'events_center');
    assert.equal(parseLineUserText('沒梗了').kind, 'events_center');
  });

  it('recognizes jar explain submenu labels', () => {
    assert.equal(parseLineUserText('換罐計劃是什麼').kind, 'jar_explain');
    assert.equal(parseLineUserText('什麼是換罐計劃？').kind, 'jar_explain_intro');
    assert.equal(parseLineUserText('介紹').kind, 'jar_explain_intro');
    assert.equal(parseLineUserText('流程').kind, 'jar_explain_flow');
    assert.equal(parseLineUserText('毛爸媽常問').kind, 'jar_explain_faq');
    assert.equal(parseLineUserText('常見問題').kind, 'jar_explain_faq');
    assert.equal(parseLineUserText('Q&A').kind, 'jar_explain_faq');
    assert.equal(parseLineUserText('q&a').kind, 'jar_explain_faq');
    assert.equal(parseLineUserText('查看合作店').kind, 'jar_stores');
    assert.equal(parseLineUserText('合作店家').kind, 'jar_stores');
    assert.equal(parseLineUserText('配合店家').kind, 'jar_stores');
    assert.equal(parseLineUserText('兌換序號').kind, 'jar_enter');
    assert.equal(parseLineUserText('輸入序號').kind, 'jar_enter');
    assert.equal(parseLineUserText('開始換罐').kind, 'jar_start');
    assert.equal(parseLineUserText('點數換折價').kind, 'redeem_coupon');
    assert.equal(parseLineUserText('兌換店家折價券').kind, 'redeem_coupon');
    assert.equal(parseLineUserText('兌換折價券').kind, 'redeem_coupon');
    assert.equal(parseLineUserText('兌換優惠券').kind, 'redeem_coupon');
    assert.equal(parseLineUserText('兌換美容折價券').kind, 'redeem_coupon');
    assert.equal(parseLineUserText('兌換好禮').kind, 'rewards_list');
    assert.equal(parseLineUserText('換罐計劃\u200b').kind, 'hub_jar');
    assert.equal(parseLineUserText('看本期口味').kind, 'refill_flavours');
    assert.equal(parseLineUserText('價格').kind, 'refill_price');
    assert.equal(parseLineUserText('換罐多少錢').kind, 'refill_price');
    assert.equal(parseLineUserText('第一罐多少錢').kind, 'refill_price');
  });

  it('recognizes jar codes', () => {
    const parsed = parseLineUserText('35085664');
    assert.deepEqual(parsed, { kind: 'jar_code', code: '35085664' });
  });

  it('recognizes balance and help', () => {
    assert.equal(parseLineUserText('點數').kind, 'balance');
    assert.equal(parseLineUserText('會員點數').kind, 'balance');
    assert.equal(parseLineUserText('會員中心').kind, 'status');
    assert.equal(parseLineUserText('點數折價券').kind, 'savings');
    assert.equal(parseLineUserText('輸入序號').kind, 'jar_enter');
    assert.equal(parseLineUserText('說明').kind, 'help');
    assert.equal(parseLineUserText('問問匠寵').kind, 'help');
    assert.equal(parseLineUserText('申請合作').kind, 'partner_apply');
  });

  it('recognizes rewards and redeem', () => {
    assert.equal(parseLineUserText('獎勵').kind, 'rewards_list');
    assert.deepEqual(parseLineUserText('兌換 1'), { kind: 'redeem_reward', target: '1' });
  });
});

describe('jar deposit copy', () => {
  it('shows cumulative jars without preachy tone', () => {
    const msg = formatJarDepositSuccessMessage({
      customerName: '王小明',
      customerCode: 'furmosa-0001',
      pointsBalance: 20,
      jarsDeposited: 2,
      pointsEarnedThisTime: 10,
      code: '35085664',
    });
    assert.match(msg, /累積已換：2 罐/);
    assert.match(msg, /累積 2 罐/);
  });

  it('formats vault for zero jars', () => {
    const msg = formatVaultStatusMessage({
      customerName: '王小明',
      customerCode: 'furmosa-0001',
      pointsBalance: 0,
      jarsDeposited: 0,
    });
    assert.match(msg, /還沒存過罐/);
    assert.match(msg, /目前點數/);
  });

  it('formats history with serials', () => {
    const msg = formatHistoryStatusMessage({
      customerName: '王小明',
      customerCode: 'furmosa-0001',
      pointsBalance: 5,
      jarsDeposited: 2,
      recentCodes: ['35085664', '35085665'],
    });
    assert.match(msg, /換罐紀錄/);
    assert.match(msg, /35085664/);
  });

  it('formats savings status for zero jars', () => {
    const msg = formatSavingsStatusMessage({
      customerName: '王小明',
      customerCode: 'furmosa-0001',
      pointsBalance: 0,
      jarsDeposited: 0,
    });
    assert.match(msg, /還沒存過罐/);
  });

  it('tracks reward progress to 10', () => {
    assert.equal(rewardProgress(3).needMore, 7);
    assert.equal(rewardProgress(10).needMore, 0);
    for (const balance of [11, 13, 21]) {
      assert.equal(rewardProgress(balance).needMore, 0);
      assert.match(rewardProgress(balance).progressLine, /可兌換/);
      assert.doesNotMatch(rewardProgress(balance).progressLine, /還差/);
    }
    assert.match(rewardProgress(3).progressLine, /NT\$200 店家折價券/);
    assert.match(rewardProgress(10).progressLine, /NT\$200 店家折價券/);
    assert.doesNotMatch(rewardProgress(3).progressLine, /美容/);
    const legacySpecialStore = rewardProgress(3, {
      storeId: 'zhuwo_zhonghe',
      storeName: '豬窩 中和店',
    }).progressLine;
    assert.match(legacySpecialStore, /200 元/);
    assert.doesNotMatch(legacySpecialStore, /250 元/);
  });

  it('escalates eco notes by jar count', () => {
    assert.match(ecoNoteForJarCount(1)!, /第 1 罐/);
    assert.match(ecoNoteForJarCount(10)!, /10 罐/);
  });
});
