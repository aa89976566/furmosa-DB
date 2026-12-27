import { unitPriceForTierSale, pickDefaultTier, tierSpecLabel, type MerchantProductTierOption } from '@/lib/merchant-product-tier';
import type { MerchantProductTierStock } from '@/lib/merchant-product-tier-stocks';

export type MerchantTierSaleQuote = {
  tierId: string;
  label: string;
  unitPrice: number | null;
  commissionPerUnit: number | null;
  companyRevenuePerUnit: number | null;
};

type Rule = { suggestedPrice: number; commissionMode: string; commissionValue: number };

/** Read-only HQ quote: use the same tier price as the POS and HQ sale action.
 * An unconfigured rule or unknown stock tier is not a confirmed consignment quote.
 */
export function merchantTierSaleQuotes(
  tiers: MerchantProductTierOption[],
  stocks: MerchantProductTierStock[],
  rule: Rule | null,
): MerchantTierSaleQuote[] {
  return stocks.map((stock) => {
    const defaultTier = stock.tierId === '' ? pickDefaultTier(tiers) : null;
    const label = defaultTier
      ? [stock.label, `預設 ${tierSpecLabel(defaultTier) ?? '規格'}`].join(' · ')
      : stock.label;
    const empty = { tierId: stock.tierId, label, unitPrice: null, commissionPerUnit: null, companyRevenuePerUnit: null };
    if (!rule || (stock.tierId !== '' && !tiers.some(t => t.id === stock.tierId))) return empty;
    const unitPrice = unitPriceForTierSale(tiers, stock.tierId, {
      suggestedPrice: rule.suggestedPrice,
      hasMerchantRule: true,
    });
    if (!Number.isFinite(unitPrice) || unitPrice < 0 || !Number.isFinite(rule.commissionValue)) return empty;
    if (rule.commissionMode !== 'percent' && rule.commissionMode !== 'amount') return empty;
    const commissionPerUnit = rule.commissionMode === 'percent'
      ? unitPrice * rule.commissionValue / 100
      : rule.commissionValue;
    return {
      tierId: stock.tierId, label, unitPrice, commissionPerUnit,
      companyRevenuePerUnit: unitPrice - commissionPerUnit,
    };
  });
}
