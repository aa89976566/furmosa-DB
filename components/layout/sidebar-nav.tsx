'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { Home, Truck, Package, Factory, Store, Users, ChartColumn, ChevronRight } from 'lucide-react';

const HOT_PREFETCH = new Set(['/dashboard']);
const sections = [
  { title: '今日營運', icon: Home, href: '/dashboard', paths: ['/dashboard', '/tasks'] },
  { title: '訂單與出貨', icon: Truck, href: '/orders?work=ready', paths: ['/orders', '/reviews', '/shipments', '/subscriptions/shipments'] },
  { title: '商品管理', icon: Package, href: '/products', paths: ['/products', '/vendors'] },
  { title: '生產與庫存', icon: Factory, href: '/inventory', paths: ['/inventory', '/restock-requests'] },
  { title: '通路管理', icon: Store, href: '/merchants', paths: ['/merchants', '/partner-applications'] },
  { title: '會員與行銷', icon: Users, href: '/customers', paths: ['/customers', '/subscriptions', '/campaigns', '/jar-exchange', '/refill'] },
  { title: '財務與報表', icon: ChartColumn, href: '/dashboard?view=insights', paths: ['/settlements', '/admin/store-report'] },
];

export function SidebarNav({ itemExtras }: { itemExtras?: Partial<Record<string, ReactNode>> }) {
  const path = usePathname();
  const params = useSearchParams();
  const active = path === '/dashboard' && params.get('view') === 'insights'
    ? '/dashboard?view=insights'
    : sections.find(section => section.paths.some(base => path === base || path.startsWith(base + '/')))?.href;

  return (
    <nav aria-label="主要功能" className="space-y-2">
      {sections.map(item => (
        <Link
          key={item.href}
          href={item.href}
          prefetch={HOT_PREFETCH.has(item.href)}
          aria-current={active === item.href ? 'page' : undefined}
          className="flex min-h-12 items-center gap-3 rounded-xl px-3 font-bold hover:bg-muted focus-visible:ring-2 focus-visible:ring-amber-500 aria-[current=page]:bg-[#ffcf19] aria-[current=page]:text-black"
        >
          <item.icon size={20} aria-hidden="true" />
          <span className="flex-1">{item.title}</span>
          {item.paths.includes('/reviews') && itemExtras?.['/reviews'] && (
            <span className="shrink-0">{itemExtras['/reviews']}</span>
          )}
          <ChevronRight className="size-4" aria-hidden="true" />
        </Link>
      ))}
    </nav>
  );
}
