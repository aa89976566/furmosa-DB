import type { Prisma } from '@prisma/client';

export const bindingNotice = '請由會員本人完成 LINE 驗證，無法在此變更綁定。';

export function rejectLineBinding(input: { lineUserId?: string | null }) {
  if (input.lineUserId != null) throw new Error(bindingNotice);
}

// Only a negative match can allow creation. Never return an existing customer's
// identifiers or treat a matching phone as permission to read or attach a record.
export async function assertNewLineSignup(
  tx: Pick<Prisma.TransactionClient, '$queryRaw'>, uid: string, phone: string | null,
) {
  if (!uid.trim() || uid !== uid.trim()) throw new Error(bindingNotice);
  const digits = phone?.replace(/[^0-9]/g, '') ?? '';
  if (phone && (!/^[+0-9 ().-]+$/.test(phone) || !/^[0-9]{8,15}$/.test(digits))) {
    throw new Error(bindingNotice);
  }
  const local = digits.replace(/^8860?(9[0-9]{8})$/, '0$1');
  const international = /^09[0-9]{8}$/.test(local) ? '886' + local.slice(1) : local;
  const withTrunk = international === local ? local : '886' + local;
  const rows = await tx.$queryRaw<{ conflict: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM "Customer"
      WHERE btrim("lineUserId") = ${uid}
         OR (${local} <> '' AND regexp_replace("phone", '[^0-9]', '', 'g') IN (${local}, ${international}, ${withTrunk}))
    ) AS conflict
  `;
  if (rows.length !== 1 || rows[0].conflict !== false) throw new Error(bindingNotice);
}
