'use client';

export function ReceiptQuantity({ product, unit, remaining }: { product: string; unit: string; remaining: number }) {
  return <input aria-label={`${product}本次實收數量（${unit}）`} name="receivedGrams"
    type="number" inputMode="numeric" min="0" max={remaining} step="1" placeholder="—"
    className="min-h-11 w-full max-w-28 rounded border border-emerald-700/40 bg-emerald-50/50 px-1 text-right text-base focus:outline-2 focus:outline-emerald-700"
    onKeyDown={event => {
      if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
      event.preventDefault();
      const cells = Array.from(event.currentTarget.form?.querySelectorAll<HTMLInputElement>('input[name="receivedGrams"]') ?? []);
      const next = cells[cells.indexOf(event.currentTarget) + (event.shiftKey ? -1 : 1)];
      next?.focus();
      next?.select();
    }} />;
}
