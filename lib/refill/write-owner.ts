import { RefillError } from './errors';

// Use only inside the same Serializable transaction as the protected operation.
// The small interface allows offline tests without loading a database client.
type Query = {
  $queryRaw<T>(strings: TemplateStringsArray, ...values: unknown[]): Promise<T>;
};

export async function lockRefillOwner(
  tx: Query, customerId: string, lineUserId: string,
): Promise<void> {
  const denied = () => new RefillError('會員關聯已變更，請重新登入 LINE', 'LINE_BINDING_CHANGED', 401);
  if (![customerId, lineUserId].every(v => typeof v === 'string' && v && v === v.trim())) {
    throw denied();
  }
  // The LINE index is not unique. Filtering by customerId here would mask
  // duplicates. Hold a shared row lock against reassignment until commit.
  const owners = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "Customer" WHERE "lineUserId" = ${lineUserId}
    ORDER BY "id" LIMIT 2 FOR SHARE
  `;
  if (owners.length !== 1 || owners[0].id !== customerId) throw denied();
}

// Never retry with an old authority snapshot or expose raw driver errors.
export function rethrowRefillConflict(error: unknown): never {
  if (error && typeof error === 'object' && 'code' in error && error.code === 'P2034') {
    throw new RefillError('資料已變動，請重新開啟訂單再試一次', 'REFILL_RETRY', 409);
  }
  throw error;
}
