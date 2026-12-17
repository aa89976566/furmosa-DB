'use client';

import { useState } from 'react';
import type { PurchaseUnitReference } from '@/lib/inventory/purchase-unit-reference';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { instructions, modeLabel, modes, type SupplyMode, type supplyLinks } from '@/lib/inventory/supply';
import { parsePurchaseRule, purchaseUnits, type PurchaseRule } from '@/lib/inventory/purchase-rule';
import { PurchaseTrial } from './purchase-trial';

type Defaults = {
  mode: SupplyMode; fixed: boolean; hint: string; links: ReturnType<typeof supplyLinks>; rule: PurchaseRule | null;
};
const control = 'mt-1 h-11 w-full min-w-0 rounded-lg border bg-card px-2 text-base font-normal';

function previewRule(values: Record<string, string>) {
  try {
    return parsePurchaseRule({ get: key => values[key] ?? null });
  } catch (e) {
    return e instanceof Error ? e.message : '請確認進貨設定';
  }
}

export function PurchaseFields({ initial, newProduct = false, reference }: { initial?: Defaults; newProduct?: boolean; reference?: PurchaseUnitReference | null }) {
  const [mode, setMode] = useState(initial?.mode ?? 'unknown');
  const [unit, setUnit] = useState(initial?.rule?.unit ?? '');
  const [minimum, setMinimum] = useState(String(initial?.rule?.minimum ?? ''));
  const [step, setStep] = useState(String(initial?.rule?.step ?? ''));
  const [inner, setInner] = useState(initial?.rule?.packGrams ? 'g' : initial?.rule?.contents?.unit ?? '');
  const [size, setSize] = useState(String(initial?.rule?.packGrams ?? initial?.rule?.contents?.quantity ?? ''));
  const [channel, setChannel] = useState(initial?.links.channel ?? 'auto');
  const [url, setUrl] = useState(initial?.links.direct ?? (initial?.links.line && initial.links.contactIsLine ? initial.links.contact ?? '' : ''));
  const [hint, setHint] = useState(initial?.hint ?? '');
  const measure = unit === 'g' ? '克' : unit;
  const byWeight = inner === 'g';
  const preview = previewRule({
    purchaseUnit: unit, purchaseMinimum: minimum, purchaseStep: step, purchaseContentUnit: inner,
    purchasePackGrams: byWeight ? size : '', purchaseContentQuantity: byWeight ? '' : size,
  });
  return <div className="min-w-0 space-y-4 text-sm">
    <input type="hidden" name="purchaseFields" value="1" />
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="min-w-0 font-semibold">供貨方式
        <select aria-label="供貨方式" name="mode" className={control} value={mode}
          disabled={initial?.fixed} onChange={event => setMode(event.target.value as SupplyMode)}>
          {modes.map(m => <option key={m} value={m}>{modeLabel[m]}</option>)}
        </select>
        {initial?.fixed && <input type="hidden" name="mode" value={mode} />}
      </label>
      <label className="min-w-0 font-semibold">叫貨管道
        <select aria-label="叫貨管道" name="channel" value={channel} onChange={e => setChannel(e.target.value as typeof channel)} className={control}>
          <option value="auto">沿用商品或供應商紀錄</option>
          <option value="line">LINE 叫貨</option>
          <option value="web">網頁訂購（蝦皮、官網等）</option>
        </select>
      </label>
      <div className="text-muted-foreground sm:col-span-2">
        {initial?.fixed ? '此商品已有現做規則。' : instructions[mode]}
        {mode === 'direct' && ' 此設定只標記備貨分工，出貨前仍要核對主倉扣帳。'}
        {channel === 'line' && ' 可直接用既有 LINE 對話叫貨，原商品網址保留作參考。'}
      </div>
      <label className="min-w-0 font-semibold">商品訂購網址或 LINE 連結
        <Input aria-label="商品訂購網址或 LINE 連結" name="link" className={control} type="url" maxLength={2048}
          value={url} onChange={e => setUrl(e.target.value)} placeholder={newProduct ? 'https://…' : '留空保留原連結'} />
      </label>
      <label className="min-w-0 font-semibold">訂貨提醒
        <Input aria-label="訂貨提醒" name="hint" maxLength={120} className={control} value={hint} onChange={e => setHint(e.target.value)}
          placeholder="例如先問交期、指定口味或外箱規格" />
      </label>
    </div>
    <div className="space-y-3 border-t pt-4">
      <div><h3 className="text-base font-bold">進貨規格</h3>
        <p className="mt-1 text-muted-foreground">這項商品的各個銷售規格共用。設定不會改動售價、庫存、寄賣結算或自動下單。</p>
      </div>
      {reference && mode !== 'make' && <div className="space-y-1 rounded-xl bg-muted/50 p-3">
        <p className="font-semibold">{reference.date} 採購紀錄 · {reference.sourceSku} · 按{reference.unit === 'g' ? '克' : '隻'}進貨</p>
        {reference.conflict ? <p className="text-amber-800 dark:text-amber-300">採購與庫存或計價單位不同，請先向廠商確認換算。</p>
          : <p className="text-muted-foreground">僅帶入進貨單位，歷史採購數量不會套用為最低叫貨量。</p>}
        {!reference.conflict && !initial?.rule && !unit && <Button type="button" className="min-h-11" variant="outline"
          onClick={() => setUnit(reference.unit)}>帶入歷史進貨單位</Button>}
      </div>}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <label className="min-w-0 font-semibold">進貨單位
          <select aria-label="進貨單位" name="purchaseUnit" className={control} value={unit}
            onChange={e => {
              setUnit(e.target.value);
              setMinimum(''); setStep(''); setInner(''); setSize('');
            }}>
            <option value="">尚未設定</option>
            {purchaseUnits.map(u => <option key={u} value={u}>{u === 'g' ? '克（g）' : u}</option>)}
          </select>
        </label>
        {unit && <>
          <label className="min-w-0 font-semibold">最低叫貨量（{measure}）
            <Input aria-label="最低叫貨量" name="purchaseMinimum" type="number" inputMode="numeric" min="1" max="2147483647" step="1"
              className={control} value={minimum} onChange={e => setMinimum(e.target.value)} placeholder={unit === 'g' ? '例如 1000' : '選填'} />
            <span className="mt-1 block font-normal text-muted-foreground">可依商品自行設定，也可留白。</span>
          </label>
          <div className="min-w-0">
            <label className="font-semibold">每次加訂量（{measure}）
              <Input aria-label="每次加訂量" name="purchaseStep" type="number" inputMode="numeric" min="1" max="2147483647" step="1"
                className={control} value={step} onChange={e => setStep(e.target.value)} placeholder="不確定可留空" />
            </label>
            {(!step || step === '1') && <label className="flex min-h-11 items-center gap-2">
              <input type="checkbox" aria-label={'每次加訂 1 ' + measure} className="size-5 shrink-0 accent-black"
                checked={step === '1'} onChange={e => setStep(e.target.checked ? '1' : '')} />
              無固定級距，每次可加訂 1 {measure}
            </label>}
          </div>
          {unit !== 'g' && <>
            <label className="min-w-0 font-semibold">換算單位
              <select aria-label="換算單位" name="purchaseContentUnit" className={control} value={inner}
                onChange={event => { setInner(event.target.value); setSize(''); }}>
                <option value="">直接按{unit}計算</option>
                {purchaseUnits.filter(u => u !== unit).map(u => <option key={u} value={u}>
                  {u === 'g' ? '克（可分裝）' : u}
                </option>)}
              </select>
            </label>
            {inner && <label className="min-w-0 font-semibold">每{unit}{byWeight ? '重量（克）' : '數量（' + inner + '）'}
              <Input aria-label={byWeight ? '每單位克數' : '每' + unit + '數量'}
                name={byWeight ? 'purchasePackGrams' : 'purchaseContentQuantity'}
                type="number" inputMode="numeric" min="1" max="2147483647" step="1" required
                className={control} value={size} onChange={event => setSize(event.target.value)}
                placeholder={byWeight ? '可分裝的淨重' : '每' + unit + '有幾' + inner} />
            </label>}
          </>}
        </>}
      </div>
      {unit ? <p className="text-muted-foreground">{unit === 'g' ? '1 公斤請填 1000 克。若最低 1000 克、每次加訂 100 克，可訂 1000、1100、1200 克。' : '最低量和加訂量都按進貨單位填寫。若一箱有 12 瓶，換算單位選「瓶」，每箱數量填 12。'}</p>
        : <p className="text-muted-foreground">{initial?.rule ? '儲存後會清除這項商品的進貨規格，叫貨管道不受影響。' : '選擇進貨單位後，可自行設定最低叫貨量與每次加訂量。'}</p>}
      {typeof preview === 'string'
        ? <p role="alert" className="text-sm text-destructive">{preview}</p>
        : preview && <PurchaseTrial key={[mode, unit, inner, size].join('/')} rule={preview} direct={mode === 'direct'} />}
    </div>
  </div>;
}
