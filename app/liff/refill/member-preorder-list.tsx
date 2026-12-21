'use client';

import { useRef, useState, type MouseEventHandler } from 'react';
import type { MemberPreorder } from '@/lib/refill/member-preorders';
import { isExpiredLogin, MemberRetry } from '../register/member-query';
import { memberEntries } from '../register/member-return';

export function formatMemberDate(value: string) {
  return new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(value));
}

export type InlineReceipt = { id: string; onClick: MouseEventHandler<HTMLAnchorElement> };

// A link opens exactly one order even across reloads or LINE reauthentication.
// Loading older pages only reads summaries and never starts checkout.
export function MemberPreorderList({ idToken, scope, initial, more, inlineReceipt }: {
  idToken: string; scope: 'open' | 'recent'; initial: MemberPreorder[]; more?: boolean;
  inlineReceipt?: InlineReceipt;
}) {
  const [orders, setOrders] = useState(initial);
  const [hasMore, setHasMore] = useState(more);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [expired, setExpired] = useState(false);
  const inFlight = useRef(false);

  async function loadMore() {
    if (inFlight.current || !hasMore || expired) return;
    inFlight.current = true;
    setLoading(true);
    setFailed(false);
    try {
      const response = await fetch(scope === 'open' ? '/api/refill/eligibility' : '/api/line/liff/me', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken, ordersAfter: orders[orders.length - 1].id }),
        signal: AbortSignal.timeout(15_000),
      });
      const page = await response.json().catch(() => null);
      if (isExpiredLogin(response.status, page?.error)) return setExpired(true);
      if (!response.ok || !Array.isArray(page?.orders) || typeof page.more !== 'boolean') throw new Error();
      const seen = new Set(orders.map(order => order.id));
      const extra = page.orders.filter((row: MemberPreorder) => {
        if (!row?.id || !row.createdAt || !Number.isFinite(Date.parse(row.createdAt))) throw new Error();
        if (seen.has(row.id)) return false;
        seen.add(row.id);
        return true;
      });
      if (!extra.length && page.more) throw new Error();
      setOrders([...orders, ...extra]);
      setHasMore(page.more);
    } catch {
      setFailed(true);
    } finally {
      inFlight.current = false;
      setLoading(false);
    }
  }

  return <div className="divide-y divide-[#dbe8f9]">
    {orders.map(order => (
      <a key={order.id} href={'/liff/refill?orderId=' + encodeURIComponent(order.id)}
        onClick={scope === 'recent' && order.status === 'completed' && inlineReceipt?.id === order.id
          ? inlineReceipt.onClick : undefined}
        className="block rounded-lg py-3 first:pt-0 last:pb-0 focus-visible:ring-2 focus-visible:ring-[#2368b5]">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            {order.status === 'completed' && order.deliveredFlavourName ? <>
              <p className="text-xs text-muted-foreground">原預購：{order.flavourName}</p>
              <p className="font-medium">實際領取：{order.deliveredFlavourName}</p>
            </> : <p className="font-medium">{order.flavourName ?? (order.orderType === 'exchange' ? '換罐預購' : '第一罐')}</p>}
            <p className="mt-1 text-xs text-muted-foreground">{order.storeName} · {formatMemberDate(order.createdAt)}</p>
            <p className="mt-1 text-xs text-muted-foreground">預購尾碼 {order.id.slice(-4)}</p>
          </div>
          <div className="max-w-[48%] text-right">
            <p className="font-medium">NT${order.totalAmount}</p>
            <p className="mt-1 text-xs text-primary">{order.statusLabel}</p>
            <p className="mt-2 text-sm font-semibold text-[#2368b5] underline underline-offset-4">
              {order.status === 'completed' ? '查看領取紀錄' : '查看預購'}
            </p>
          </div>
        </div>
      </a>
    ))}
    {expired ? <MemberRetry readOnly expired
      reconnectPath={scope === 'open' ? memberEntries.refill.path : memberEntries.profile.path} /> : hasMore && <div>
      {failed && <p role="status" className="pt-3 text-sm">無法載入較早的預購，請再試一次。</p>}
      <button type="button" disabled={loading} onClick={loadMore}
        className="min-h-12 w-full font-bold text-[#2368b5]">{loading ? '載入中…' : failed ? '重新載入' : '查看更多預購'}</button>
    </div>}
  </div>;
}
