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
    <div className="mx-auto w-full max-w-[1540px] space-y-5 px-4 py-5 sm:px-7 sm:py-6">
      {header}
      {summary}
      <div className="flex gap-6 border-b" aria-label="商品詳情">
        <button type="button" aria-pressed={showInfo} onClick={() => setShowInfo(true)}
          className={`border-b-4 px-2 py-3 text-sm font-semibold ${showInfo ? 'border-[#efbf20]' : 'border-transparent text-muted-foreground'}`}>
          商品資訊
        </button>
        <button type="button" aria-pressed={!showInfo} onClick={() => setShowInfo(false)}
          className={`border-b-4 px-2 py-3 text-sm font-semibold ${!showInfo ? 'border-[#efbf20]' : 'border-transparent text-muted-foreground'}`}>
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
  return <Button type="submit" form="hq-product-details" className="border-0 bg-[#efbf20] text-[#222222] hover:bg-[#e3ad12]">儲存變更</Button>;
}
