import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import { memberPetsPreviewLiffId } from '@/lib/line/liff-config';
import { PET_LOGIN } from '@/lib/customers/member-pets';
import { petConfig, PET_SESSION } from '@/lib/shopify/member-pets-auth';
import { WebPetBook } from './web-pet-book';

export const dynamic = 'force-dynamic';
export const metadata = { title: '我的毛孩｜匠寵', robots: { index: false, follow: false },
  referrer: 'no-referrer' as const };

export default async function MemberPetPage() {
  if (!petConfig()) notFound();
  const authenticated = (await cookies()).has(PET_SESSION);
  return (
    <main className="min-h-screen bg-[#fffaf0] px-4 py-6 text-[#17345f]">
      <div className="mx-auto max-w-3xl space-y-6">
        <header className="flex items-center justify-between gap-3">
          <div>
            <p className="text-xs font-semibold tracking-[0.16em] text-[#2368b5]">FURMOSA 匠寵</p>
            <h1 className="mt-2 text-2xl font-bold">我的毛孩</h1>
            <span className="mt-3 block h-2 w-24 -rotate-1 rounded-full bg-[#ffd84d]" aria-hidden />
          </div>
          <a className="py-3 text-sm font-bold underline" href="https://account.furmosa.com/orders">回官網會員區</a>
        </header>
        {authenticated ? <WebPetBook canLink={memberPetsPreviewLiffId() !== null} /> : <section className="space-y-4 rounded-3xl bg-white p-5">
          <p>請先登入匠寵會員，才能查看或新增毛孩資料。</p>
          <a className="inline-block rounded-full bg-[#17345f] px-6 py-3 font-bold text-white" href={PET_LOGIN}>登入官網會員</a>
        </section>}
      </div>
    </main>
  );
}
