import type { Prisma } from '@prisma/client';

export function buildPosMemberFilter(storeSlug: string, query: string): Prisma.CustomerWhereInput {
  const conditions: Prisma.CustomerWhereInput[] = [{
    OR: [
      { storeId: storeSlug },
      { storeId: null, signupStore: storeSlug },
    ],
  }];
  if (query) {
    conditions.push({
      OR: [
        { customerId: { contains: query, mode: 'insensitive' } },
        { name: { contains: query, mode: 'insensitive' } },
      ],
    });
  }
  return { lineUserId: { not: null }, AND: conditions };
}
