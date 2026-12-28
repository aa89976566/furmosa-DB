import { notFound } from 'next/navigation';
import { createSettlement } from '@/app/(main)/settlements/actions';
import { MerchantSettlementSection } from '../merchant-settlement-section';
import { loadMerchantSettlementPageData } from '@/lib/merchant-settlement-page';

export const dynamic = 'force-dynamic';

export default async function MerchantSettlementPage(
  props: {
    params: Promise<{ id: string }>;
    searchParams?: Promise<{
      settle_from?: string;
      settle_to?: string;
      settle_shipping?: string;
      settle_reward?: string;
    }>;
  }
) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const data = await loadMerchantSettlementPageData(params.id, searchParams);
  if (!data) notFound();

  return (
    <div className="space-y-6 p-6">
      <MerchantSettlementSection
        merchantId={data.merchant.id}
        merchantName={data.merchant.name}
        defaultFrom={data.defaultFrom}
        defaultTo={data.defaultTo}
        currentFrom={data.currentFrom}
        currentTo={data.currentTo}
        shippingFee={data.shippingFee}
        rewardPayout={data.rewardPayout}
        preview={data.preview}
        pastSettlements={data.pastSettlements}
        createSettlementAction={createSettlement}
        hasPreviewQuery={data.hasPreviewQuery}
      />
    </div>
  );
}
