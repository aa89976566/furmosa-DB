export const GROOMING_COUPON_DISCOUNT_ZHUWO = 250;
export const GROOMING_COUPON_DISCOUNT_DEFAULT = 200;
export const REFILL_REWARD_POINTS = 10;
export const REFILL_STORE_COUPON_DISCOUNT = 200;

type CatalogueReward = { rewardType: string; pointsRequired: number };

export function isGroomingCouponReward(reward: CatalogueReward): boolean {
  return reward.rewardType === 'grooming_coupon' && reward.pointsRequired === REFILL_REWARD_POINTS;
}

/** Match the coupon issued by redeemRewardForCustomer without rewriting historical rewards. */
export function refillRewardOption<T extends CatalogueReward & { rewardName: string }>(reward: T) {
  return isGroomingCouponReward(reward)
    ? { ...reward, rewardName: `NT$${REFILL_STORE_COUPON_DISCOUNT} 店家折價券（限綁定店家）`, couponFaceValue: REFILL_STORE_COUPON_DISCOUNT }
    : reward;
}

export type RefillRewardPolicy = {
  points: number;
  discountAmount: number;
  tier: 'standard_200' | 'zhuwo_250';
};

/** 未綁定店家時的籠統說明（清單不列金額；綁定後由系統偵測對應面額） */
export const GROOMING_COUPON_DISCOUNT_LABEL = '依你綁定的合作門市';

export function isZhuwoPartnerStore(storeId: string, storeName?: string | null): boolean {
  const id = storeId.trim().toLowerCase().replace(/-/g, '_');
  // zhuwo_* 分店；mer_0016 為舊版單一「豬窩」；mer_0019／mer_0020 為寄賣分店編號對應 slug
  if (
    id.startsWith('zhuwo_') ||
    id === 'mer_0016' ||
    id === 'mer_0019' ||
    id === 'mer_0020'
  ) {
    return true;
  }
  // 舊會員可能只有店名快照；僅接受三間正式分店的完整名稱，不做模糊包含判斷。
  if (storeName && ['豬窩 中和店', '豬窩 板橋店', '豬窩 土城店'].includes(storeName.trim())) {
    return true;
  }
  return false;
}

export function getRefillRewardPolicyForStore(
  storeId: string,
  storeName?: string | null,
): RefillRewardPolicy {
  const zhuwo = isZhuwoPartnerStore(storeId, storeName);
  return {
    points: REFILL_REWARD_POINTS,
    discountAmount: zhuwo
      ? GROOMING_COUPON_DISCOUNT_ZHUWO
      : GROOMING_COUPON_DISCOUNT_DEFAULT,
    tier: zhuwo ? 'zhuwo_250' : 'standard_200',
  };
}

export function getGroomingCouponDiscountForStore(
  storeId: string,
  storeName?: string | null,
): number {
  return getRefillRewardPolicyForStore(storeId, storeName).discountAmount;
}

/** 新版換罐計畫固定回饋：所有合作店均為 NT$200 店家折價券。 */
export function getRefillStoreCouponDiscount(
  _storeId: string,
  _storeName?: string | null,
): number {
  return REFILL_STORE_COUPON_DISCOUNT;
}

export function getGroomingCouponTypeForDiscount(amount: number): string {
  return `grooming_${amount}`;
}

export function formatGroomingCouponDiscountAmount(amount: number): string {
  return `${amount} 元`;
}

/** 單一店家的折價說明，例：豬窩 中和店 · 250 元（綁定後／確認用） */
export function formatGroomingCouponDiscountForStore(
  storeId: string,
  storeName?: string | null,
): string {
  const amount = getGroomingCouponDiscountForStore(storeId, storeName);
  const label = storeName?.trim() || storeId;
  return `${label} · ${formatGroomingCouponDiscountAmount(amount)}`;
}

/**
 * LINE 店家清單／選店按鈕：只顯示店名，不露出折價金額。
 * 金額改在開戶綁定後，依系統偵測門市再通知。
 */
export function formatLineStorePickerLabel(name: string, _slug?: string): string {
  return name.trim();
}

/** 開戶綁定後：提醒傳序號累點，並告知該門市可用的換罐回饋 */
export function buildPostBindPointsHint(opts: {
  storeId: string;
  storeName?: string | null;
  pointsToRedeem?: number;
}): string {
  const points = opts.pointsToRedeem ?? 10;
  const amount = getRefillStoreCouponDiscount(opts.storeId, opts.storeName);
  const store = opts.storeName?.trim() || '你綁定的合作門市';
  return [
    `罐底那串 8 碼傳上來，就能幫毛孩累積點數喔～`,
    `存滿 ${points} 點，可兌換「${store}」的 NT$${amount} 店家折價券。`,
  ].join('\n');
}
