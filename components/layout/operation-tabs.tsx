import Link from 'next/link';
const tabs = {
  inventory: [
    ['庫存總覽', '/inventory'],
    ['備貨與貨源', '/inventory/supply'],
    ['今日製作', '/dashboard?view=operations#production-demand'],
    ['採購進貨', '/inventory/purchases'],
    ['補貨申請', '/restock-requests'],
    ['庫存紀錄', '/inventory/transactions'],
  ],
  finance: [
    ['營運數據', '/dashboard?view=insights'],
    ['結算紀錄', '/settlements'],
    ['店家核銷報表', '/admin/store-report'],
  ],
  customers: [
    ['客戶總覽', '/customers'],
    ['訂閱合約', '/subscriptions'],
    ['訂閱方案', '/subscriptions/plans'],
    ['雞霸活動', '/campaigns/jiba-two-piece'],
  ],
  products: [
    ['全部商品', '/products'],
    ['商品健檢', '/products/health'],
    ['價格與利潤', '/products/health?mode=margin'],
    ['供應商', '/vendors'],
  ],
  orders: [
    ['全部訂單', '/orders?work=all'],
    ['待審核', '/reviews'],
    ['出貨中心', '/shipments?status=pending'],
    ['訂閱出貨', '/subscriptions/shipments'],
  ],
};
export function OperationTabs({ section, active }: { section: keyof typeof tabs; active: string }) {
  return (
    <nav className={section === 'orders' ? "grid grid-cols-4 gap-1 border-b px-3 sm:flex sm:gap-5 sm:px-6" : "flex gap-5 overflow-x-auto border-b px-4 sm:px-6"} aria-label="功能分類">
      {tabs[section].map(([label, href]) => (
        <Link
          key={href}
          href={href}
          prefetch={false}
          aria-current={label === active ? 'page' : undefined}
          className={`flex min-h-11 items-center justify-center whitespace-nowrap border-b-4 border-transparent py-2.5 font-semibold hover:bg-muted aria-[current=page]:border-[#ffcf19] ${section === 'orders' ? 'text-xs sm:text-sm' : ''}`}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
