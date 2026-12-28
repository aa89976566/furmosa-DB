import { prisma } from '@/lib/prisma';
import { isValidJarCodeFormat, normalizeJarCode } from '@/lib/jar-exchange/codes';
import { appendPointsLedger } from '@/lib/jar-exchange/points';
import { ensureJarExchangeService } from '@/lib/jar-exchange/services';
import { recordJarExchangeSaleOnRedeem } from '@/lib/jar-exchange/revenue';
import { inspectJarCredit, readJarMember } from '@/lib/jar-exchange/serial-credit';
import { runAfterReply } from '@/lib/line/defer';
import { revalidatePath } from 'next/cache';

export type RedeemJarCodeResult =
  | {
      ok: true;
      pointsEarned: number;
      balanceAfter: number;
      totalBalanceAfter?: number;
      code: string;
      ledgerId: string;
    }
  | { ok: false; error: string; status: number; alreadyCredited?: boolean };

const review = '這罐的集點紀錄需要確認，請聯絡匠寵。';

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
  reply?: { includeTotalBalance: true },
): Promise<RedeemJarCodeResult> {
  const code = normalizeJarCode(codeRaw);
  if (!code) return { ok: false, error: '請輸入序號', status: 400 };
  if (!isValidJarCodeFormat(code)) {
    return { ok: false, error: '序號須為 8 位數字', status: 400 };
  }

  // A verified, spent code needs no write transaction. Never report a
  // personal balance just because the jar is marked used.
  if (!scope) {
    const spent = await prisma.jarCode.findUnique({ where: { code, status: 'used' } });
    if (spent?.status === 'used') {
      const member = await readJarMember(prisma, customerId);
      const credited = member?.merchantId && await inspectJarCredit(
        prisma, spent, customerId, member.merchantId,
      ) === 'credited';
      return { ok: false, error: '序號已使用', status: 409, ...(credited && { alreadyCredited: true }) };
    }
  }

  try {
    const result = await prisma.$transaction(
      async (tx) => {
        // POS writes the jar and its order in one transaction. Read the
        // linkage after its jar lock, even when the caller supplied no order.
        await tx.$queryRaw`SELECT id FROM "jar_codes" WHERE code = ${code} FOR UPDATE`;
        const row = await tx.jarCode.findUnique({ where: { code } });
        if (!row) {
          if (scope) throw new JarExchangeError('請確認是這筆預購的新罐序號。', 400);
          throw new JarExchangeError('序號不存在', 404);
        }
        await tx.$queryRaw`SELECT id FROM "Customer" WHERE id = ${customerId} FOR NO KEY UPDATE`;
        const member = await readJarMember(tx, customerId);
        if (!member) throw new JarExchangeError('找不到會員', 404);
        const resolvedMerchantId = member.merchantId;
        if (!resolvedMerchantId) {
          throw new JarExchangeError(member.hasBinding ? review : '請先補上合作店家，再輸入序號。', 409);
        }
        if (row.status === 'expired') throw new JarExchangeError('序號已過期', 409);
        const decision = await inspectJarCredit(tx, row, customerId, resolvedMerchantId, scope);
        if (decision === 'credited') {
          throw new JarExchangeError('這個序號已集點，不會重複加點。', 409, true);
        }
        if (decision === 'mismatch') {
          throw new JarExchangeError(scope ? '請確認是這筆預購的新罐序號。' : '這個序號目前不能登錄。', 400);
        }
        if (decision === 'review' || !canCustomerRedeemJar(row, customerId)) {
          throw new JarExchangeError(review, 409);
        }
        const claimed = await tx.jarCode.updateMany({
          where: {
            id: row.id, pointValue: row.pointValue, issuedMerchantId: row.issuedMerchantId,
            status: decision === 'preorder' ? 'issued' : 'unused',
            redeemedByCustomerId: decision === 'preorder' ? customerId : null,
          },
          data: {
            status: 'used',
            redeemedByCustomerId: customerId,
            redeemedAt: new Date(),
            returnedMerchantId: resolvedMerchantId,
          },
        });
        if (claimed.count !== 1) throw new JarExchangeError('序號已使用', 409);

        await ensureJarExchangeService(tx, customerId);

        const ledger = await appendPointsLedger(tx, {
          customerId,
          storeKey: resolvedMerchantId,
          sourceType: 'jar_code_redeem',
          sourceRefId: row.id,
          pointsChange: row.pointValue,
          note: `序號 ${code}`,
        });

        return {
          pointsEarned: row.pointValue,
          balanceAfter: ledger.storeBalanceAfter,
          totalBalanceAfter: ledger.balanceAfter,
          code,
          ledgerId: ledger.id,
          jarCodeId: row.id,
          resolvedMerchantId,
          counterSale: decision === 'counter',
        };
      },
      { maxWait: 10_000, timeout: 15_000 },
    );

    // 營收單是可由換罐序號冪等補建的衍生紀錄，不能阻塞會員收到核銷結果。
    // recordJarExchangeSaleOnRedeem 已以序號檢查既有單，重送不會重複入帳。
    if (result.counterSale) runAfterReply(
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
      ...(reply?.includeTotalBalance && { totalBalanceAfter: result.totalBalanceAfter }),
      code: result.code,
      ledgerId: result.ledgerId,
    };
  } catch (e) {
    if (e instanceof JarExchangeError) {
      return { ok: false, error: e.message, status: e.status, ...(e.alreadyCredited && { alreadyCredited: true }) };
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
