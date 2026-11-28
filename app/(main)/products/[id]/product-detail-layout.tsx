'use client';

import { flushSync } from 'react-dom';
import { useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';

export function ProductDetailLayout({ header, summary, variants, information, count }: {
  header: ReactNode;
  summary: ReactNode;
  variants: ReactNode;
  information: ReactNode;
  count: number;
}) {
  const [showInfo, setShowInfo] = useState(count === 0);

  return (
    <div onInvalidCapture={() => {
      if (!showInfo) flushSync(() => setShowInfo(true));
    }}>
      {header}
    <div className="mx-auto w-full max-w-7xl space-y-6 px-4 pb-8 sm:px-6">
      {summary}
      <div className="flex gap-6 border-b" aria-label="商品詳情">
        <button type="button" aria-pressed={showInfo} onClick={() => setShowInfo(true)}
          className={`border-b-4 px-2 py-3 text-sm font-semibold ${showInfo ? 'border-amber-400' : 'border-transparent text-muted-foreground'}`}>
          商品資訊
        </button>
        <button type="button" aria-pressed={!showInfo} onClick={() => setShowInfo(false)}
          className={`border-b-4 px-2 py-3 text-sm font-semibold ${!showInfo ? 'border-amber-400' : 'border-transparent text-muted-foreground'}`}>
          規格（{count}）
        </button>
      </div>
      <div hidden={showInfo}>{variants}</div>
      <div hidden={!showInfo} className="space-y-5">{information}</div>
    </div>
    </div>
  );
}

export function ProductDetailSave() {
  return <Button type="submit" form="hq-product-details" className="bg-amber-400 text-neutral-950 hover:bg-amber-500">儲存變更</Button>;
}
