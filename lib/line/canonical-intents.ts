export type CanonicalLineIntent =
  | 'shop'
  | 'refill_plan'
  | 'member_center'
  | 'redeem_serial'
  | 'points_coupons'
  | 'partner_apply'
  | 'main_menu';

const INTENT_BY_EXACT_LABEL: Readonly<Record<string, CanonicalLineIntent>> = {
  線上購物: 'shop',
  換罐計畫: 'refill_plan',
  換罐計劃: 'refill_plan',
  會員中心: 'member_center',
  输入序号: 'redeem_serial',
  輸入序號: 'redeem_serial',
  點數折價券: 'points_coupons',
  查看我的點數: 'points_coupons',
  申請合作: 'partner_apply',
  預約美容: 'shop',
  漂亮一下: 'shop',
  一起野放: 'main_menu',
  野放一下: 'main_menu',
  回家: 'main_menu',
  還有很多故事: 'main_menu',
};

const INTENT_BY_PARSED_KIND: Readonly<Record<string, CanonicalLineIntent>> = {
  shop_home: 'shop',
  hub_jar: 'refill_plan',
  status: 'member_center',
  jar_enter: 'redeem_serial',
  savings: 'points_coupons',
  partner_apply: 'partner_apply',
  comic_roam: 'main_menu',
  hub_chaos: 'main_menu',
  comic_home: 'main_menu',
  hub_wild: 'main_menu',
  events_center: 'main_menu',
  jiba_unbox: 'main_menu',
  unboxing: 'main_menu',
};

function normalizeExactLabel(raw: string): string {
  return raw.replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
}

export function parseCanonicalLineIntent(raw: string): CanonicalLineIntent | null {
  return INTENT_BY_EXACT_LABEL[normalizeExactLabel(raw)] ?? null;
}

export function canonicalizeParsedKind(kind: string): CanonicalLineIntent | null {
  return INTENT_BY_PARSED_KIND[kind] ?? null;
}
