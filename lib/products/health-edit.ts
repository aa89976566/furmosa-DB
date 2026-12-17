import { editPurchaseSource } from './purchase-source';

export function healthEdit(form: FormData, notes: string | null, simple: boolean) {
  const entered = String(form.get('url') ?? '').trim();
  const data: { notes?: string; cost?: number; price?: number; vendorId?: string } = {};
  if (entered) data.notes = editPurchaseSource(notes, entered);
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
