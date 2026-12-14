import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { formatCustomerId, maxCustomerIdSeq, CUSTOMER_ID_EXAMPLE } from '@/lib/customers/customer-id-format';

export async function nextCustomerId(db: Pick<Prisma.TransactionClient, 'customer'> = prisma): Promise<string> {
  const rows = await db.customer.findMany({ select: { customerId: true } });
  const next = maxCustomerIdSeq(rows.map((r) => r.customerId)) + 1;
  return formatCustomerId(next);
}
export { formatCustomerId, maxCustomerIdSeq, CUSTOMER_ID_EXAMPLE };
