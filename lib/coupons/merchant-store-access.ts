import { prisma } from '@/lib/prisma';
import type { Prisma } from '@prisma/client';
import { merchantToStoreSlug } from '@/lib/stores/sync-merchant-stores';

export type MerchantCouponStore = {
  merchantId: string;
  merchantCode: string;
  merchantName: string;
  storeSlug: string;
  storeName: string;
};

/** 舊會員的兩個綁定欄位可能各用不同編號。發新券前，所有非空編號必須指向同一店。 */
export async function resolveCouponIssuingStore(
  customer: { storeId?: string | null; signupStore?: string | null },
  db: Pick<Prisma.TransactionClient, 'merchant' | 'store'> = prisma,
) {
  const keys = [...new Set([customer.storeId, customer.signupStore]
    .map(value => value?.trim() || '').filter(Boolean))];
  if (!keys.length) return null;
  const merchants = await db.merchant.findMany({
    where: { OR: [{ id: { in: keys } }, { merchantId: { in: keys } }] },
    select: { id: true, merchantId: true },
  });
  if (merchants.length > 1) return null;
  const slugs = [...keys, ...merchants.map(m => merchantToStoreSlug(m.merchantId))];
  const stores = await db.store.findMany({
    where: { OR: [{ id: { in: keys } }, { slug: { in: slugs } }] },
    select: { id: true, slug: true, name: true },
    take: 2,
  });
  const [store] = stores;
  if (stores.length !== 1 || !store.slug.trim() || !store.name.trim()) return null;
  if (merchants.some(m => merchantToStoreSlug(m.merchantId) !== store.slug)) return null;
  if (keys.some(key => key !== store.id && key !== store.slug &&
    !merchants.some(m => m.id === key || m.merchantId === key))) return null;
  return { slug: store.slug, name: store.name, revisionKey: keys[0] };
}

/**
 * POS 核銷店家只能由登入 session 的 Merchant.id 解析，不能接受瀏覽器傳入店家。
 */
export async function resolveCouponStoreForMerchant(
  merchantId: string,
  db: Pick<Prisma.TransactionClient, 'merchant' | 'store'> = prisma,
): Promise<MerchantCouponStore | null> {
  const merchant = await db.merchant.findUnique({
    where: { id: merchantId },
    select: { id: true, merchantId: true, name: true, status: true },
  });
  if (!merchant || merchant.status !== 'active') return null;

  const expectedSlug = merchantToStoreSlug(merchant.merchantId);
  const exactStore = await db.store.findUnique({
    where: { slug: expectedSlug },
    select: { slug: true, name: true },
  });
  const sameNameStores = exactStore
    ? []
    : await db.store.findMany({
        where: { name: { equals: merchant.name, mode: 'insensitive' } },
        orderBy: { slug: 'asc' },
        take: 2,
        select: { slug: true, name: true },
      });
  // 同名店超過一間時拒絕猜測，避免跨店核銷。
  const store = exactStore ?? (sameNameStores.length === 1 ? sameNameStores[0] : null);
  if (!store) return null;
  if (!exactStore) {
    // 舊門市僅在雙向一對一時沿用名稱。另一商家改名或停用都不會讓出原門市。
    const name = merchant.name.trim().toLowerCase();
    if (!name) return null;
    const others = await db.merchant.findMany({
      where: { id: { not: merchant.id } },
      select: { merchantId: true, name: true },
    });
    if (others.some(other => other.name.trim().toLowerCase() === name ||
        merchantToStoreSlug(other.merchantId) === store.slug)) return null;
  }

  return {
    merchantId: merchant.id,
    merchantCode: merchant.merchantId,
    merchantName: merchant.name,
    storeSlug: store.slug,
    storeName: store.name,
  };
}
