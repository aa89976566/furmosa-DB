'use client';
import { useState } from 'react';
import Link from 'next/link';
import { saveHealth } from './save';
import { modeLabel, type SupplyMode, type supplyLinks } from '@/lib/inventory/supply';

type Row = {
  id: string;
  code: string;
  name: string;
  image: string | null;
  version: string;
  vendor?: string;
  hasOrderSheet: boolean;
  links: ReturnType<typeof supplyLinks>;
  mode: SupplyMode | null;
  simple: boolean;
  tiers: { name: string; price: number; cost: number | null }[];
};
const field = 'w-full rounded-lg border bg-card p-2 text-sm';
export function HealthList({
  rows,
  vendors,
  margin,
  editable,
}: {
  rows: Row[];
  vendors: { id: string; name: string }[];
  margin: boolean;
  editable: boolean;
}) {
  const [filter, setFilter] = useState(margin ? '全部' : '缺貨源');
  const [q, search] = useState('');
  const [id, select] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const filters: Record<string, (r: Row) => boolean> = {
    缺貨源: (r) => r.mode !== 'make' && !r.hasOrderSheet && r.links.missing,
    缺商品直連: (r) => r.mode === 'order' && !r.hasOrderSheet && !r.links.byLine && !r.links.direct,
    缺成本: (r) => r.tiers.some((t) => !t.cost),
    缺供應商: (r) => r.mode !== 'make' && !r.vendor,
    全部: () => true,
  };
  const matches = rows.filter((r) =>
    (r.name + r.code + r.tiers.map((t) => t.name).join(' '))
      .toLowerCase()
      .includes(q.trim().toLowerCase()),
  );
  const list = matches.filter(filters[filter]);
  const index = Math.max(
    0,
    list.findIndex((r) => r.id === id),
  );
  const row = list[index];
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    try {
      const error = await saveHealth(form);
      setMessage(error || '已儲存');
      if (!error) select(list[index + 1]?.id ?? '');
    } catch {
      setMessage('無法儲存，請重新核對資料。');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="grid items-start gap-4 px-4 xl:grid-cols-[3fr_2fr]">
      <section className="min-w-0 rounded-2xl border bg-card p-4">
        <input
          disabled={busy}
          className={field}
          aria-label="搜尋商品"
          placeholder="搜尋上架與草稿商品"
          value={q}
          onChange={(e) => {
            search(e.target.value);
            select('');
          }}
        />
        <div className="my-3 flex flex-wrap gap-2">
          {Object.entries(filters).map(([label, test]) => (
            <button
              disabled={busy}
              key={label}
              aria-pressed={filter === label}
              onClick={() => {
                setFilter(label);
                select('');
                setMessage('');
              }}
              className="rounded-lg border px-3 py-2 text-sm aria-pressed:bg-[#ffcf19] aria-pressed:text-black"
            >
              {label} {matches.filter(test).length}
            </button>
          ))}
        </div>
        <div className="max-h-[42vh] divide-y overflow-auto xl:max-h-[65vh]">
          {list.map((r) => (
            <button
              key={r.id}
              disabled={busy}
              aria-pressed={row === r}
              className="flex w-full items-center gap-3 rounded-lg p-3 text-left aria-pressed:bg-amber-50 aria-pressed:text-black"
              onClick={() => {
                select(r.id);
                setMessage('');
              }}
            >
              {r.image && /^https?:\/\//.test(r.image) && (
                <img loading="lazy" alt="" className="size-12 rounded-lg object-cover" src={r.image} />
              )}
              <span className="flex-1 text-sm font-bold">
                {r.name}
                <small className="block font-normal">{r.code}</small>
              </span>
              <span className="text-xs">
                {margin ? r.tiers.length + ' 規格' : r.mode === 'make' ? '接單製作' : r.hasOrderSheet ? '有訂貨表' : r.links.byLine ? r.links.lineReady ? 'LINE 叫貨' : 'LINE 對象待補' : r.links.direct ? '有商品連結' : r.links.contact ? '有聯絡方式' : '缺連結'}
              </span>
            </button>
          ))}
        </div>
        {!list.length && <p>目前沒有符合條件的商品。</p>}
      </section>
      <section className="min-w-0 space-y-3 rounded-2xl border bg-card p-5">
        <p role="status">{message}</p>
        {row && (
          <>
            <h2 className="text-xl font-bold">{row.name}</h2>
            <Link className="inline-block underline" href={'/products/' + row.id}>
              完整商品與規格
            </Link>
            {row.mode && editable && <Link className="ml-4 inline-block underline" prefetch={false} href={'/inventory/supply?product=' + encodeURIComponent(row.id)}>
              供貨方式 · {modeLabel[row.mode]}
            </Link>}
            {row.mode !== 'make' && row.hasOrderSheet && <p className="text-sm font-semibold">廠商已設定訂貨表，可從「備貨與貨源」開啟。</p>}
            {row.mode !== 'make' && row.links.byLine && <p className="text-sm font-semibold">
              {row.links.lineReady ? 'LINE 叫貨' + (row.vendor ? ' · ' + row.vendor : '') : 'LINE 叫貨對象待補'}
            </p>}
            {row.links.direct && <a href={row.links.direct} target="_blank" rel="noreferrer" className="ml-4 underline">{row.links.byLine ? '商品參考頁' : '商品訂購頁'} ↗</a>}
            {row.links.contact && row.links.contact !== row.links.direct && <a href={row.links.contact} target="_blank" rel="noreferrer" className="ml-4 underline">
              {row.links.contactIsLine ? 'LINE 聯絡廠商' : '供應商連結'} ↗
            </a>}
            <p className="text-xs">規格／成本／售價／商品毛利率（未扣運費與折扣）</p>
            {row.tiers.map((t, i) => (
              <div className="flex flex-wrap justify-between gap-2 border-b pb-2 text-sm" key={i}>
                <b>{t.name}</b> {t.cost || '待補'} ／ {t.price} ／{' '}
                {t.cost && t.price > 0 ? (((t.price - t.cost) / t.price) * 100).toFixed(1) + '%' : '—'}
              </div>
            ))}
            {editable && (
              <form key={row.id + row.version} onSubmit={submit}>
                <input type="hidden" name="id" value={row.id} />
                <input type="hidden" name="version" value={row.version} />
                <fieldset disabled={busy} className="space-y-3 text-sm">
                  <label className="block">
                    供應商
                    <select name="vendor" className={field}>
                      <option value="">{row.vendor || '選擇供應商'}（維持原值）</option>
                      {vendors.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block">
                    貨源連結
                    <input className={field} name="url" type="url" placeholder="貼上新網址，留空不變" />
                  </label>
                  {row.simple && (
                    <div className="grid grid-cols-2 gap-3">
                      {['cost', 'price'].map((key, i) => (
                        <label key={key}>
                          {i ? '售價' : '進貨成本'}
                          <input
                            type="number"
                            step=".01"
                            min=".01"
                            placeholder="留空不變"
                            className={field}
                            name={key}
                          />
                        </label>
                      ))}
                    </div>
                  )}
                  <button className="w-full rounded-lg bg-[#ffcf19] py-3 font-bold text-black">
                    {busy ? '儲存中…' : '儲存並查看下一筆'}
                  </button>
                </fieldset>
              </form>
            )}
          </>
        )}
      </section>
    </div>
  );
}
