'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';

export function CopyPurchase({ text }: { text: string }) {
  const [result, setResult] = useState<'idle' | 'copied' | 'manual'>('idle');

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setResult('copied');
    } catch {
      setResult('manual');
    }
  }

  return <>
    <Button type="button" className="min-h-11" size="sm" variant="outline" onClick={copy}>複製叫貨內容</Button>
    {result === 'copied' && <span role="status">已複製，請貼到 LINE 核對後送出。</span>}
    {result === 'manual' && <div className="w-full space-y-1">
      <p role="status">無法自動複製，請長按下方文字複製，再貼到 LINE。</p>
      <textarea aria-label="叫貨內容" readOnly rows={5} value={text} onFocus={event => event.currentTarget.select()}
        className="block w-full rounded-lg border bg-card p-2 text-base" />
    </div>}
  </>;
}
