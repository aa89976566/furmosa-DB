import { cache } from 'react';
import { notFound } from 'next/navigation';
import { getMerchantIndustry } from '@/lib/merchant-industry-persist';
import { getMerchantTypes } from '@/lib/merchant-types-persist';
import type { MerchantType } from '@/lib/merchant-types';
import { prisma } from '@/lib/prisma';
import { HQ_READ_BUSY, readHqPage } from '@/lib/hq-read-load';

export type MerchantShell = {
  id: string;
  name: string;
  merchantId: string;
  type: string;
  industry: string | null;
  types: MerchantType[];
  shipmentsInTransit: number;
  draftSettlements: number;
};

// React scopes this lookup to the current render and keys it by store ID.
export const getMerchantIdentity = cache((id: string) => readHqPage(() =>
  prisma.merchant.findUnique({
    where: { id },
    select: { id: true, name: true, merchantId: true, type: true },
  }),
));

export const getMerchantShell = cache(async (id: string): Promise<MerchantShell | typeof HQ_READ_BUSY> => {
  const merchantRow = await getMerchantIdentity(id);
  if (merchantRow === HQ_READ_BUSY) return HQ_READ_BUSY;
  if (!merchantRow) notFound();

  const [industry, types] = await Promise.all([
    readHqPage(() => getMerchantIndustry(prisma, id)),
    readHqPage(() => getMerchantTypes(prisma, id, merchantRow.type)),
  ]);
  if (industry === HQ_READ_BUSY || types === HQ_READ_BUSY) return HQ_READ_BUSY;
  const [shipmentsInTransit, draftSettlements] = await Promise.all([
    readHqPage(() => prisma.shipment.count({
      where: { merchantId: id, status: { in: ['pending', 'packed', 'shipped'] } },
    })),
    readHqPage(() => prisma.settlement.count({
      where: { merchantId: id, status: { in: ['draft', 'reviewing'] } },
    })),
  ]);
  if (shipmentsInTransit === HQ_READ_BUSY || draftSettlements === HQ_READ_BUSY) return HQ_READ_BUSY;

  return {
    id: merchantRow.id,
    name: merchantRow.name,
    merchantId: merchantRow.merchantId,
    type: merchantRow.type,
    industry,
    types,
    shipmentsInTransit,
    draftSettlements,
  };
});
