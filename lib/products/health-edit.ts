import { purchaseSource, purchaseSourceLinkLine } from './purchase-source';

export function healthEdit(form: FormData, notes: string | null, simple: boolean) {
  const entered = String(form.get('url') ?? '').trim();
  const data: { notes?: string; cost?: number; price?: number; vendorId?: string } = {};
  if (entered) {
    const link = purchaseSource('貨源連結：' + entered).url;
    if (!link || /[\s｜|<>"']/.test(entered) || entered.length > 2048)
      throw new Error('貨源網址格式錯誤');
    data.notes = ['貨源連結：' + link, notes?.replace(purchaseSourceLinkLine, '').trim()]
      .filter(Boolean)
      .join('\n');
  }
  const vendor = String(form.get('vendor') ?? '');
  if (vendor) data.vendorId = vendor;
  for (const key of ['price', 'cost'] as const) {
    const value = String(form.get(key) ?? '').trim();
    if (!value) continue;
    if (!simple || !/^\d{1,8}(\.\d{1,2})?$/.test(value) || Number(value) <= 0)
      throw new Error('請確認商品規格及金額');
    data[key] = Number(value);
  }
  return data;
}
