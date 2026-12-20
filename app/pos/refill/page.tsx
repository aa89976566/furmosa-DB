import { requireMerchantSession } from '@/lib/merchant-auth';
import { loadPosAccount, loadPosMerchantProfile } from '@/lib/pos/account';
import { RefillWorkspace } from '@/components/pos/refill-workspace';
import { loadMerchantRefillDashboard } from '@/lib/refill/merchant-dashboard';
import { resolveCouponStoreForMerchant } from '@/lib/coupons/merchant-store-access';
import { merchantToStoreSlug } from '@/lib/stores/sync-merchant-stores';
import { listSignupStores } from '@/lib/stores/signup-stores';
import { buildPosMemberFilter } from '@/lib/refill/pos-member-scope';
import { prisma } from '@/lib/prisma';

export const dynamic = 'force-dynamic';
export const metadata = { title: '換罐 · Furmosa 店家' };

export default async function PosRefillPage({ searchParams }: {
  searchParams: Promise<{ member?: string | string[] }>;
}) {
  const session = await requireMerchantSession();
  const { member } = await searchParams;
  const query = typeof member === 'string' ? member.trim().slice(0, 80) : '';
  const merchantRequest = loadPosMerchantProfile(session.merchantId);
  const [account, dashboard, store] = await Promise.all([
    loadPosAccount(session.merchantId, session.username, merchantRequest),
    loadMerchantRefillDashboard(session.merchantId),
    resolveCouponStoreForMerchant(session.merchantId),
  ]);
  // A legacy store may have no code-based record. Require both the POS
  // session mapping and the same bidirectional uniqueness and eligibility
  // checks that admitted the signup. Never use a name to query members.
  const storeReady = store !== null && (
    store.storeSlug === merchantToStoreSlug(store.merchantCode) ||
    (store.storeName.toLowerCase() === store.merchantName.toLowerCase() &&
      (await listSignupStores()).some(entry => entry.slug === store.storeSlug && entry.name === store.storeName))
  );
  const members = storeReady ? await prisma.customer.findMany({
    where: buildPosMemberFilter(store.storeSlug, query),
    select: { customerId: true, name: true },
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    take: 50,
  }) : [];

  return <RefillWorkspace account={account} dashboard={dashboard} memberList={
    <section className="rounded-2xl border border-[#dce8e1] bg-white p-5">
      <h2 className="text-lg font-semibold">本店會員</h2>
      {storeReady ? <>
        <form action="/pos/refill" className="my-3 flex flex-wrap gap-2">
          <input type="search" name="member" aria-label="會員姓名或編號" placeholder="會員姓名或編號"
            defaultValue={query} maxLength={80} className="min-w-0 flex-1 rounded-xl border px-3 py-2" />
          <button className="rounded-xl bg-[#174733] px-4 py-2 text-white">查詢會員</button>
        </form>
        {members.length ? <ul className="divide-y">{members.map((entry) => (
          <li key={entry.customerId} className="flex flex-wrap justify-between gap-2 py-2">
            <span>{entry.name}</span><span className="text-sm text-zinc-600">{entry.customerId}</span>
          </li>
        ))}</ul> : <p className="text-sm text-zinc-600">{query ? '沒有符合的本店會員。' : '目前沒有綁定本店的 LINE 會員。'}</p>}
        {members.length === 50 && <p className="mt-2 text-sm text-zinc-600">顯示最近 50 筆，可用會員編號縮小範圍。</p>}
      </> : <p className="mt-2 text-sm text-zinc-600">本店尚未完成換罐店家設定。</p>}
    </section>
  } />;
}
