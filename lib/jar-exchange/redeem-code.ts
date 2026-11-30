import { prisma } from '@/lib/prisma';
import { isValidJarCodeFormat, normalizeJarCode } from '@/lib/jar-exchange/codes';
import { appendPointsLedger } from '@/lib/jar-exchange/points';
import { ensureJarExchangeService } from '@/lib/jar-exchange/services';
import { findCompletedPaidRefillsBySerial, recordJarExchangeSaleOnRedeem } from '@/lib/jar-exchange/revenue';
import { resolveCustomerJarMerchantId } from '@/lib/jar-exchange/customer-store-attribution';
import { resolveJarCodeMerchantId } from '@/lib/jar-exchange/merchant-attribution';
import { runAfterReply } from '@/lib/line/defer';
import { refillDeliveryRequiresEmptyJar } from '@/lib/refill/constants';
import { revalidatePath } from 'next/cache';

export type RedeemJarCodeResult =
  | {
      ok: true;
      pointsEarned: number;
      balanceAfter: number;
      code: string;
      ledgerId: string;
    }
  | { ok: false; error: string; status: number };

export async function redeemJarCode(
  customerId: string,
  codeRaw: string,
  refillOrderId?: string,
): Promise<RedeemJarCodeResult> {
  const code = normalizeJarCode(codeRaw);
  if (!code) return { ok: false, error: '請輸入序號', status: 400 };
  if (!isValidJarCodeFormat(code)) {
    return { ok: false, error: '序號須為 8 位數字', status: 400 };
  }

  const customer = await prisma.customer.findUnique({
    where: { id: customerId },
    select: { id: true, storeId: true, signupStore: true, storeName: true },
  });
  if (!customer) return { ok: false, error: '找不到會員', status: 404 };

  // POS 僅能看到會員已綁定合作店的交易。對應不唯一時不猜，避免跨店洩漏。
  const attributedMerchantId = await resolveCustomerJarMerchantId(customer).catch((err) => {
    console.error('[jar-exchange/redeem] store attribution failed', { customerId, err });
    return null;
  });

  try {
    // 交易只保留不可分割的核銷與點數帳本；建立換罐營收單另行處理，
    // 避免額外查詢使序號已鎖定的交易逾時、導致會員完全收不到結果。
    const result = await prisma.$transaction(
      async (tx) => {
        const row = await tx.jarCode.findUnique({ where: { code } });
        if (!row) throw new JarExchangeError('序號不存在', 404);
        if (row.status === 'used') throw new JarExchangeError('序號已使用', 409);
        if (row.status === 'expired') throw new JarExchangeError('序號已過期', 409);

        const paidRefills = await findCompletedPaidRefillsBySerial(tx, row.code);
        let [refill] = paidRefills;
        if (paidRefills.length > 1 || (refill && refill.customerId !== customerId)) {
          throw new JarExchangeError('序號無法登錄，請核對後再試或聯絡門市。', 409);
        }

        let orderMerchantId: string | undefined;
        if (refillOrderId) {
          const order = await tx.refillOrder.findFirst({
            where: { id: refillOrderId, customerId, status: 'completed' },
            select: { id: true, merchantId: true, paidAt: true, newContainerSerial: true },
          });
          if (!order) throw new JarExchangeError('找不到可登錄新罐的訂單', 404);
          if (order.newContainerSerial || refill) {
            throw new JarExchangeError('這筆訂單或序號已有登錄紀錄', 409);
          }
          if (!order.paidAt || (row.issuedMerchantId && row.issuedMerchantId !== order.merchantId)) {
            throw new JarExchangeError('序號無法登錄，請核對後再試或聯絡門市。', 409);
          }
          const bound = await tx.refillOrder.updateMany({
            where: { id: order.id, newContainerSerial: null, status: 'completed' },
            data: { newContainerSerial: code },
          });
          if (!bound.count) throw new JarExchangeError('這筆訂單已有登錄紀錄', 409);
          const matches = await findCompletedPaidRefillsBySerial(tx, code);
          if (matches.length !== 1 || matches[0].id !== order.id) {
            throw new JarExchangeError('序號無法登錄，請核對後再試或聯絡門市。', 409);
          }
          [refill] = matches;
          orderMerchantId = order.merchantId;
        } else if (!refill) {
          const unregisteredPickup = await tx.refillOrder.findFirst({
            where: {
              customerId, status: 'completed', paidAt: { not: null }, newContainerSerial: null,
              OR: [{ appointmentId: null }, { pointsAwardedAt: { not: null } }],
            },
            select: { id: true },
          });
          if (unregisteredPickup) {
            throw new JarExchangeError('請從 LINE 的換罐完成通知開啟原單，再點「登錄新罐」。', 409);
          }
        }

        const resolvedMerchantId = orderMerchantId ?? resolveJarCodeMerchantId(
          row.issuedMerchantId,
          attributedMerchantId,
        );

        const claimed = await tx.jarCode.updateMany({
          where: { id: row.id, status: 'unused' },
          data: {
            status: 'used',
            redeemedByCustomerId: customerId,
            redeemedAt: new Date(),
            returnedMerchantId: resolvedMerchantId,
          },
        });
        if (claimed.count === 0) throw new JarExchangeError('序號已使用', 409);

        await ensureJarExchangeService(tx, customerId);

        let pointsEarned = refill ? 0 : row.pointValue;
        if (
          refill?.orderType === 'exchange' &&
          refillDeliveryRequiresEmptyJar(refill) &&
          refill.oldContainerReturnedAt &&
          !refill.pointsAwardedAt
        ) {
          const previousAward = await tx.memberPointsLedger.findFirst({
            where: { customerId, sourceType: 'refill_completed', sourceRefId: refill.id },
            select: { id: true },
          });
          if (!previousAward) {
            const award = await tx.refillOrder.updateMany({
              where: { id: refill.id, pointsAwardedAt: null },
              data: { pointsAwardedAt: new Date() },
            });
            pointsEarned = award.count;
          }
        }
        const awardedRefill = pointsEarned > 0 ? refill : null;
        const ledger = await appendPointsLedger(tx, {
          customerId,
          sourceType: awardedRefill ? 'refill_completed' : 'jar_code_redeem',
          sourceRefId: awardedRefill?.id ?? row.id,
          pointsChange: pointsEarned,
          note: refill ? `序號 ${code}，原單 ${refill.id}` : `序號 ${code}`,
        });

        return {
          pointsEarned,
          balanceAfter: ledger.balanceAfter,
          code,
          ledgerId: ledger.id,
          linkedRefill: Boolean(refill),
          jarCodeId: row.id,
          resolvedMerchantId,
        };
      },
      { maxWait: 10_000, timeout: 15_000 },
    );

    // 營收單是可由換罐序號冪等補建的衍生紀錄，不能阻塞會員收到核銷結果。
    // recordJarExchangeSaleOnRedeem 已以序號檢查既有單，重送不會重複入帳。
    if (!result.linkedRefill) runAfterReply(
      recordJarExchangeSaleOnRedeem(
        customerId,
        result.jarCodeId,
        code,
        prisma,
        result.resolvedMerchantId,
      ).catch((err) => {
        console.error('[jar-exchange/redeem] sale record deferred', {
          codeSuffix: code.slice(-4),
          customerId,
          err,
        });
      }),
    );

    try {
      revalidatePath('/dashboard');
      revalidatePath('/orders');
    } catch {
      // 單元測試／非 request 脈絡沒有 static generation store
    }
    return {
      ok: true,
      pointsEarned: result.pointsEarned,
      balanceAfter: result.balanceAfter,
      code: result.code,
      ledgerId: result.ledgerId,
    };
  } catch (e) {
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
