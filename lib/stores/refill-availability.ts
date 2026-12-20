import { merchantCommercialModesAt, type MerchantCommercialModuleRow } from '@/lib/orders/merchant-commercial-access';

/** 舊換罐店沿用已啟用的門市主檔。設定過任何商業模組後，與 HQ 共用換罐資格判斷。 */
export function refillPeriodIsOpen(periods: MerchantCommercialModuleRow[], now = new Date()) {
  return periods.length === 0 || merchantCommercialModesAt(periods, [], now).includes('jar_exchange');
}
