import Link from 'next/link';
const tabs = {
  products: [
    ['全部商品', '/products'],
    ['商品健檢', '/products/health'],
    ['價格與利潤', '/products/health?mode=margin'],
    ['供應商', '/vendors'],
  ],
  orders: [
    ['全部訂單', '/orders'],
    ['待審核', '/reviews'],
    ['出貨中心', '/shipments?status=pending'],
    ['訂閱出貨', '/subscriptions/shipments'],
  ],
};
export function OperationTabs({ section, active }: { section: keyof typeof tabs; active: string }) {
  return (
    <nav className="flex gap-5 overflow-x-auto border-b px-4 sm:px-6" aria-label="功能分類">
      {tabs[section].map(([label, href]) => (
        <Link
          key={href}
          href={href}
          prefetch={false}
          aria-current={label === active ? 'page' : undefined}
          className="whitespace-nowrap border-b-4 border-transparent py-3 font-semibold hover:bg-muted aria-[current=page]:border-[#ffcf19]"
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
