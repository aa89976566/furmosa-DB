'use client';

import { Children, useEffect, useState, type ReactNode } from 'react';

export function MobilePages({ children, size = 3 }: { children: ReactNode; size?: number }) {
  const [offset, setOffset] = useState(0);
  const [limit, setLimit] = useState(Infinity);
  useEffect(() => {
    const phone = window.matchMedia('(max-width: 767px)');
    const small = window.matchMedia('(max-height: 700px)');
    const update = () => setLimit(phone.matches ? (small.matches ? Math.max(1, size-1) : size) : Infinity);
    update();
    phone.addEventListener('change', update);
    small.addEventListener('change', update);
    return () => {
      phone.removeEventListener('change', update);
      small.removeEventListener('change', update);
    };
  }, [size]);
  const rows = Children.toArray(children);
  const pages = limit === Infinity ? 1 : Math.ceil(rows.length / limit);
  const page = Math.min(Math.floor(offset / limit), Math.max(0, pages - 1));
  const start = limit === Infinity ? 0 : page * limit;
  return <>
    {pages > 1 && <nav aria-label="清單換頁" className="flex items-center justify-between bg-white px-2 text-sm md:hidden">
      <button className="min-h-11 px-2 text-primary disabled:opacity-40" disabled={!page} onClick={() => setOffset(start - limit)}>‹ 上一頁</button>
      <span aria-live="polite" className="tabular-nums">{page + 1} / {pages}</span>
      <button className="min-h-11 px-2 text-primary disabled:opacity-40" disabled={page >= pages-1} onClick={() => setOffset(start + limit)}>下一頁 ›</button>
    </nav>}
    {rows.slice(start, start + limit)}
  </>;
}
