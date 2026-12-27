'use client';

import { usePathname } from 'next/navigation';
import { ReviewCountProvider } from '@/components/reviews/review-count-provider';

/** Route markers keep workspaces focused without changing other HQ screens. */
export function WorkspaceFrame({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const inventory = pathname === '/inventory';
  const orderWorkbench = pathname === '/orders/new';

  return (
    <div
      className="group/shell flex min-h-screen"
      data-dashboard={pathname === '/dashboard' ? 'true' : undefined}
      data-order-workbench={orderWorkbench ? 'true' : undefined}
      data-product-detail={/^\/products\/(?!new$|health$|shopify-audit$|shopify-candidates$)[^/]+$/.test(pathname) ? 'true' : undefined}
      data-inventory={inventory ? 'true' : undefined}
      data-review={pathname === '/reviews' || /^\/orders\/[^/]+$/.test(pathname) && pathname !== '/orders/new' ? 'true' : undefined}
    >
      <ReviewCountProvider>{children}</ReviewCountProvider>
    </div>
  );
}
