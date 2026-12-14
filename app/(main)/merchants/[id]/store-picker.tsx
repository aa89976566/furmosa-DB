'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState } from 'react';
export function StorePicker({ stores, id }: { stores: { id: string; name: string }[]; id: string }) {
  const [q, setQ] = useState('');
  const path = usePathname().split('/')[3];
  const suffix = ['products', 'sales', 'settlement', 'shipments', 'ledger'].includes(path)
    ? '/' + path
    : '';
  return (
    <aside className="min-w-0 border-r bg-card p-3">
      <input
        className="mb-3 w-full rounded-lg border bg-background p-2 text-sm"
        aria-label="搜尋店家"
        placeholder="搜尋店家"
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      <div className="flex max-h-[65vh] gap-1 overflow-auto xl:flex-col">
        {stores
          .filter((m) => m.name.toLowerCase().includes(q.trim().toLowerCase()))
          .map((m) => (
            <Link
              key={m.id}
              prefetch={false}
              aria-current={m.id === id ? 'page' : undefined}
              href={'/merchants/' + m.id + suffix}
              className="shrink-0 rounded-lg p-3 text-sm font-semibold hover:bg-muted aria-[current=page]:bg-amber-100 aria-[current=page]:text-black"
            >
              {m.name}
            </Link>
          ))}
      </div>
    </aside>
  );
}
