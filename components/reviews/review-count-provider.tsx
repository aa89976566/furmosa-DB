'use client';

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';

const ReviewCountContext = createContext<number | null>(null);
const POLL_MS = 30_000;

export function ReviewCountProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [total, setTotal] = useState<number | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    let inFlight = false;
    async function refresh() {
      if (document.visibilityState === 'hidden' || inFlight) return;
      inFlight = true;
      try {
        const response = await fetch('/api/reviews/count', { cache: 'no-store', signal: controller.signal });
        if (!response.ok) return;
        const data: { total?: unknown } = await response.json();
        if (!controller.signal.aborted && typeof data.total === 'number' && Number.isSafeInteger(data.total) && data.total >= 0) {
          setTotal(data.total);
        }
      } catch {
        // Keep the last confirmed count during a transient connection error.
      } finally { inFlight = false; }
    }
    void refresh();
    const timer = window.setInterval(() => void refresh(), POLL_MS);
    const onVisible = () => { if (document.visibilityState === 'visible') void refresh(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [pathname]);
  return <ReviewCountContext.Provider value={total}>{children}</ReviewCountContext.Provider>;
}

export function ReviewCountIndicator({ initialTotal }: { initialTotal: number | null }) {
  const refreshedTotal = useContext(ReviewCountContext);
  const total = refreshedTotal ?? initialTotal;
  if (total === null || total <= 0) return null;
  return (
    <span data-testid="review-pending-count" className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-red-700 px-1.5 text-[11px] font-bold leading-none text-white" title={`${total} 筆待審核`}>
      <span className="sr-only">待審核 </span>{total > 99 ? '99+' : total}
    </span>
  );
}
