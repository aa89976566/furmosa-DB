import { redirect } from 'next/navigation';
export const dynamic = 'force-dynamic';

export default async function LiffProfilePage({
  searchParams,
}: {
  searchParams: Promise<{ mode?: string; bindToken?: string }>;
}) {
  const params = await searchParams;
  const query = new URLSearchParams({ view: 'profile' });
  if (params.mode === 'merchant-bind') query.set('mode', 'merchant-bind');
  if (params.bindToken) query.set('bindToken', params.bindToken);
  redirect(`/liff/refill?${query}`);
}
