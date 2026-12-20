export const REFILL_REWARD_POINTS = 10;
export const REFILL_STORE_COUPON_DISCOUNT = 200;
export const GROOMING_COUPON_DISCOUNT_DEFAULT = REFILL_STORE_COUPON_DISCOUNT;
/** @deprecated 豬窩新券與一般門市同額。歷史券請讀取券上的 discountAmount。 */
export const GROOMING_COUPON_DISCOUNT_ZHUWO = REFILL_STORE_COUPON_DISCOUNT;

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
  tier: 'standard_200';
};

export const GROOMING_COUPON_DISCOUNT_LABEL = `NT$${REFILL_STORE_COUPON_DISCOUNT}（限綁定店家）`;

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

/** 僅供新券規則與說明使用。核銷、對帳一律依發券當時保存的票面。 */
export function getRefillRewardPolicyForStore(
  _storeId: string,
  _storeName?: string | null,
): RefillRewardPolicy {
  return {
    points: REFILL_REWARD_POINTS,
    discountAmount: REFILL_STORE_COUPON_DISCOUNT,
    tier: 'standard_200',
  };
}

export function getGroomingCouponDiscountForStore(
  storeId: string,
  storeName?: string | null,
): number {
  return getRefillStoreCouponDiscount(storeId, storeName);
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

/** 綁定後顯示該店的新券面額。 */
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
 * 開戶綁定後再告知新券金額及限用門市。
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
  const points = opts.pointsToRedeem ?? REFILL_REWARD_POINTS;
  const amount = getRefillStoreCouponDiscount(opts.storeId, opts.storeName);
  const store = opts.storeName?.trim() || '你綁定的合作門市';
  return [
    `罐底那串 8 碼傳上來，就能幫毛孩累積點數喔～`,
    `存滿 ${points} 點，可兌換「${store}」的 NT$${amount} 店家折價券。`,
  ].join('\n');
}
