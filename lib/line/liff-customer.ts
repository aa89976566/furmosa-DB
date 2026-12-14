import { currentOwnerWhere } from '@/lib/line/current-owner';
import { prisma } from '@/lib/prisma';
import { createCustomerRecord } from '@/lib/customers/create-customer';
import { validatePetFieldsConsistency, type ParsedPetFields } from '@/lib/customers/pet-fields';
import { ensureJarExchangeService } from '@/lib/jar-exchange/services';
import { getJarExchangeStatsForCustomer } from '@/lib/jar-exchange/stats';
import { resolvePetSpeciesLabel } from '@/lib/customers/pet-fields';
import { verifyLineIdToken } from '@/lib/line/verify-id-token';
import { findCustomerByLineUserId } from '@/lib/line/bind-customer';
import { readOwnedCard } from '@/lib/line/member-card-access';
import { listActiveRewardsForLine } from '@/lib/line/reward-menu';
import { formatRefillOrderStatus, memberRewardProgress } from '@/lib/line/member-dashboard';
import {
  listPartnerStoresFromDb,
  resolvePartnerStoreLabel,
} from '@/lib/stores/partner-stores';

export type LineRegisterInput = {
  idToken: string;
  name: string;
  phone?: string | null;
  signupStore?: string | null;
} & ParsedPetFields;

export class LineCustomerInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LineCustomerInputError';
  }
}

export async function authenticateLineIdToken(idToken: string) {
  const payload = await verifyLineIdToken(idToken);
  return {
    lineUserId: payload.sub,
    channelId: payload.channelId,
    verifiedUntil: payload.verifiedUntil,
    lineDisplay: payload.name ?? null,
  };
}

/**
 * 只補上既有 LINE 會員缺少的合作店家。
 * 已有綁定時一律保留，避免顧客自行把會員與 POS 歸屬換到別店。
 */
export async function completeMissingLineCustomerStore(input: {
  idToken: string;
  signupStore: string;
}) {
  const { lineUserId } = await authenticateLineIdToken(input.idToken);
  const customer = await findCustomerByLineUserId(lineUserId);
  if (!customer) throw new LineCustomerInputError('找不到會員資料，請先完成會員註冊');

  if (customer.storeId || customer.signupStore) {
    const currentStoreId = customer.storeId ?? customer.signupStore;
    return {
      updated: false as const,
      storeName: customer.storeName ?? await resolvePartnerStoreLabel(currentStoreId),
    };
  }

  const requested = input.signupStore.trim();
  const store = (await listPartnerStoresFromDb()).find((item) => item.slug === requested);
  if (!store) throw new LineCustomerInputError('請選擇有效的換罐合作店家');

  await prisma.$transaction(async (tx) => {
    const owner = await currentOwnerWhere(tx, customer.id, lineUserId);
    if (!owner) throw new LineCustomerInputError('會員關聯已變更，請重新登入');
    const result = await tx.customer.updateMany({
      where: { ...owner, storeId: null, signupStore: null },
      data: { signupStore: store.slug, storeId: store.slug, storeName: store.name },
    });
    if (result.count !== 1) {
      throw new LineCustomerInputError('合作店家資料已被更新，請重新載入會員資料');
    }
  }, { isolationLevel: 'Serializable' });
  return { updated: true as const, storeName: store.name };
}

export async function registerOrUpdateLineCustomer(input: LineRegisterInput) {
  const { lineUserId, lineDisplay, channelId, verifiedUntil } = await authenticateLineIdToken(input.idToken);

  const pet: ParsedPetFields = {
    petSpecies: input.petSpecies,
    petSpeciesOther: input.petSpeciesOther,
    petName: input.petName,
    petBreed: input.petBreed ?? null,
    petAgeYears: input.petAgeYears,
    petBirthday: input.petBirthday,
  };
  validatePetFieldsConsistency(pet);

  const name = input.name.trim();
  if (!name) throw new LineCustomerInputError('請填寫您的稱呼');

  const phone = (input.phone ?? '').trim() || null;

  const existing = await findCustomerByLineUserId(lineUserId);

  if (existing) {
    await prisma.$transaction(async (tx) => {
      const owner = await currentOwnerWhere(tx, existing.id, lineUserId);
      if (!owner) throw new LineCustomerInputError('會員關聯已變更，請重新登入');
      const changed = await tx.customer.updateMany({
        where: owner,
        data: {
          name,
          phone: phone ?? undefined,
          lineDisplay: lineDisplay ?? existing.lineDisplay,
          petSpecies: pet.petSpecies ?? undefined,
          petSpeciesOther: pet.petSpecies == null ? undefined : pet.petSpecies === 'other' ? pet.petSpeciesOther : null,
          petName: pet.petName ?? undefined,
        },
      });
      if (changed.count !== 1) throw new LineCustomerInputError('會員關聯已變更，請重新登入');
      await ensureJarExchangeService(tx, existing.id);
    }, { isolationLevel: 'Serializable' });

    return {
      customerId: existing.id,
      customerCode: existing.customerId,
      lineUserId,
      channelId,
      verifiedUntil,
      isNew: false,
    };
  }

  const created = await createCustomerRecord({
    name,
    phone,
    signupStore: input.signupStore ?? null,
    lineUserId,
    lineDisplay,
    petSpecies: pet.petSpecies,
    petSpeciesOther: pet.petSpecies === 'other' ? pet.petSpeciesOther : null,
    petName: pet.petName,
    petBreed: null,
    petAgeYears: null,
    petBirthday: null,
  });
  await ensureJarExchangeService(prisma, created.id);

  return {
    customerId: created.id,
    customerCode: created.customerId,
    lineUserId,
    channelId,
    verifiedUntil,
    isNew: true,
  };
}

export async function getLineMemberDashboard(idToken: string) {
  return (await getLineMemberOverview(idToken, false)).dashboard;
}

export async function getLineMemberOverview(idToken: string, includeRewards = true) {
  const { lineUserId } = await authenticateLineIdToken(idToken);
  const customer = await findCustomerByLineUserId(lineUserId);
  if (!customer) return { dashboard: { registered: false as const }, rewards: [] };

  return readOwnedCard(
    prisma, customer.id, lineUserId,
    async (tx, owner) => {
      const [full, stats, recentCodes, recentPreorders, coupons] = await Promise.all([
        tx.customer.findUnique({
          where: owner,
          select: {
            name: true,
            customerId: true,
            petSpecies: true,
            petSpeciesOther: true,
            petName: true,
            petAgeYears: true,
            petBirthday: true,
            phone: true,
            storeId: true,
            storeName: true,
            signupStore: true,
          },
        }),
        getJarExchangeStatsForCustomer(owner.id, tx),
        tx.jarCode.findMany({
          where: { redeemedByCustomerId: owner.id, status: 'used' },
          orderBy: { redeemedAt: 'desc' },
          take: 5,
          select: { code: true, redeemedAt: true },
        }),
        tx.refillOrder.findMany({
          where: { customerId: owner.id },
          orderBy: { createdAt: 'desc' },
          take: 5,
          select: {
            id: true,
            orderType: true,
            totalAmount: true,
            status: true,
            createdAt: true,
            requestedFlavour: { select: { name: true } },
            merchant: { select: { name: true } },
          },
        }),
        // Same expiration boundary as isCouponExpired, without updating coupon status.
        tx.groomingCoupon.findMany({
          where: { customerId: owner.id, status: 'available', expiresAt: { gte: new Date() } },
          orderBy: { expiresAt: 'desc' },
          select: { couponCode: true, discountAmount: true, storeName: true, expiresAt: true },
        }),
      ]);
      if (!full) throw new LineCustomerInputError('會員關聯已變更，請重新登入');
      return { full, stats, recentCodes, recentPreorders, coupons };
    },
    async ({ full, stats, recentCodes, recentPreorders, coupons }) => {
      const storeId = full.storeId ?? full.signupStore;
      const storeName =
        full.storeName ?? (storeId ? await resolvePartnerStoreLabel(storeId) : null);
      const rewardProgress = memberRewardProgress(stats.pointsBalance);

      const dashboard = {
        registered: true as const,
        name: full.name,
        customerCode: full.customerId,
        petName: full.petName,
        petSpeciesLabel: resolvePetSpeciesLabel(full.petSpecies, full.petSpeciesOther),
        petAgeYears: full.petAgeYears,
        petBirthday: full.petBirthday?.toISOString().slice(0, 10) ?? null,
        phone: full.phone,
        storeName,
        hasStoreBinding: Boolean(full.storeId ?? full.signupStore),
        pointsBalance: stats.pointsBalance,
        jarsDeposited: stats.codesRedeemed,
        rewardsRedeemed: stats.rewardsRedeemed,
        rewardProgress,
        recentCodes: recentCodes.map((row) => ({
          code: row.code,
          redeemedAt: row.redeemedAt?.toISOString() ?? null,
        })),
        recentPreorders: recentPreorders.map((order) => ({
          id: order.id,
          orderType: order.orderType,
          totalAmount: order.totalAmount,
          status: order.status,
          statusLabel: formatRefillOrderStatus(order.status),
          createdAt: order.createdAt.toISOString(),
          flavourName: order.requestedFlavour?.name ?? null,
          storeName: order.merchant.name,
        })),
        availableCoupons: coupons.map((coupon) => ({
          couponCode: coupon.couponCode,
          discountAmount: coupon.discountAmount,
          storeName: coupon.storeName,
          expiresAt: coupon.expiresAt.toISOString(),
        })),
      };
      const rewards = includeRewards ? await listActiveRewardsForLine() : [];
      return { dashboard, rewards };
    },
  );
}
