'use client';

import { flushSync } from 'react-dom';
import { createContext, useContext, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';

const Purchasing = createContext(false);

export function ProductDetailLayout({ header, summary, variants, information, purchasing, count }: {
  header: ReactNode;
  summary: ReactNode;
  variants: ReactNode;
  information: ReactNode;
  purchasing?: ReactNode;
  count: number;
}) {
  const [tab, setTab] = useState(count === 0 ? 'info' : 'variants');
  const current = tab === 'purchase' && !purchasing ? 'info' : tab;
  // Saving one form refreshes the product version and remounts the other form.
  const dirty = useRef<Element | null>(null);
  const [reset, setReset] = useState({ info: 0, purchase: 0 });
  function switchTab(id: string) {
    if (id === current) return;
    if (dirty.current?.isConnected && (current === 'info' || current === 'purchase')) {
      if (!window.confirm('這一頁還有未儲存的修改。要放棄修改並切換分頁嗎？')) return;
      setReset(previous => ({ ...previous, [current]: previous[current] + 1 }));
    }
    dirty.current = null;
    setTab(id);
  }
  const tabs = [
    { id: 'info', label: <>商品資訊</> },
    { id: 'variants', label: <>規格（{count}）</> },
    ...(purchasing ? [{ id: 'purchase', label: <>進貨設定</> }] : []),
  ];
  return (
    <div onChangeCapture={event => {
      const field = event.target;
      if (!(field instanceof HTMLElement) || !field.getAttribute('name')) return;
      const group = field.closest('#hq-product-details, [data-purchase-fields]');
      if (group) dirty.current = group;
    }} onInvalidCapture={event => {
      if (event.target instanceof HTMLElement && event.target.closest('#hq-product-details') && current !== 'info') {
        flushSync(() => setTab('info'));
      }
    }}>
    <div className="mx-auto w-full max-w-[1540px] space-y-5 px-4 py-5 sm:px-7 sm:py-6">
      <Purchasing.Provider value={current === 'purchase'}>{header}</Purchasing.Provider>
      {summary}
      <div className="flex flex-wrap gap-x-2 border-b sm:gap-x-6" aria-label="商品詳情">
        {tabs.map(({ id, label }) => <button key={id} type="button" aria-pressed={current === id} onClick={() => switchTab(id)}
          className={'border-b-4 px-1.5 py-3 text-sm font-semibold sm:px-2 ' + (current === id ? 'border-[#efbf20]' : 'border-transparent text-muted-foreground')}>
          {label}
        </button>)}
      </div>
      <div hidden={current !== 'variants'}>{variants}</div>
      <div key={'info' + reset.info} hidden={current !== 'info'} className="space-y-5">{information}</div>
      {purchasing && <section key={'purchase' + reset.purchase} hidden={current !== 'purchase'} aria-label="商品進貨設定" className="max-w-4xl space-y-4">{purchasing}</section>}
    </div>
    </div>
  );
}

export function ProductDetailSave() {
  if (useContext(Purchasing)) return null;
  return <Button type="submit" form="hq-product-details" className="border-0 bg-[#efbf20] text-[#222222] hover:bg-[#e3ad12]">儲存變更</Button>;
}
