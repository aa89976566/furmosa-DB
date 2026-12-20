import { prisma } from '@/lib/prisma';
import { generateCouponCode } from '@/lib/jar-exchange/codes';
import { appendLinkedPointsLedger, InsufficientPointsError } from '@/lib/jar-exchange/points';
import { resolveMemberPointsStore } from '@/lib/jar-exchange/store-points';
import { ensureJarExchangeService } from '@/lib/jar-exchange/services';
import { couponRevision, redeemGroomingCouponForCustomer } from '@/lib/coupons/service';
import { isGroomingCouponReward } from '@/lib/coupons/store-discount';

import type { Prisma, RewardCatalog } from '@prisma/client';

const pad = (n: number, w = 3) => String(n).padStart(w, '0');

async function nextRedemptionCode(tx: Prisma.TransactionClient) {
  const last = await tx.rewardRedemption.findFirst({
    orderBy: { redemptionCode: 'desc' },
    select: { redemptionCode: true },
  });
  const n = last ? parseInt(last.redemptionCode.replace('JAR-RED-', ''), 10) : 0;
  return `JAR-RED-${pad(n + 1)}`;
}

async function nextCostCode(tx: Prisma.TransactionClient) {
  const last = await tx.marketingCostRecord.findFirst({
    orderBy: { costCode: 'desc' },
    select: { costCode: true },
  });
  const n = last ? parseInt(last.costCode.replace('MKT-COST-', ''), 10) : 0;
  return `MKT-COST-${pad(n + 1)}`;
}

export type RedeemRewardResult =
  | {
      ok: true;
      redemptionCode: string;
      couponCode: string;
      pointsSpent: number;
      balanceAfter: number;
      internalCost: number;
    }
  | { ok: false; error: string; status: number };

export { isGroomingCouponReward };

export const STALE_REWARD = '這次確認已失效，請重新選擇獎勵並確認最新點數。';

// The index is for display only. Bind the actual offer and store to the ledger revision.
export function rewardRevision(
  reward: Pick<RewardCatalog, 'id' | 'updatedAt' | 'rewardName' | 'rewardType' | 'pointsRequired' | 'couponFaceValue' | 'partnerMerchantId'>,
  customer: { storeId: string | null; signupStore: string | null; storeName: string | null },
  ledgerId: string,
) {
  return couponRevision(JSON.stringify([
    customer.storeId ?? customer.signupStore, customer.storeName, reward.id, reward.updatedAt,
    reward.rewardName, reward.rewardType, reward.pointsRequired, reward.couponFaceValue, reward.partnerMerchantId,
  ]), ledgerId);
}

export async function redeemRewardForCustomer(
  customerId: string,
  rewardId: string,
  createdByUserId?: string | null,
  expectedRewardRevision?: string,
): Promise<RedeemRewardResult> {
  const reward = await prisma.rewardCatalog.findUnique({ where: { id: rewardId } });
  if (!reward || reward.activeStatus !== 'active') {
    return { ok: false, error: '獎勵不存在或已停用', status: 404 };
  }
  if (!Number.isSafeInteger(reward.pointsRequired) || reward.pointsRequired < 1) {
    return { ok: false, error: '獎勵點數設定有誤，這次沒有扣點。', status: 422 };
  }

  const now = new Date();
  if (reward.startAt && reward.startAt > now) {
    return { ok: false, error: '獎勵尚未開始', status: 400 };
  }
  if (reward.endAt && reward.endAt < now) {
    return { ok: false, error: '獎勵已過期', status: 400 };
  }

  // 舊獎勵目錄曾直接產生一組 RewardRedemption 券碼，但 POS 正式核銷只認
  // GroomingCoupon。店家折價券一律走同一服務，才能正確套用會員綁定店家、
  // NT$200 新券面額、30 天效期與 POS 防重複核銷。
  if (isGroomingCouponReward(reward)) {
    // A generic LINE award may have changed type since confirmation. Store coupons
    // use the separate, version-checked coupon path in the postback handler.
    if (expectedRewardRevision !== undefined) return { ok: false, error: STALE_REWARD, status: 409 };
    const result = await redeemGroomingCouponForCustomer(customerId);
    if (!result.ok) {
      return { ok: false, error: result.error, status: 409 };
    }
    return {
      ok: true,
      redemptionCode: result.coupon.id,
      couponCode: result.coupon.couponCode,
      pointsSpent: result.pointsSpent,
      balanceAfter: result.balanceAfter,
      internalCost: result.coupon.discountAmount,
    };
  }

  try {
    const result = await prisma.$transaction(async (tx) => {
      // 固定本次支出的店家，再進入與序號及店家券共用的點數鎖。
      await tx.$queryRaw`SELECT id FROM "Customer" WHERE id = ${customerId} FOR NO KEY UPDATE`;
      const binding = await resolveMemberPointsStore(tx, customerId, reward.partnerMerchantId);
      if (!binding) throw new JarExchangeError('請確認會員綁定店家與獎勵適用店家一致。這次沒有扣點。', 422);

      const { source, storeBalanceAfter } = await appendLinkedPointsLedger(tx, {
        customerId,
        storeKey: binding.storeKey,
        sourceType: 'reward_redemption',
        pointsChange: -reward.pointsRequired,
        createdByUserId,
      }, async latest => {
        if (expectedRewardRevision !== undefined) {
          if (!latest || rewardRevision(reward, binding.member, latest.id) !== expectedRewardRevision) {
            throw new JarExchangeError(STALE_REWARD, 409);
          }
        }
        await ensureJarExchangeService(tx, customerId);
        const redemptionCode = await nextRedemptionCode(tx);
        const couponCode = generateCouponCode();
        const redemption = await tx.rewardRedemption.create({
          data: {
            redemptionCode,
            customerId,
            rewardId: reward.id,
            pointsSpent: reward.pointsRequired,
            couponCode,
            couponStatus: 'issued',
            partnerMerchantId: reward.partnerMerchantId,
            costBookedStatus: 'booked',
          },
        });
        return { sourceRefId: redemption.id, note: `兌換：${reward.rewardName}`, redemptionCode, couponCode };
      });

      const costCode = await nextCostCode(tx);
      await tx.marketingCostRecord.create({
        data: {
          costCode,
          redemptionId: source.sourceRefId,
          customerId,
          amount: reward.internalCost,
          costCategory: 'jar_return_program',
          paymentStatus: 'accrued',
          note: `換罐計畫店家折價券成本 · ${reward.rewardName}`,
        },
      });

      return {
        redemptionCode: source.redemptionCode,
        couponCode: source.couponCode,
        pointsSpent: reward.pointsRequired,
        balanceAfter: storeBalanceAfter,
        internalCost: reward.internalCost,
      };
    });

    return { ok: true, ...result };
  } catch (e) {
    if (e instanceof InsufficientPointsError) return { ok: false, error: '點數不足', status: 409 };
    if (e instanceof JarExchangeError) {
      return { ok: false, error: e.message, status: e.status };
    }
    throw e;
  }
}

class JarExchangeError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
    this.name = 'JarExchangeError';
  }
}
