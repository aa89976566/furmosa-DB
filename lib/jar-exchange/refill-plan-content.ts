import { REFILL_REWARD_POINTS, REFILL_STORE_COUPON_DISCOUNT } from '@/lib/coupons/store-discount';

/**
 * 換罐計劃正式內容（單一來源）。
 * LINE Flex／FAQ／後台說明都讀這裡，避免規則散落。
 */

export const REFILL_PLAN_RULES = {
  brandName: '匠寵 FURMOSA',
  concept: '吃完不是結束，帶回空罐，再換一種口味。',
  firstJarPrice: 129,
  exchangePrice: 99,
  /** 必須一罐空罐換一罐新品 */
  oneForOneRequired: true,
  /** 口味／庫存更新節奏文案 */
  flavourUpdateCadence: '依合作店實際供應狀況更新',
  stockDisclaimer: '依合作店當期庫存為準',
  serialDigits: 8,
  pointsPerJar: 1,
  pointsForDiscount: REFILL_REWARD_POINTS,
  discountAmountDefault: REFILL_STORE_COUPON_DISCOUNT,
  heroImagePath: '/images/refill-plan/refill-flavours-v2.jpg',
  heroAlt: '匠寵換罐計劃口味介紹',
} as const;

export type RefillPlanFaqItem = {
  id: string;
  question: string;
  answer: string;
};

/** 常見問題（正式規則） */
export const REFILL_PLAN_FAQ: RefillPlanFaqItem[] = [
  {
    id: 'price-first',
    question: '第一罐多少錢？',
    answer: '第一罐 NT$129，不用帶空罐。',
  },
  {
    id: 'price-exchange',
    question: '換罐多少錢？',
    answer: '吃完後帶回一個完整的匠寵空罐並完成到店換罐，就能用 NT$99 續罐；可改選店家當期供應的其他口味。',
  },
  {
    id: 'no-empty',
    question: '可以不帶空罐嗎？',
    answer: '換罐價必須完成一罐換一罐。沒帶空罐時，不可直接以 NT$99 領取新品。',
  },
  {
    id: 'choose-flavour',
    question: '可以自己選口味嗎？',
    answer: '可以從所選店家當期可供應的品項中選擇，實際可預購品項以換罐頁為準。',
  },
  {
    id: 'serial-where',
    question: '序號在哪裡？',
    answer: '每個罐底都有一組 8 位數字序號。',
  },
  {
    id: 'how-points',
    question: '如何集點？',
    answer: '第一罐與續罐都有新罐序號；領取後輸入罐底 8 位序號，每瓶新罐累積 1 點。',
  },
  {
    id: 'ten-points',
    question: '集滿 10 點可以做什麼？',
    answer: '可在累積點數的同一間合作店家兌換 NT$200 店家折價券。',
  },
  {
    id: 'points-share',
    question: '不同店家的點數可以共用嗎？',
    answer: '不共用。點數與折價券限在累積點數的同一間店家使用。',
  },
  {
    id: 'all-seven',
    question: '目前有哪些換罐口味？',
    answer: '目前介紹三款：棒棒牛、菜菜雞、脆脆鴨。實際可預購品項以換罐頁為準。',
  },
];

export const REFILL_INTRO_COPY = {
  flexTitle: '換罐計畫',
  flavourSectionTitle: '目前可預購的換罐品項',
  priceHeadline: '第一罐 NT$129；帶完整空罐續罐 NT$99',
  pointsHeadline: '每瓶新罐輸入 8 位序號，累積 1 點',
  pointsReward: '集滿 10 點，兌換 NT$200 店家折價券',
  notes: [
    '第一罐與續罐都要輸入罐底 8 位序號，每瓶新罐累積 1 點',
    '點數與折價券限同一間店家使用',
    '三款都含鴨喉嚨；菜菜雞也有鴨喉嚨',
  ] as const,
  altText:
    '換罐計畫｜第一罐 NT$129，不用帶空罐；吃完帶完整空罐回原店，棒棒牛、菜菜雞、脆脆鴨可依供應口味用 NT$99 續罐。第一罐與續罐領取後輸入罐底 8 位序號，每瓶新罐累積 1 點；集滿 10 點兌換 NT$200 店家折價券。',
  ctaStart: '線上預購換罐',
  ctaFlavours: '看本期口味',
  ctaStores: '查看合作店',
} as const;

/** LINE 對外介紹用的三款換罐內容；不參與 SKU、庫存或資格判斷。 */
export const REFILL_INTRO_PRODUCTS = [
  {
    name: '棒棒牛',
    size: '5條／罐',
    description: '鴨喉嚨包覆牛肉，外層裹蔬菜凍乾',
    fulfillmentNote: '預訂後製作・依合作店供應',
  },
  {
    name: '菜菜雞',
    size: '5條／罐',
    description: '鴨喉嚨搭配雞肉與蔬菜凍乾，低溫烘乾',
    fulfillmentNote: '預訂後製作・依合作店供應',
  },
  {
    name: '脆脆鴨',
    size: '27g／罐',
    description: '鴨喉 12g＋鴨肺 15g，低溫烘烤',
    fulfillmentNote: '預訂後製作・依合作店供應',
  },
] as const;

/** 舊版預設口味（seed／後備；正式顯示以 DB isActive 為準） */
export const DEFAULT_REFILL_FLAVOURS = [
  { code: 'bang-bang-beef', name: '棒棒牛', weightGrams: 0, sortOrder: 1 },
  { code: 'veggie-chicken', name: '菜菜雞', weightGrams: 0, sortOrder: 2 },
  { code: 'crispy-duck', name: '脆脆鴨', weightGrams: 27, sortOrder: 3 },
] as const;

export function formatFlavourLabel(name: string, weightGrams: number): string {
  return `${name}｜${formatRefillSize(weightGrams)}`;
}

/** 0 is the persisted “weight not specified” marker, never a physical gram quantity.
 * Refill stock and delivery always count jars, independently of this display field.
 */
export function formatRefillSize(weightGrams: number): string {
  return Number.isFinite(weightGrams) && weightGrams > 0 ? `${weightGrams}g` : '1罐';
}

export function parseOptionalRefillWeight(value: FormDataEntryValue | null): number | null {
  if (value === null || (typeof value === 'string' && value.trim() === '')) return 0;
  if (typeof value !== 'string') return null;
  const grams = Number(value);
  return Number.isSafeInteger(grams) && grams >= 0 ? grams : null;
}
