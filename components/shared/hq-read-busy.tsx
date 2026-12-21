'use client';

import { useRouter } from 'next/navigation';
import { useTransition } from 'react';
import { Button } from '@/components/ui/button';

export function HqReadBusy() {
  const router = useRouter();
  const [loading, startTransition] = useTransition();
  return (
    <div className="space-y-4 p-6" role="status">
      <p>目前連線忙碌，還無法顯示資料。請稍後再試。</p>
      <Button disabled={loading} onClick={() => startTransition(() => router.refresh())}>
        {loading ? '重新載入中…' : '重新載入'}
      </Button>
    </div>
  );
}
