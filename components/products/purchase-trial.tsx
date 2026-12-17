'use client';

import { useState } from 'react';
import { Input } from '@/components/ui/input';
import { describePurchaseRule, estimatePurchaseGap, purchaseGapUnit, type PurchaseRule } from '@/lib/inventory/purchase-rule';

export function PurchaseTrial({ rule, direct = false }: { rule: PurchaseRule; direct?: boolean }) {
  const [gap, setGap] = useState('');
  const unit = purchaseGapUnit(rule);
  const label = '試算缺口（' + (unit === 'g' ? '克' : unit) + '）';
  const result = /^\d+$/.test(gap) ? estimatePurchaseGap(rule, Number(gap), unit) : null;
  return <div className="flex min-w-0 flex-wrap items-end gap-x-4 gap-y-2 rounded-xl bg-muted/60 p-3 text-sm">
    <label className="min-w-0 flex-1 basis-40 font-semibold">{label}
      <Input aria-label={label} type="text" inputMode="numeric" autoComplete="off"
        className="mt-1 h-11 min-w-0 bg-card text-base font-normal" value={gap}
        placeholder={direct ? '待直寄數量' : '扣除現貨和在途量後'}
        onChange={event => setGap(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter') event.preventDefault(); }} />
    </label>
    <output aria-live="polite" className="min-w-0 flex-[2_1_15rem] py-2 font-semibold tabular-nums">
      {gap ? result?.message ?? '請輸入 0 或正整數' : describePurchaseRule(rule)}
    </output>
    {direct && (result?.surplus ?? 0) > 0 && <p className="basis-full text-amber-900 dark:text-amber-200">
      廠商直寄前，請確認能否拆寄及剩餘商品由誰保管。
    </p>}
  </div>;
}
