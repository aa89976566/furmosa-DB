import { prisma } from '@/lib/prisma';
import { isValidJarCodeFormat, normalizeJarCode } from '@/lib/jar-exchange/codes';
import { appendPointsLedger } from '@/lib/jar-exchange/points';
import { ensureJarExchangeService } from '@/lib/jar-exchange/services';
import { recordJarExchangeSaleOnRedeem } from '@/lib/jar-exchange/revenue';
import { resolveCustomerJarMerchantId } from '@/lib/jar-exchange/customer-store-attribution';
import {
  MissingJarMerchantAttributionError,
  resolveJarCodeMerchantId,
} from '@/lib/jar-exchange/merchant-attribution';
import { runAfterReply } from '@/lib/line/defer';
import { revalidatePath } from 'next/cache';
import type { JarCode } from '@prisma/client';

export type RedeemJarCodeResult =
  | {
      ok: true;
      pointsEarned: number;
      balanceAfter: number;
      code: string;
      ledgerId: string;
    }
  | { ok: false; error: string; status: number; alreadyCredited?: boolean };

export async function hasJarCredit(
  db: Pick<typeof prisma, 'memberPointsLedger'>, customerId: string, jarId: string,
) {
  return Boolean(await db.memberPointsLedger.findFirst({
    where: { customerId, sourceType: 'jar_code_redeem', sourceRefId: jarId, pointsChange: 1 },
    select: { id: true },
  }));
}

async function usedJarResult(
  db: Pick<typeof prisma, 'memberPointsLedger'>,
  row: Pick<JarCode, 'id' | 'redeemedByCustomerId' | 'returnedMerchantId' | 'issuedMerchantId' | 'pointValue'>,
  customerId: string,
  merchantId: string | null,
): Promise<Extract<RedeemJarCodeResult, { ok: false }>> {
  // Only a matching store, owner and existing credit may reveal a personal balance.
  const credited = !!merchantId && row.redeemedByCustomerId === customerId &&
    row.returnedMerchantId === merchantId &&
    (row.issuedMerchantId === null || row.issuedMerchantId === merchantId) &&
    row.pointValue === 1 && await hasJarCredit(db, customerId, row.id);
  return { ok: false, error: '序號已使用', status: 409, ...(credited && { alreadyCredited: true }) };
}

export function canCustomerRedeemJar(
  jar: { status: string; redeemedByCustomerId: string | null },
  customerId: string,
): boolean {
  return (
    (jar.status === 'unused' && jar.redeemedByCustomerId == null) ||
    (jar.status === 'issued' && jar.redeemedByCustomerId === customerId)
  );
}

export async function redeemJarCode(
  customerId: string,
  codeRaw: string,
  scope?: { refillOrderId: string },
): Promise<RedeemJarCodeResult> {
  const code = normalizeJarCode(codeRaw);
  if (!code) return { ok: false, error: '請輸入序號', status: 400 };
  if (!isValidJarCodeFormat(code)) {
    return { ok: false, error: '序號須為 8 位數字', status: 400 };
  }

  // Read-only shortcut for an already spent code. Claims and receipt-scoped
  // requests always re-check eligibility inside the existing transaction.
  const [customer, spent] = await Promise.all([
    prisma.customer.findUnique({
      where: { id: customerId },
      select: { id: true, storeId: true, signupStore: true, storeName: true },
    }),
    scope ? null : prisma.jarCode.findUnique({
      where: { code, status: 'used' },
      select: { id: true, status: true, redeemedByCustomerId: true, returnedMerchantId: true,
        issuedMerchantId: true, pointValue: true },
    }),
  ]);
  if (!customer) return { ok: false, error: '找不到會員', status: 404 };

  // POS 僅能看到會員已綁定合作店的交易。對應不唯一時不猜，避免跨店洩漏。
  const attributedMerchantId = await resolveCustomerJarMerchantId(customer).catch((err) => {
    console.error('[jar-exchange/redeem] store attribution failed', { customerId, err });
    return null;
  });

  if (spent?.status === 'used') return usedJarResult(prisma, spent, customerId, attributedMerchantId);

  try {
    // 交易只保留不可分割的核銷與點數帳本；建立換罐營收單另行處理，
    // 避免額外查詢使序號已鎖定的交易逾時、導致會員完全收不到結果。
    const result = await prisma.$transaction(
      async (tx) => {
        const row = await tx.jarCode.findUnique({ where: { code } });
        if (scope) {
          // A receipt can claim only the exact jar handed to this member by their store.
          const pickup = attributedMerchantId && await tx.refillOrder.findUnique({
            where: { id: scope.refillOrderId },
            select: { customerId: true, merchantId: true, status: true, paidAt: true, newContainerSerial: true },
          });
          if (!pickup || pickup.customerId !== customerId || pickup.merchantId !== attributedMerchantId ||
              pickup.status !== 'completed' || !pickup.paidAt || pickup.newContainerSerial !== code ||
              !row || row.redeemedByCustomerId !== customerId || row.issuedMerchantId !== attributedMerchantId ||
              row.pointValue !== 1 || !['issued', 'used'].includes(row.status)) {
            throw new JarExchangeError('請確認是這筆預購的新罐序號。', 400);
          }
          if (await hasJarCredit(tx, customerId, row.id)) {
            throw new JarExchangeError('這個序號已集點，不會重複加點。', 409, true);
          }
        }
        if (!row) throw new JarExchangeError('序號不存在', 404);
        if (row.status === 'used') {
          const previous = await usedJarResult(tx, row, customerId, scope ? null : attributedMerchantId);
          throw new JarExchangeError(previous.error, previous.status, previous.alreadyCredited);
        }
        if (row.status === 'expired') throw new JarExchangeError('序號已過期', 409);
        if (!canCustomerRedeemJar(row, customerId)) {
          throw new JarExchangeError('這個序號目前不能登錄', 409);
        }

        const resolvedMerchantId = resolveJarCodeMerchantId(
          row.issuedMerchantId,
          attributedMerchantId,
        );

        const claimed = await tx.jarCode.updateMany({
          where: {
            id: row.id,
            ...(scope && { status: 'issued', issuedMerchantId: attributedMerchantId, redeemedByCustomerId: customerId, pointValue: 1 }),
            OR: [
              { status: 'unused', redeemedByCustomerId: null },
              { status: 'issued', redeemedByCustomerId: customerId },
            ],
          },
          data: {
            status: 'used',
            redeemedByCustomerId: customerId,
            redeemedAt: new Date(),
            returnedMerchantId: resolvedMerchantId,
          },
        });
        if (claimed.count === 0) {
          if (scope && await hasJarCredit(tx, customerId, row.id)) {
            throw new JarExchangeError('這個序號已集點，不會重複加點。', 409, true);
          }
          throw new JarExchangeError('序號已使用', 409);
        }

        await ensureJarExchangeService(tx, customerId);

        const ledger = await appendPointsLedger(tx, {
          customerId,
          sourceType: 'jar_code_redeem',
          sourceRefId: row.id,
          pointsChange: row.pointValue,
          note: `序號 ${code}`,
        });

        return {
          pointsEarned: row.pointValue,
          balanceAfter: ledger.balanceAfter,
          code,
          ledgerId: ledger.id,
          jarCodeId: row.id,
          resolvedMerchantId,
        };
      },
      { maxWait: 10_000, timeout: 15_000 },
    );

    // 營收單是可由換罐序號冪等補建的衍生紀錄，不能阻塞會員收到核銷結果。
    // recordJarExchangeSaleOnRedeem 已以序號檢查既有單，重送不會重複入帳。
    runAfterReply(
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
      return { ok: false, error: e.message, status: e.status, ...(e.alreadyCredited && { alreadyCredited: true }) };
    }
    if (e instanceof MissingJarMerchantAttributionError) {
      return { ok: false, error: e.message, status: 409 };
    }
    throw e;
  }
}

class JarExchangeError extends Error {
  constructor(
    message: string,
    public status: number,
    public alreadyCredited = false,
  ) {
    super(message);
    this.name = 'JarExchangeError';
  }
}
