import { Suspense } from "react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { SidebarNav } from "@/components/layout/sidebar-nav";
import { ReviewInboxBadge } from "@/components/reviews/review-inbox-badge";
import { LogOut, Dog } from "lucide-react";

export function Sidebar() {
  return (
    <aside className="sticky top-0 hidden h-screen w-[248px] shrink-0 flex-col border-r border-border bg-card md:flex group-data-[product-detail=true]/shell:bg-muted/40 group-data-[inventory=true]/shell:w-[208px]">
      <div className="flex h-16 items-center gap-3 px-5 group-data-[inventory=true]/shell:h-14">
        <a href="/dashboard" className="flex items-center gap-2 text-xl font-black italic"><Dog size={28}/> FURMOSA <b className="rounded bg-[#ffcf19] p-1 text-sm text-black">HQ</b></a>
      </div>
      <ScrollArea className="min-h-0 flex-1 px-3 py-4">
        <Suspense
          fallback={
            <div className="h-40 animate-pulse rounded-xl bg-muted/50" />
          }
        >
          <SidebarNav itemExtras={{ "/reviews": <Suspense fallback={null}><ReviewInboxBadge /></Suspense> }} />
        </Suspense>
      </ScrollArea>
      <div className="space-y-2 border-t border-border/70 px-3 py-3">
        <form action="/api/auth/logout" method="POST">
          <button
            type="submit"
            className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium text-destructive transition-colors hover:bg-destructive/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <LogOut className="h-4 w-4" aria-hidden="true" />
            <span>登出／切換帳號</span>
          </button>
        </form>
        <p className="px-3 text-[11px] text-muted-foreground">Furmosa HQ</p>
      </div>
    </aside>
  );
}
