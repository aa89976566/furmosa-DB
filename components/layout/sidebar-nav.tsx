'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { navGroups } from '@/lib/nav';
import { Home, Truck, Package, Factory, Store, Users, ChartColumn, ChevronRight } from 'lucide-react';

const HOT_PREFETCH = new Set(['/dashboard']);
const catalogue = navGroups.flatMap((group) => group.items);
const pick = (...paths: string[]) => catalogue.filter((item) => paths.includes(item.href.split('?')[0]));
const groups = [
  {
    title: '今日營運',
    icon: Home,
    items: [
      { href: '/dashboard', label: '營運首頁' },
      { href: '/dashboard?view=operations', label: '今日工作' },
      ...pick('/tasks'),
    ],
  },
  {
    title: '訂單與出貨',
    icon: Truck,
    items: pick('/reviews', '/orders', '/shipments', '/subscriptions/shipments'),
  },
  {
    title: '商品管理',
    icon: Package,
    items: [
      ...pick('/products'),
      { href: '/products/health', label: '商品健檢' },
      { href: '/products/health?mode=margin', label: '價格與利潤' },
      ...pick('/vendors'),
    ],
  },
  {
    title: '生產與庫存',
    icon: Factory,
    items: [
      { href: '/dashboard?view=operations#production-demand', label: '今日製作' },
      ...pick('/inventory'),
      { href: '/inventory/purchases', label: '採購進貨' },
      ...pick('/inventory/transactions', '/restock-requests'),
    ],
  },
  {
    title: '通路管理',
    icon: Store,
    items: [
      ...pick('/merchants', '/merchants/shipments', '/merchants/stock'),
      { href: '/merchants/settlements', label: '寄賣結算' },
    ],
  },
  {
    title: '會員與行銷',
    icon: Users,
    items: pick(
      '/customers',
      '/subscriptions',
      '/subscriptions/plans',
      '/campaigns/jiba-two-piece',
      '/jar-exchange/members',
      '/jar-exchange/stores',
      '/jar-exchange/flavours',
      '/jar-exchange/manage',
    ),
  },
  {
    title: '財務與報表',
    icon: ChartColumn,
    items: [
      { href: '/dashboard?view=insights', label: '營運數據' },
      { href: '/settlements', label: '結算紀錄' },
      ...pick('/admin/store-report'),
    ],
  },
];

export function SidebarNav({ itemExtras }: { itemExtras?: Partial<Record<string, ReactNode>> }) {
  const path = usePathname();
  const params = useSearchParams();
  const current = groups
    .flatMap((group) => group.items)
    .filter(({ href }) => {
      if (href.includes('#')) return false;
      const [base, query] = href.split('?');
      if (path !== base && !path.startsWith(base + '/')) return false;
      return Array.from(new URLSearchParams(query)).every(
        ([key, value]) =>
          key === 'status' || value === (params.get(key) ?? (key === 'tab' ? 'codes' : null)),
      );
    })
    .sort((a, b) => b.href.length - a.href.length)[0];
  return (
    <nav aria-label="主要功能" className="space-y-2">
      {groups.map(({ title, icon: Icon, items }) => {
        const active = items.some((item) => item === current);
        return (
          <details key={title + path} open={active && path !== '/dashboard'} className="group/menu">
            <summary
              className={
                'flex min-h-12 cursor-pointer list-none items-center gap-3 rounded-xl px-3 font-bold [&::-webkit-details-marker]:hidden ' +
                (active ? 'bg-[#ffcf19] text-black' : 'hover:bg-muted')
              }
            >
              <Icon size={20} />
              <span className="flex-1">{title}</span>
              <ChevronRight className="size-4 group-open/menu:rotate-90" />
            </summary>
            <div className="ml-5 mt-1 border-l pl-2">
              {items.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  prefetch={HOT_PREFETCH.has(item.href)}
                  aria-current={current === item ? 'page' : undefined}
                  className="flex min-h-10 items-center rounded-lg px-3 text-sm hover:bg-muted aria-[current=page]:bg-amber-100 aria-[current=page]:font-bold aria-[current=page]:text-black"
                >
                  {item.label}
                  {itemExtras?.[item.href]}
                </Link>
              ))}
            </div>
          </details>
        );
      })}
    </nav>
  );
}
