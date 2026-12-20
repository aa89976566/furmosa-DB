import { REFILL_REWARD_POINTS as REFILL_POINTS, REFILL_STORE_COUPON_DISCOUNT } from '@/lib/coupons/store-discount';

export const COUPON_STATUSES = ['available', 'redeemed', 'expired'] as const;
export type CouponStatus = (typeof COUPON_STATUSES)[number];

/** @deprecated 請改用 getGroomingCouponTypeForDiscount，按券面額取得類型。 */
export const GROOMING_COUPON_TYPE = 'grooming_200';
export const GROOMING_COUPON_POINTS = REFILL_POINTS;
/** @deprecated 新券請用 REFILL_STORE_COUPON_DISCOUNT，歷史券按原票面。 */
export const GROOMING_COUPON_DISCOUNT = REFILL_STORE_COUPON_DISCOUNT;
export const GROOMING_COUPON_VALIDITY_DAYS = 30;
export const FURMOSA_COUPON_PREFIX = 'FURMOSA-';
export const FURMOSA_COUPON_DIGIT_LENGTH = 4;

export {
  GROOMING_COUPON_DISCOUNT_DEFAULT,
  GROOMING_COUPON_DISCOUNT_LABEL,
  GROOMING_COUPON_DISCOUNT_ZHUWO,
  getGroomingCouponDiscountForStore,
  getGroomingCouponTypeForDiscount,
  isZhuwoPartnerStore,
  formatGroomingCouponDiscountAmount,
  formatGroomingCouponDiscountForStore,
  formatLineStorePickerLabel,
  buildPostBindPointsHint,
  getRefillRewardPolicyForStore,
  getRefillStoreCouponDiscount,
  REFILL_STORE_COUPON_DISCOUNT,
  REFILL_REWARD_POINTS,
} from '@/lib/coupons/store-discount';
