import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { getGroomingCouponDiscountForStore } from '@/lib/coupons/store-discount';
import { isCustomerFacingPartnerStore, isInternalMerchantId } from '@/lib/stores/partner-store-visibility';
import { merchantToStoreSlug } from '@/lib/stores/sync-merchant-stores';
import { refillPeriodIsOpen } from '@/lib/stores/refill-availability';
import type { PartnerStoreView } from '@/lib/stores/partner-stores';

/**
 * LINE 開戶／優惠券店家識別
 * 主資料來源：stores 表（見 lib/stores/partner-stores.ts）
 */
export {
  FALLBACK_PARTNER_STORES as SIGNUP_STORES,
  type PartnerStoreSlug as SignupStoreId,
  resolvePartnerStoreLabelSync as resolveSignupStoreLabel,
} from '@/lib/stores/partner-stores';

/** @deprecated 請改用 listSignupStores() 從 DB 讀取 */
export const SIGNUP_STORE_IDS = [
  'zhuwo_zhonghe',
  'zhuwo_banqiao',
  'zhuwo_tucheng',
  'niuniu',
  'manlisa',
  'pet99',
  'mer_0029',
] as const;

type SignupDb = Pick<Prisma.TransactionClient, 'store' | 'merchant'>;

function isPublicSignupStore(store: { slug: string; name: string }) {
  return Boolean(store.slug.trim() && store.name.trim()) && isCustomerFacingPartnerStore(store) &&
    !/測試|驗收|(?:^|[^a-z])(?:test|preview|codex)(?:[^a-z]|$)/i.test(`${store.slug} ${store.name}`);
}

export class SignupStoreUnavailableError extends Error {
  constructor() {
    super('暫時無法選擇這間店，請重新載入合作店家後再試。');
    this.name = 'SignupStoreUnavailableError';
  }
}

/**
 * 只供 LINE 新綁定使用。舊店名與既有券仍由 partner-stores 讀取。
 * 兩次批次讀取，不逐店查詢。使用跟預購、POS 相同的店家代碼和唯一同名對應，
 * 並保留已停用的主檔參與比對，避免已下架的店誤接到另一間同名店。
 */
export async function listSignupStores(db: SignupDb = prisma): Promise<PartnerStoreView[]> {
  try {
    const [stores, merchants] = await Promise.all([
      db.store.findMany({
        orderBy: { name: 'asc' }, select: { id: true, slug: true, name: true },
      }),
      db.merchant.findMany({
        select: {
          id: true, merchantId: true, name: true, status: true,
          commercialModules: {
            select: { mode: true, effectiveFrom: true, effectiveUntil: true },
          },
        },
      }),
    ]);
    const now = new Date();
    const names = new Map<string, number>();
    const identities = new Map<string, Set<(typeof merchants)[number]>>();
    for (const merchant of merchants) {
      for (const key of [merchant.id, merchant.merchantId, merchantToStoreSlug(merchant.merchantId),
        `name:${merchant.name.trim().toLowerCase()}`]) {
        const group = identities.get(key) ?? new Set();
        group.add(merchant);
        identities.set(key, group);
      }
    }
    const slugs = new Set(stores.map(store => store.slug));
    for (const store of stores) {
      const name = store.name.trim().toLowerCase();
      names.set(name, (names.get(name) ?? 0) + 1);
    }

    return stores.filter(store => {
      if (!isPublicSignupStore(store)) return false;
      const name = store.name.trim().toLowerCase();
      const matches = new Set([...(identities.get(store.slug) ?? []), ...(identities.get(`name:${name}`) ?? [])]);
      if (matches.size !== 1) return false;
      const [merchant] = matches;
      const slug = merchantToStoreSlug(merchant.merchantId);
      if (merchant.status !== 'active' || isInternalMerchantId(merchant.merchantId) ||
        !isPublicSignupStore({ slug, name: merchant.name }) ||
        !refillPeriodIsOpen(merchant.commercialModules, now)) return false;
      // POS 優先以代碼找店，無代碼對應時才可接受唯一的舊店名。
      return slugs.has(slug) ? store.slug === slug :
        names.get(name) === 1 && merchant.name.toLowerCase() === store.name.toLowerCase();
    }).map(store => ({
      ...store,
      groomingDiscountAmount: getGroomingCouponDiscountForStore(store.slug, store.name),
    }));
  } catch {
    // 無法確認店家資格時不使用靜態備援，讓使用者重試。
    return [];
  }
}

export async function requireSignupStore(slug: string | null | undefined, db: SignupDb = prisma) {
  const code = slug?.trim();
  const store = code && (await listSignupStores(db)).find(row => row.slug === code);
  if (!store) throw new SignupStoreUnavailableError();
  return store;
}

/** LINE 表單與舊 postback 必須和當下的可選名單一致。 */
export async function isSignupStoreId(code: string): Promise<boolean> {
  return Boolean(code && (await listSignupStores()).some(store => store.slug === code));
}
