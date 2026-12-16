'use client';

import { useRouter } from 'next/navigation';

export function TypeFilter({ options, current, product }: {
  options: { key: string; label: string }[]; current: string; product?: string;
}) {
  const router = useRouter();
  return <select aria-label="異動類型" value={current} className="min-h-11 max-w-[48%] rounded-lg border bg-white px-2 text-base"
    onChange={event => {
      const params = new URLSearchParams();
      if (event.target.value) params.set('type', event.target.value);
      if (product) params.set('product', product);
      router.replace('/inventory/transactions' + (params.size ? '?' + params : ''));
    }}>
    {options.map(t => <option key={t.key} value={t.key}>{t.key ? t.label : '全部異動'}</option>)}
  </select>;
}
