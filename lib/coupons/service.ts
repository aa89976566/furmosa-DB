import { createHash } from 'node:crypto';
import { addDays } from 'date-fns';
import type { GroomingCoupon, Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { generateUniqueFurmosaCouponCode, normalizeCouponCode } from '@/lib/coupons/codes';
import {
  GROOMING_COUPON_POINTS,
  GROOMING_COUPON_VALIDITY_DAYS,
  getRefillStoreCouponDiscount,
  getGroomingCouponTypeForDiscount,
  type CouponStatus,
} from '@/lib/coupons/constants';
import { appendLinkedPointsLedger, InsufficientPointsError } from '@/lib/jar-exchange/points';
import { ensureJarExchangeService } from '@/lib/jar-exchange/services';
import { resolvePartnerStoreBySlug } from '@/lib/stores/partner-stores';
import { resolveCouponIssuingStore } from '@/lib/coupons/merchant-store-access';

export type CouponView = {
  id: string;
  couponCode: string;
  storeId: string;
  storeName: string;
  type: string;
  discountAmount: number;
  pointsUsed: number;
  status: CouponStatus;
  createdAt: Date;
  expiresAt: Date;
  redeemedAt: Date | null;
  redeemedStore: string | null;
  redeemedBy: string | null;
  customerName?: string;
};

export type CouponVerifyResult =
  | { ok: true; coupon: CouponView; customerName: string }
  | { ok: false; error: string; coupon?: CouponView };

export type CouponRedeemStoreResult =
  | { ok: true; coupon: CouponView }
  | { ok: false; error: string; coupon?: CouponView };

function toCouponView(
  row: GroomingCoupon & { customer?: { name: string } | null },
): CouponView {
  return {
    id: row.id,
    couponCode: row.couponCode,
    storeId: row.storeId,
    storeName: row.storeName,
    type: row.type,
    discountAmount: row.discountAmount,
    pointsUsed: row.pointsUsed,
    status: row.status as CouponStatus,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    redeemedAt: row.redeemedAt,
    redeemedStore: row.redeemedStore,
    redeemedBy: row.redeemedBy,
    customerName: row.customer?.name,
  };
}

export function isCouponExpired(coupon: Pick<GroomingCoupon, 'expiresAt' | 'status'>, now = new Date()) {
  return coupon.status === 'available' && coupon.expiresAt < now;
}

/** 將已過期但仍為 available 的券標記 expired */
export async function expireCoupons(now = new Date()) {
  const result = await prisma.groomingCoupon.updateMany({
    where: {
      status: 'available',
      expiresAt: { lt: now },
    },
    data: { status: 'expired' },
  });
  return result.count;
}

export async function expireCouponsForCustomer(customerId: string, now = new Date()) {
  await prisma.groomingCoupon.updateMany({
    where: {
      customerId,
      status: 'available',
      expiresAt: { lt: now },
    },
    data: { status: 'expired' },
  });
}

export async function listCouponsForCustomer(
  customerId: string,
  options?: { readOnly?: boolean },
): Promise<{
  available: CouponView[];
  redeemed: CouponView[];
  expired: CouponView[];
}> {
  if (!options?.readOnly) await expireCouponsForCustomer(customerId);
  const rows = await prisma.groomingCoupon.findMany({
    where: { customerId },
    // Group by effective status below so newly expired coupons stay in date order.
    orderBy: { expiresAt: 'desc' },
  });
  const now = new Date();
  const views = rows.map((row) => {
    const view = toCouponView(row);
    if (isCouponExpired(row, now)) view.status = 'expired';
    return view;
  });
  return {
    available: views.filter((c) => c.status === 'available'),
    redeemed: views.filter((c) => c.status === 'redeemed'),
    expired: views.filter((c) => c.status === 'expired'),
  };
}

export type RedeemGroomingCouponResult =
  | {
      ok: true;
      coupon: CouponView;
      pointsSpent: number;
      balanceAfter: number;
    }
  | { ok: false; error: string; refreshPreview?: true };

/** One LINE confirmation is valid for one store and one revision of the member ledger. */
export function couponRevision(storeId: string, ledgerId: string) {
  return createHash('sha256').update(JSON.stringify([storeId, ledgerId])).digest('hex').slice(0, 24);
}

/** 舊按鈕、改名、店家編號重對應、面額或餘額變更時，一律先重新顯示條件。 */
export function couponOfferRevision(
  binding: { revisionKey: string; slug: string; name: string }, ledgerId: string,
) {
  const { revisionKey, slug, name } = binding;
  return couponRevision(JSON.stringify([
    revisionKey, slug, name, GROOMING_COUPON_POINTS, getRefillStoreCouponDiscount(slug, name),
    GROOMING_COUPON_VALIDITY_DAYS,
  ]), ledgerId);
}

export async function redeemGroomingCouponForCustomer(
  customerId: string,
  expectedRevision?: string,
): Promise<RedeemGroomingCouponResult> {
  try {
    const result = await prisma.$transaction(async (tx) => {
      // 和序號入點一致，先鎖會員，再鎖點數，避免確認期間換店。
      await tx.$queryRaw`SELECT id FROM "Customer" WHERE id = ${customerId} FOR NO KEY UPDATE`;
      const customer = await tx.customer.findUnique({
        where: { id: customerId }, select: { storeId: true, signupStore: true },
      });
      if (!customer) throw new CouponServiceError('找不到會員', 404);
      if (!customer.storeId?.trim() && !customer.signupStore?.trim()) {
        throw new CouponServiceError('尚未綁定合作店家，請聯絡匠寵協助設定', 422);
      }
      const binding = await resolveCouponIssuingStore(customer, tx);
      if (!binding) throw new CouponServiceError('原店資料需要核對，這次沒有扣點。請聯絡匠寵協助確認。', 422);
      const { slug: storeId, name: storeName } = binding;
      const { source, storeBalanceAfter } = await appendLinkedPointsLedger(tx, {
        customerId,
        storeKey: storeId,
        sourceType: 'grooming_coupon_redemption',
        pointsChange: -GROOMING_COUPON_POINTS,
      }, async latest => {
        if (expectedRevision !== undefined &&
            (!latest || expectedRevision !== couponOfferRevision(binding, latest.id))) {
          throw new CouponServiceError('這次確認已失效，請回到「查看我的點數」確認最新點數與折價券。', 409);
        }
        await ensureJarExchangeService(tx, customerId);
        const couponCode = await generateUniqueFurmosaCouponCode(tx);
        const discountAmount = getRefillStoreCouponDiscount(storeId, storeName);
        const coupon = await tx.groomingCoupon.create({
          data: {
            customerId, couponCode, storeId, storeName, discountAmount,
            type: getGroomingCouponTypeForDiscount(discountAmount),
            pointsUsed: GROOMING_COUPON_POINTS,
            status: 'available',
            expiresAt: addDays(new Date(), GROOMING_COUPON_VALIDITY_DAYS),
          },
        });
        return { coupon, sourceRefId: coupon.id, note: `兌換換罐計畫店家折價券 ${couponCode}` };
      });

      return {
        coupon: toCouponView(source.coupon),
        pointsSpent: GROOMING_COUPON_POINTS,
        balanceAfter: storeBalanceAfter,
      };
    }, { maxWait: 5_000, timeout: 15_000 });

    return { ok: true, ...result };
  } catch (e) {
    if (e instanceof InsufficientPointsError) {
      return {
        ok: false,
        error: `點數不足，需 ${GROOMING_COUPON_POINTS} 點。請查看最新點數與折價券。`,
        ...(expectedRevision !== undefined && { refreshPreview: true as const }),
      };
    }
    if (e && typeof e === 'object' && 'code' in e && e.code === 'P2028') {
      return { ok: false, error: '兌換逾時，請先查看「我的折價券」與點數，再決定是否重新兌換。' };
    }
    if (e instanceof CouponServiceError) {
      return { ok: false, error: e.message, ...(e.status === 409 && { refreshPreview: true as const }) };
    }
    throw e;
  }
}

export async function verifyCouponAtStore(
  rawCode: string,
  verifyingStoreId: string,
  now = new Date(),
): Promise<CouponVerifyResult> {
  const verifyingStore = await resolvePartnerStoreBySlug(verifyingStoreId);
  if (!verifyingStore) {
    return { ok: false, error: '❌ 請選擇有效的合作店家' };
  }

  const couponCode = normalizeCouponCode(rawCode);
  const row = await prisma.groomingCoupon.findUnique({
    where: { couponCode },
    include: { customer: { select: { name: true } } },
  });

  if (!row) {
    return { ok: false, error: '❌ 找不到此優惠券，請確認優惠碼是否正確' };
  }

  // Do not return or expire another store's ticket while verifying this one.
  if (row.storeId !== verifyingStore.slug) {
    return { ok: false, error: '此優惠券不可於本店使用，請回原店核銷。' };
  }

  const coupon = toCouponView(row);

  if (row.status === 'redeemed') {
    return {
      ok: false,
      error: '❌ 此優惠券已使用',
      coupon,
    };
  }

  if (row.status === 'expired' || isCouponExpired(row, now)) {
    if (row.status === 'available') {
      const expired = await prisma.groomingCoupon.updateMany({
        where: { id: row.id, storeId: verifyingStore.slug, status: 'available', expiresAt: { lt: now } },
        data: { status: 'expired' },
      });
      if (!expired.count) return { ok: false, error: '折價券狀態已變更，請重新核對。' };
      coupon.status = 'expired';
    }
    return { ok: false, error: '❌ 此優惠券已過期', coupon };
  }

  if (row.status !== 'available' || !Number.isFinite(row.discountAmount) || row.discountAmount <= 0) {
    return { ok: false, error: '此券目前無法使用，請聯絡匠寵核對。' };
  }

  return {
    ok: true,
    coupon,
    customerName: row.customer.name,
  };
}

export async function confirmCouponRedemptionAtStore(
  rawCode: string,
  verifyingStoreId: string,
  redeemedBy?: string | null,
  now = new Date(),
  expectedDiscountAmount?: number,
): Promise<CouponRedeemStoreResult> {
  const verify = await verifyCouponAtStore(rawCode, verifyingStoreId, now);
  if (!verify.ok) {
    return { ok: false, error: verify.error, coupon: verify.coupon };
  }

  if (expectedDiscountAmount !== undefined && expectedDiscountAmount !== verify.coupon.discountAmount) {
    return { ok: false, error: '票面金額已變更，請重新核對折價券。' };
  }
  const verifyingStore = await resolvePartnerStoreBySlug(verifyingStoreId);
  if (!verifyingStore || verifyingStore.slug !== verify.coupon.storeId) {
    return { ok: false, error: '請重新確認核銷店家。' };
  }
  const couponCode = normalizeCouponCode(rawCode);

  // 條件式更新是核銷的冪等閘門：同一張券即使連按或網路重送也只有一次成功。
  const claimed = await prisma.groomingCoupon.updateMany({
    where: {
      id: verify.coupon.id,
      couponCode,
      storeId: verifyingStore.slug,
      discountAmount: verify.coupon.discountAmount,
      status: 'available',
      expiresAt: { gte: now },
    },
    data: {
      status: 'redeemed',
      redeemedAt: now,
      redeemedStore: verifyingStore.name,
      redeemedBy: redeemedBy?.trim() || null,
    },
  });
  if (claimed.count !== 1) {
    return { ok: false, error: '❌ 折價券狀態已變更，請重新核對' };
  }

  const row = await prisma.groomingCoupon.findUniqueOrThrow({
    where: { couponCode },
    include: { customer: { select: { name: true } } },
  });

  return { ok: true, coupon: toCouponView(row) };
}

export type StoreRedemptionReportRow = {
  storeId: string;
  storeName: string;
  redeemedCount: number;
  totalPayable: number;
};

export type StoreRedemptionDetailRow = {
  couponCode: string;
  storeId: string;
  storeName: string;
  redeemedAt: Date;
  discountAmount: number;
  redeemedBy: string | null;
};

export type StoreRedemptionReportFilter = {
  redeemedFrom?: Date;
  redeemedTo?: Date;
  storeId?: string;
};

function buildRedeemedCouponWhere(filter?: StoreRedemptionReportFilter): Prisma.GroomingCouponWhereInput {
  const where: Prisma.GroomingCouponWhereInput = { status: 'redeemed' };
  if (filter?.storeId) {
    where.storeId = filter.storeId;
  }
  if (filter?.redeemedFrom || filter?.redeemedTo) {
    where.redeemedAt = {};
    if (filter.redeemedFrom) where.redeemedAt.gte = filter.redeemedFrom;
    if (filter.redeemedTo) where.redeemedAt.lte = filter.redeemedTo;
  }
  return where;
}

export async function getStoreRedemptionReport(
  filter?: StoreRedemptionReportFilter,
): Promise<StoreRedemptionReportRow[]> {
  return summarizeStoreRedemptions(await listStoreRedemptionDetails(filter));
}

/** 與明細使用同一次讀取。店名變更保留在明細，摘要依門市代碼採最新核銷名稱。 */
export function summarizeStoreRedemptions(details: readonly StoreRedemptionDetailRow[]) {
  const grouped = new Map<string, StoreRedemptionReportRow>();
  for (const { storeId, storeName, discountAmount } of details) {
    const row = grouped.get(storeId) ?? { storeId, storeName, redeemedCount: 0, totalPayable: 0 };
    row.redeemedCount++;
    row.totalPayable += discountAmount;
    grouped.set(storeId, row);
  }
  return [...grouped.values()].sort((a, b) =>
    a.storeName.localeCompare(b.storeName, 'zh-TW') || a.storeId.localeCompare(b.storeId));
}

export async function listStoreRedemptionDetails(
  filter?: StoreRedemptionReportFilter,
): Promise<StoreRedemptionDetailRow[]> {
  const rows = await prisma.groomingCoupon.findMany({
    where: buildRedeemedCouponWhere(filter),
    select: {
      couponCode: true,
      storeId: true,
      storeName: true,
      redeemedAt: true,
      discountAmount: true,
      redeemedBy: true,
    },
    orderBy: [{ redeemedAt: 'desc' }, { couponCode: 'asc' }],
  });

  return rows.map((row) => ({
    couponCode: row.couponCode,
    storeId: row.storeId,
    storeName: row.storeName,
    redeemedAt: row.redeemedAt!,
    discountAmount: Number(row.discountAmount),
    redeemedBy: row.redeemedBy,
  }));
}

class CouponServiceError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
    this.name = 'CouponServiceError';
  }
}

export type { Prisma };
