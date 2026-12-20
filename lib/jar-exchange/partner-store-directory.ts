import type { JarExchangeMerchantRow } from '@/lib/jar-exchange/partner-merchants';
import { getGroomingCouponDiscountForStore } from '@/lib/coupons/store-discount';
import type { MerchantType } from '@/lib/merchant-types';
import {
  confirmedMerchantIdForSlug,
  confirmedSlugForMerchantId,
  isOfficialExcludedMerchantId,
  isOfficialExcludedStoreSlug,
  type PartnerStoreHumanDecision,
} from '@/lib/jar-exchange/partner-store-identity-decisions';
import type { PartnerStoreView } from '@/lib/stores/partner-stores';
import { merchantToStoreSlug } from '@/lib/stores/sync-merchant-stores';

export type PartnerStoreDirectoryRow = {
  key: string;
  slug: string;
  name: string;
  merchantName: string | null;
  namesDiffer: boolean;
  city: string | null;
  types: MerchantType[];
  canRedeem: boolean;
  hasJarExchangeMerchant: boolean;
  groomingDiscountAmount: number;
  merchantRecordId: string | null;
  merchantId: string | null;
};

export type PartnerStoreDirectoryStats = {
  total: number;
  redeemableCount: number;
  jarExchangeCount: number;
};

export type PartnerStoreSourceKind = 'both' | 'redeem_only' | 'backend_only';

export const partnerStoreSourceLabel: Record<PartnerStoreSourceKind, string> = {
  both: '核銷＋後台',
  redeem_only: '僅核銷清單',
  backend_only: '僅換罐後台',
};

export function partnerStoreSourceKind(
  row: Pick<PartnerStoreDirectoryRow, 'canRedeem' | 'hasJarExchangeMerchant'>,
): PartnerStoreSourceKind {
  if (row.canRedeem && row.hasJarExchangeMerchant) return 'both';
  if (row.canRedeem) return 'redeem_only';
  return 'backend_only';
}

export type PartnerStoreStatusTone = 'ok' | 'gap' | 'blocked';

/** 一顆狀態：完整店家只標「可核銷」，單邊資料才補說明 */
export function partnerStoreStatusCopy(
  row: Pick<PartnerStoreDirectoryRow, 'canRedeem' | 'hasJarExchangeMerchant'>,
): { label: string; tone: PartnerStoreStatusTone } {
  const kind = partnerStoreSourceKind(row);
  if (kind === 'both') return { label: '可核銷', tone: 'ok' };
  if (kind === 'redeem_only') return { label: '可核銷 · 未標記後台', tone: 'gap' };
  return { label: '未開放核銷', tone: 'blocked' };
}

/** 清單上只在有缺口時寫例外，完整店家不重複寫「可核銷」 */
export function partnerStoreExceptionLabel(
  row: Pick<PartnerStoreDirectoryRow, 'canRedeem' | 'hasJarExchangeMerchant'>,
): string | null {
  const kind = partnerStoreSourceKind(row);
  if (kind === 'redeem_only') return '未標記後台';
  if (kind === 'backend_only') return '未開放核銷';
  return null;
}

export function partnerStoreNeedsIdentityNote(
  row: Pick<PartnerStoreDirectoryRow, 'canRedeem' | 'hasJarExchangeMerchant' | 'namesDiffer'>,
): boolean {
  return partnerStoreSourceKind(row) !== 'both' || row.namesDiffer;
}

function normalizeName(value: string): string {
  return value.trim().replace(/\s+/g, '').toLowerCase();
}

function namesDiffer(storeName: string, merchantName: string): boolean {
  const a = normalizeName(storeName);
  const b = normalizeName(merchantName);
  return a.length > 0 && b.length > 0 && a !== b;
}

function compareDirectoryRows(a: PartnerStoreDirectoryRow, b: PartnerStoreDirectoryRow): number {
  const byName = a.name.localeCompare(b.name, 'zh-Hant');
  if (byName !== 0) return byName;
  return a.slug.localeCompare(b.slug, 'en');
}

/** 以 slug 與人工確認對應核銷店家與換罐後台店家。測試／示範店不進正式清單。 */
export function mergePartnerStoreDirectory(
  input: {
    stores: PartnerStoreView[];
    merchants: JarExchangeMerchantRow[];
  },
  decisions: PartnerStoreHumanDecision[] = [],
): PartnerStoreDirectoryRow[] {
  const rows = new Map<string, PartnerStoreDirectoryRow>();

  for (const store of input.stores) {
    const slug = store.slug.trim();
    if (!slug || isOfficialExcludedStoreSlug(slug, decisions)) continue;
    rows.set(slug, {
      key: slug,
      slug,
      name: store.name,
      merchantName: null,
      namesDiffer: false,
      city: null,
      types: [],
      canRedeem: true,
      hasJarExchangeMerchant: false,
      groomingDiscountAmount: getGroomingCouponDiscountForStore(slug, store.name),
      merchantRecordId: null,
      merchantId: confirmedMerchantIdForSlug(slug, decisions),
    });
  }

  for (const merchant of input.merchants) {
    if (isOfficialExcludedMerchantId(merchant.merchantId, decisions)) continue;
    const confirmedSlug = confirmedSlugForMerchantId(merchant.merchantId, decisions);
    const derivedSlug = merchantToStoreSlug(merchant.merchantId);
    const slug = confirmedSlug || derivedSlug;
    if (!slug) continue;
    const existing = rows.get(slug);
    if (existing) {
      if (existing.hasJarExchangeMerchant) continue;
      existing.merchantName = merchant.name;
      existing.namesDiffer = namesDiffer(existing.name, merchant.name);
      existing.city = merchant.city;
      existing.types = merchant.types;
      existing.hasJarExchangeMerchant = true;
      existing.merchantRecordId = merchant.id;
      existing.merchantId = merchant.merchantId;
      continue;
    }

    rows.set(slug, {
      key: slug,
      slug,
      name: merchant.name,
      merchantName: merchant.name,
      namesDiffer: false,
      city: merchant.city,
      types: merchant.types,
      canRedeem: false,
      hasJarExchangeMerchant: true,
      groomingDiscountAmount: getGroomingCouponDiscountForStore(slug, merchant.name),
      merchantRecordId: merchant.id,
      merchantId: merchant.merchantId,
    });
  }

  return [...rows.values()].sort(compareDirectoryRows);
}

export function partnerStoreDirectoryStats(
  rows: PartnerStoreDirectoryRow[],
): PartnerStoreDirectoryStats {
  return {
    total: rows.length,
    redeemableCount: rows.filter((row) => row.canRedeem).length,
    jarExchangeCount: rows.filter((row) => row.hasJarExchangeMerchant).length,
  };
}
