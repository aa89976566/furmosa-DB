'use client';

import { useEffect, useSyncExternalStore } from 'react';
import { usePathname } from 'next/navigation';

const POLL_MS = 30_000;
let confirmedTotal: number | null = null;
let inFlight = false;
let timer: ReturnType<typeof setInterval> | undefined;
let controller: AbortController | undefined;
const listeners = new Set<() => void>();

function getSnapshot() { return confirmedTotal; }
function getServerSnapshot() { return null; }

async function refresh() {
  if (document.visibilityState === 'hidden' || inFlight || listeners.size === 0) return;
  const request = new AbortController();
  controller = request;
  inFlight = true;
  try {
    const response = await fetch('/api/reviews/count', { cache: 'no-store', signal: request.signal });
    if (!response.ok) return;
    const data: { total?: unknown } = await response.json();
    if (!request.signal.aborted && typeof data.total === 'number' && Number.isSafeInteger(data.total) && data.total >= 0 && confirmedTotal !== data.total) {
      confirmedTotal = data.total;
      listeners.forEach(listener => listener());
    }
  } catch {
    // Keep the last confirmed count during a transient connection error.
  } finally {
    if (controller === request) {
      controller = undefined;
      inFlight = false;
    }
  }
}

function onVisible() {
  if (document.visibilityState === 'visible') void refresh();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    timer = setInterval(() => void refresh(), POLL_MS);
    document.addEventListener('visibilitychange', onVisible);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
      document.removeEventListener('visibilitychange', onVisible);
      controller?.abort();
      controller = undefined;
      inFlight = false;
      confirmedTotal = null;
    }
  };
}

export function ReviewCountIndicator({ initialTotal }: { initialTotal: number | null }) {
  const pathname = usePathname();
  const refreshedTotal = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  useEffect(() => { void refresh(); }, [pathname]);
  const total = refreshedTotal ?? initialTotal;
  if (total === null || total <= 0) return null;
  return (
    <span data-testid="review-pending-count" className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-[#dc2626] px-1.5 text-[11px] font-bold leading-none text-white" title={`${total} 筆待審核`}>
      <span className="sr-only">待審核 </span>{total > 99 ? '99+' : total}
    </span>
  );
}
