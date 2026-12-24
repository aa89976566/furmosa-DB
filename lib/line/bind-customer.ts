import { prisma } from '@/lib/prisma';
import { fetchLineUserDisplayName } from '@/lib/line/profile';
import { CUSTOMER_ID_EXAMPLE } from '@/lib/customers/customer-id-format';

function normalizePhone(raw: string): string {
  return raw.replace(/[\s\-()]/g, '');
}

function normalizeBindIdentifier(raw: string): string {
  return raw.trim();
}

export type BindLineCustomerResult =
  | { ok: true; customerName: string; customerCode: string }
  | { ok: false; error: string };

/**
 * 將 LINE User ID（U 開頭）寫入 Customer.lineUserId，供後台對應會員。
 * 同一 LINE 帳號只綁一位客戶；綁定新客戶時會解除其他客戶上的相同 lineUserId。
 */
export async function bindLineUserToCustomer(
  lineUserId: string,
  identifierRaw: string,
  lineDisplayHint?: string | null,
): Promise<BindLineCustomerResult> {
  const identifier = normalizeBindIdentifier(identifierRaw);
  if (!identifier) {
    return { ok: false, error: `請提供會員編號（例：${CUSTOMER_ID_EXAMPLE}）或註冊手機` };
  }

  const phoneNorm = normalizePhone(identifier);
  const customer = await prisma.customer.findFirst({
    where: {
      OR: [
        { customerId: { equals: identifier, mode: 'insensitive' } },
        ...(phoneNorm.length >= 8
          ? [{ phone: { contains: phoneNorm } }, { phone: { equals: phoneNorm } }]
          : []),
      ],
    },
    select: { id: true, name: true, customerId: true, lineUserId: true },
  });

  if (!customer) {
    return { ok: false, error: '找不到此會員，請確認編號或手機是否正確' };
  }

  const display =
    lineDisplayHint?.trim() || (await fetchLineUserDisplayName(lineUserId)) || null;

  await prisma.$transaction(async (tx) => {
    await tx.customer.updateMany({
      where: {
        lineUserId,
        id: { not: customer.id },
      },
      data: { lineUserId: null, lineDisplay: null },
    });

    await tx.customer.update({
      where: { id: customer.id },
      data: {
        lineUserId,
        lineDisplay: display,
      },
    });
  });

  return {
    ok: true,
    customerName: customer.name,
    customerCode: customer.customerId,
  };
}

/** 依既有客戶主鍵綁定 LINE（公開預約／LIFF）；同一 LINE 只綁一人 */
export async function bindCustomerLineUserId(
  customerId: string,
  lineUserId: string,
  lineDisplayHint?: string | null,
) {
  const uid = lineUserId.trim();
  if (!uid.startsWith('U')) {
    throw new Error('LINE User ID 格式不正確');
  }
  const display =
    lineDisplayHint?.trim() || (await fetchLineUserDisplayName(uid)) || null;

  await prisma.$transaction(async (tx) => {
    await tx.customer.updateMany({
      where: { lineUserId: uid, id: { not: customerId } },
      data: { lineUserId: null, lineDisplay: null },
    });
    await tx.customer.update({
      where: { id: customerId },
      data: { lineUserId: uid, lineDisplay: display },
    });
  });
}

export async function findCustomerByLineUserId(lineUserId: string) {
  const uid = lineUserId.trim();
  if (!uid) return null;

  const rows = await prisma.customer.findMany({
    where: { lineUserId: uid },
    take: 2,
    select: {
      id: true,
      name: true,
      customerId: true,
      lineDisplay: true,
      signupStore: true,
      storeId: true,
      storeName: true,
      petName: true,
    },
  });

  // 不把重複關聯當成唯一本人或新訪客，避免下游誤開戶與誤顯示歷史。
  if (rows.length > 1) {
    throw new Error('會員關聯待確認，請聯絡客服');
  }
  return rows[0] ?? null;
}
