'use client';

import Link from 'next/link';
import { useState } from 'react';
import { ArrowUpRight, ChevronRight, Search } from 'lucide-react';
import { workDirectory } from '@/lib/work-directory';

export function WorkDirectory({ boards }: { boards: string[] }) {
  const [query, setQuery] = useState('');
  const term = query.trim().toLowerCase();
  const aliases: Record<string, string> = {
    content: '官網文章 部落格 網誌 blog 社群',
    stores: '合作店家 通路 新店家申請',
    members: '官網會員 官網客戶 客戶關係 會員中心',
    refill: '換罐店家 換罐計畫 環保計畫',
    team: '工作分工 任務 專案',
  };
  const groups = workDirectory(boards).map(group => ({
    ...group,
    items: group.items.filter(([label, , platform]) =>
      [group.title, label, platform, aliases[group.id] ?? ''].some(value => value.toLowerCase().includes(term))),
  })).filter(group => group.items.length > 0);

  return <section aria-label="工作入口" className="space-y-4">
    <label className="flex min-h-12 items-center gap-3 rounded-xl border bg-card px-4 focus-within:ring-2 focus-within:ring-amber-400">
      <Search size={18} aria-hidden />
      <input type="search" aria-label="搜尋工作入口" placeholder="找工作入口，例如文章、店家、官網會員"
        className="min-w-0 flex-1 bg-transparent py-2 text-base outline-none"
        value={query} onChange={event => setQuery(event.target.value)} />
    </label>
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
      {groups.map(group => <section key={group.id} id={group.id} className="scroll-mt-24 rounded-2xl border bg-card px-4 pb-2 shadow-sm">
        <h2 className="flex items-center gap-2 py-4 text-lg font-bold">
          <span className="h-5 w-1.5 rounded-full bg-[#ffcf19]" />{group.title}
        </h2>
        <div className="divide-y border-t">
          {group.items.map(([label, href, platform]) => {
            const external = platform !== 'HQ';
            const Icon = external ? ArrowUpRight : ChevronRight;
            const children = <>
              <span className="flex-1">{label}</span>
              <span className="text-xs text-muted-foreground">{platform}</span>
              <Icon size={16} aria-hidden />
            </>;
            const row = 'flex min-h-12 items-center gap-2 py-2 text-sm font-medium hover:bg-muted focus-visible:ring-2 focus-visible:ring-amber-400';
            return external
              ? <a key={href} href={href} className={row} target="_blank" rel="noopener noreferrer">{children}<span className="sr-only">另開分頁</span></a>
              : <Link key={href} href={href} className={row} prefetch={false}>{children}</Link>;
          })}
        </div>
      </section>)}
    </div>
    {!groups.length && <p role="status">沒有符合的入口。<button className="underline" onClick={() => setQuery('')}>顯示全部</button></p>}
    <p className="text-sm leading-6 text-muted-foreground">Shopify 顧客名單包含曾下單的訪客。換罐會員另外管理。Trello 會另開看板，卡片不會自動匯入 HQ。</p>
  </section>;
}
