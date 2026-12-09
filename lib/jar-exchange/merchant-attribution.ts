/**
 * 店家專用序號代表本次換罐交易的店家；會員店家只供未指定店家的舊序號相容使用。
 * 這裡只決定本次交易歸屬，不會修改會員 CRM 的店家資料。
 * 若序號與會員都沒有店家，必須停止核銷，避免產生 HQ／POS 無法對帳的孤兒點數。
 */
export function resolveJarCodeMerchantId(
  issuedMerchantId: string | null,
  customerMerchantId: string | null,
): string {
  const merchantId = issuedMerchantId ?? customerMerchantId;
  if (!merchantId) {
    throw new MissingJarMerchantAttributionError();
  }
  return merchantId;
}

export class MissingJarMerchantAttributionError extends Error {
  constructor() {
    super('請先補上合作店家，再輸入序號。');
    this.name = 'MissingJarMerchantAttributionError';
  }
}
