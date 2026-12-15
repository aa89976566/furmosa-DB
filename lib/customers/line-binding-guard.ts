import type { Prisma } from '@prisma/client';

type LineBindingTx = Pick<Prisma.TransactionClient, 'customer'>;

export class CustomerLineBindingConflictError extends Error {
  constructor() {
    super('此 LINE 帳號已綁定其他會員，請先完成本人驗證與人工換綁流程');
    this.name = 'CustomerLineBindingConflictError';
  }
}

export class CustomerLineRebindingRequiresVerificationError extends Error {
  constructor() {
    super('HQ 不可直接新增、解除或更換 LINE 綁定；請先完成本人驗證與專用換綁流程');
    this.name = 'CustomerLineRebindingRequiresVerificationError';
  }
}

export async function assertCustomerLineBindingAvailable(
  tx: LineBindingTx,
  customerId: string,
  lineUserId: string | null,
): Promise<void> {
  const current = await tx.customer.findUnique({
    where: { id: customerId },
    select: { lineUserId: true },
  });
  if (!current) throw new Error('找不到客戶');
  if (current.lineUserId !== lineUserId) {
    throw new CustomerLineRebindingRequiresVerificationError();
  }
  if (!lineUserId) return;

  const conflict = await tx.customer.findFirst({
    where: { lineUserId, id: { not: customerId } },
    select: { id: true },
  });
  if (conflict) throw new CustomerLineBindingConflictError();
}

export async function assertNewCustomerLineBindingAvailable(
  tx: LineBindingTx,
  lineUserId: string | null,
): Promise<void> {
  if (!lineUserId) return;

  const conflict = await tx.customer.findFirst({
    where: { lineUserId },
    select: { id: true },
  });
  if (conflict) throw new CustomerLineBindingConflictError();
}

export function mapCustomerLineBindingWriteError(error: unknown): Error {
  if (
    error instanceof CustomerLineBindingConflictError
    || error instanceof CustomerLineRebindingRequiresVerificationError
  ) return error;
  if (error instanceof Error && !('code' in error)) return error;

  const code = typeof error === 'object' && error !== null && 'code' in error
    ? (error as { code?: unknown }).code
    : null;

  if (code === 'P2034') {
    return new Error('LINE 綁定狀態同時變更，資料未更新；請重新載入後再試');
  }
  if (code === 'P2002') return new CustomerLineBindingConflictError();
  return error instanceof Error ? error : new Error('會員資料更新失敗');
}
