import { memberPreorders } from '@/lib/refill/member-preorders';
import { prisma } from '@/lib/prisma';
import { createLineCustomerRecord } from '@/lib/customers/create-customer';
import { validatePetFieldsConsistency, type ParsedPetFields } from '@/lib/customers/pet-fields';
import { ensureJarExchangeService } from '@/lib/jar-exchange/services';
import { readLineDashboardStats } from '@/lib/line/member-context';
import { previewReadTime } from '@/lib/line/preview-read-time';
import { resolvePetSpeciesLabel } from '@/lib/customers/pet-fields';
import { verifyLineIdToken } from '@/lib/line/verify-id-token';
import { findCustomerByLineUserId } from '@/lib/line/bind-customer';
import { listCouponsForCustomer } from '@/lib/coupons/service';
import { memberRewardProgress } from '@/lib/line/member-dashboard';
import { resolvePartnerStoreLabel } from '@/lib/stores/partner-stores';
import { requireSignupStore, SignupStoreUnavailableError } from '@/lib/stores/signup-stores';
import { unavailableBoundStore } from '@/lib/line/bound-preorder';

export type LineRegisterInput = {
  idToken: string;
  /** 由註冊入口指定。避免舊表單覆蓋已完成的會員資料。 */
  registerOnly?: boolean;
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
  return completeMissingStoreForLineUser({ lineUserId, signupStore: input.signupStore });
}

/** 僅接受已驗證的 LIFF 身分或 webhook 的發訊者，不以按鈕參數辨認會員。 */
export async function completeMissingStoreForLineUser(input: {
  lineUserId: string;
  signupStore: string;
  expectedCustomerId?: string;
}) {
  const { lineUserId } = input;
  const customer = await findCustomerByLineUserId(lineUserId);
  if (!customer) throw new LineCustomerInputError('找不到會員資料，請先完成會員註冊');
  if (input.expectedCustomerId && customer.id !== input.expectedCustomerId) {
    throw new LineCustomerInputError('會員資料已更新，請重新開啟會員中心。');
  }

  if (customer.storeId || customer.signupStore || customer.storeName?.trim()) {
    const currentStoreId = customer.storeId ?? customer.signupStore;
    return {
      updated: false as const,
      storeName: customer.storeName ?? await resolvePartnerStoreLabel(currentStoreId),
    };
  }

  try {
    return await prisma.$transaction(async tx => {
      const store = await requireSignupStore(input.signupStore, tx);
      const result = await tx.customer.updateMany({
        where: {
          id: customer.id, lineUserId,
          storeId: null, signupStore: null, storeName: customer.storeName,
        },
        data: { signupStore: store.slug, storeId: store.slug, storeName: store.name },
      });
      if (result.count !== 1) {
        throw new LineCustomerInputError('合作店家資料已被更新，請重新載入會員資料');
      }
      return { updated: true as const, storeName: store.name };
    }, { isolationLevel: 'Serializable' });
  } catch (error) {
    if (error instanceof SignupStoreUnavailableError) throw new LineCustomerInputError(error.message);
    if (error instanceof Error && 'code' in error && error.code === 'P2034') {
      throw new LineCustomerInputError('合作店家資料已被更新，請重新載入會員資料');
    }
    throw error;
  }
}

export async function registerOrUpdateLineCustomer(input: LineRegisterInput) {
  const { lineUserId, lineDisplay } = await authenticateLineIdToken(input.idToken);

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
  if (!name) throw new Error('請填寫您的稱呼');

  const phone = (input.phone ?? '').trim() || null;

  const existing = await findCustomerByLineUserId(lineUserId);

  if (existing && input.registerOnly) {
    return {
      customerId: existing.id,
      customerCode: existing.customerId,
      lineUserId,
      isNew: false,
    };
  }
  if (existing) {
    await prisma.$transaction(async (tx) => {
      await tx.customer.updateMany({
        where: { lineUserId, id: { not: existing.id } },
        data: { lineUserId: null, lineDisplay: null },
      });
      await tx.customer.update({
        where: { id: existing.id },
        data: {
          name,
          phone,
          lineUserId,
          lineDisplay: lineDisplay ?? existing.lineDisplay,
          petSpecies: pet.petSpecies,
          petSpeciesOther: pet.petSpecies === 'other' ? pet.petSpeciesOther : null,
          petName: pet.petName,
        },
      });
      await ensureJarExchangeService(tx, existing.id);
    });

    return {
      customerId: existing.id,
      customerCode: existing.customerId,
      lineUserId,
      isNew: false,
    };
  }

  const created = await createLineCustomerRecord({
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
    isNew: true,
  };
}

async function dashboardCustomer(idToken: string) {
  const { lineUserId } = await authenticateLineIdToken(idToken);
  return findCustomerByLineUserId(lineUserId);
}

export async function moreMemberPreorders(idToken: string, after: string) {
  const customer = await dashboardCustomer(idToken);
  if (!customer) throw new Error('請先完成會員註冊。');
  return memberPreorders(customer.id, 'recent', after);
}

export type MemberBalance = {
  storeName: string;
  pointsBalance: number;
  totalPointsBalance: number;
};

export async function getLineMemberDashboard(idToken: string, onBalance?: (balance: MemberBalance) => void) {
  const timer = previewReadTime('profile');
  const customer = await dashboardCustomer(idToken);
  if (!customer) {
    return { registered: false as const };
  }

  timer.mark('member');
  // Start the bound-store check as soon as the profile is confirmed. It does
  // not depend on order history, serials or points, which can take longer.
  const identity = prisma.customer.findUnique({
    where: { id: customer.id },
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
  }).then(full => {
    if (!full) throw new Error('目前無法讀取會員資料，請稍後再試。');
    if (full.storeId !== customer.storeId || full.signupStore !== customer.signupStore) {
      throw new Error('合作店家資料已更新，請重新查詢。');
    }
    return full;
  });
  const profile = identity.then(async full => {
    const storeId = full.storeId?.trim() || full.signupStore?.trim() || null;
    const hasStoreBinding = Boolean(full.storeId || full.signupStore || full.storeName?.trim());
    const storeReferenceOnly = hasStoreBinding && !storeId;
    const [storeUnavailable, storeName] = await Promise.all([
      hasStoreBinding && (storeReferenceOnly || unavailableBoundStore(full)),
      full.storeName ?? (storeId ? resolvePartnerStoreLabel(storeId) : null),
    ]);
    return { full, storeName, hasStoreBinding, storeReferenceOnly, storeUnavailable };
  });
  // Only surface verified balances. No second balance lookup and no order,
  // voucher or serial history on the critical path to the points card.
  const balances = Promise.all([identity, readLineDashboardStats(customer)]).then(([full, stats]) => {
    const store = full.storeId?.trim();
    const signup = full.signupStore?.trim();
    if (onBalance && full.storeName?.trim() && (store || signup) && (!store || !signup || store === signup)) {
      onBalance({ storeName: full.storeName, pointsBalance: stats.storePointsBalance, totalPointsBalance: stats.pointsBalance });
    }
    return stats;
  });
  const [details, stats, recentCodes, recentPreorders, coupons] = await Promise.all([
    profile,
    balances,
    prisma.jarCode.findMany({
      where: { redeemedByCustomerId: customer.id, status: 'used' },
      orderBy: { redeemedAt: 'desc' },
      take: 5,
      select: { code: true, redeemedAt: true },
    }),
    memberPreorders(customer.id, 'recent'),
    listCouponsForCustomer(customer.id, { readOnly: true }),
  ]);

  const { full, storeName, hasStoreBinding, storeReferenceOnly, storeUnavailable } = details;
  const rewardProgress = memberRewardProgress(stats.storePointsBalance);
  timer.finish();

  return {
    registered: true as const,
    name: full.name,
    customerCode: full.customerId,
    petName: full.petName,
    petSpeciesLabel: resolvePetSpeciesLabel(full.petSpecies, full.petSpeciesOther),
    petAgeYears: full.petAgeYears,
    petBirthday: full.petBirthday?.toISOString().slice(0, 10) ?? null,
    phone: full.phone,
    storeName,
    hasStoreBinding,
    storeReferenceOnly,
    storeUnavailable,
    pointsBalance: stats.storePointsBalance,
    totalPointsBalance: stats.pointsBalance,
    jarsDeposited: stats.jarsDeposited,
    rewardsRedeemed: stats.rewardsRedeemed,
    rewardProgress,
    recentCodes: recentCodes.map((row) => ({
      code: row.code,
      redeemedAt: row.redeemedAt?.toISOString() ?? null,
    })),
    recentPreorders: recentPreorders.orders,
    morePreorders: recentPreorders.more,
    availableCoupons: coupons.available.map((coupon) => ({
      couponCode: coupon.couponCode,
      discountAmount: coupon.discountAmount,
      storeName: coupon.storeName,
      expiresAt: coupon.expiresAt.toISOString(),
    })),
  };
}
