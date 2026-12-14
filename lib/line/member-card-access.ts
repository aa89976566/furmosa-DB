import type { Prisma, PrismaClient } from '@prisma/client';
import { currentOwnerWhere } from './current-owner';

// The caller supplies the verified LINE subject and the initial unique member ID.
// Do not use the transaction snapshot for the final check: a rebind may have
// committed while fetching history, store labels or reward options.
export async function readOwnedCard<T, R>(
  db: PrismaClient,
  id: string,
  lineUserId: string,
  read: (tx: Prisma.TransactionClient, owner: { id: string; lineUserId: string }) => Promise<T>,
  prepare: (snapshot: T) => Promise<R>,
): Promise<R> {
  const snapshot = await db.$transaction(async tx => {
    const owner = await currentOwnerWhere(tx, id, lineUserId);
    if (!owner) throw new Error('會員關聯已變更，請重新登入');
    return read(tx, owner);
  }, { isolationLevel: 'RepeatableRead' });
  const result = await prepare(snapshot);
  if (!await currentOwnerWhere(db, id, lineUserId)) {
    throw new Error('會員關聯已變更，請重新登入');
  }
  return result;
}
