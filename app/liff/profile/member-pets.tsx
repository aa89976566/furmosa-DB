'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Camera, Cat, Check, ChevronLeft, Dog, Fish, PawPrint, PencilLine, Plus, Rabbit } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PET_SPECIES_OPTIONS, resolvePetSpeciesLabel } from '@/lib/customers/pet-fields';
import {
  ageLabel, emptyPet, petChoiceLabel, PET_LIMIT, PET_ROUTE, petSchema, taipeiDay,
  type MemberPet, type PetCommand, type PetData, type PetList,
} from '@/lib/customers/member-pets';

const field = 'h-12 min-w-0 w-full rounded-2xl border-2 border-[#b8d3f0] bg-white px-3 text-base text-[#17345f] focus-visible:ring-[#2368b5]';
const primary = 'min-h-12 rounded-full bg-[#1d549a] px-5 text-base font-bold text-white hover:bg-[#17345f]';
const secondary = 'min-h-11 rounded-full border-2 border-[#b8d3f0] bg-white px-4 font-bold text-[#17345f] hover:bg-[#fff7d7]';

async function thumbnail(file: File) {
  if (!['image/jpeg','image/webp','image/png'].includes(file.type) || file.size > 10 * 1024 * 1024)
    throw new Error('請選擇 10 MB 以內的 JPG、PNG 或 WebP 照片。');
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 320;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error();
    const size = Math.min(image.naturalWidth, image.naturalHeight);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, 320, 320);
    ctx.drawImage(image, (image.naturalWidth-size)/2, (image.naturalHeight-size)/2, size, size, 0, 0, 320, 320);
    const jpeg = canvas.toDataURL('image/jpeg', 0.8);
    return jpeg.length > 110000 ? canvas.toDataURL('image/jpeg', 0.58) : jpeg;
  } catch {
    throw new Error('這張照片讀不到，請換一張。');
  } finally { URL.revokeObjectURL(url); }
}

export class ReloadNeeded extends Error {}
export class RetrySave extends Error {}
async function send(idToken: string, command: PetCommand, signal?: AbortSignal): Promise<PetList> {
  const response = await fetch('/api/line/liff/pets', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    cache: 'no-store', signal, body: JSON.stringify({ idToken, command }),
  });
  if (response.status === 401) throw new ReloadNeeded('LINE 登入已過期，請重新開啟。');
  if (response.status === 403) throw new ReloadNeeded('會員綁定需要確認，請聯絡匠寵客服。');
  if (response.status === 422) throw new RetrySave('照片無法處理，請更換照片或先移除照片。');
  if (response.status === 409) throw new ReloadNeeded('檔案已經更新，請重新載入再編輯。');
  if (response.status === 429) throw new RetrySave('操作有點快，請稍後再試。');
  if (!response.ok) throw new Error('暫時無法處理，請稍後再試。');
  return response.json();
}

function Avatar({ pet }: { pet: PetData }) {
  const Icon = pet.species === 'dog' ? Dog : pet.species === 'cat' ? Cat :
    pet.species === 'rabbit' ? Rabbit : pet.species === 'fish' ? Fish : PawPrint;
  return pet.photo ? (
    // Local, private JPEG. Never send it to an image proxy.
    // eslint-disable-next-line @next/next/no-img-element
    <img alt={pet.name + '的照片'} src={pet.photo} width={80} height={80}
      className="h-20 w-20 shrink-0 rounded-[26px] border-2 border-white object-cover" />
  ) : (
    <span aria-hidden className="grid h-20 w-20 shrink-0 -rotate-3 place-items-center rounded-[26px] bg-[#ffda54] text-3xl font-black text-[#17345f]">
      {pet.name || pet.species ? <Icon size={42} strokeWidth={1.7}/> : <Camera size={28} />}
    </span>
  );
}

function Card({ pet, label, edit }: { pet: MemberPet; label: string; edit: () => void }) {
  const age = pet.birthday ? ageLabel(pet.birthday) : pet.estimatedAge == null
    ? '' : pet.estimatedAge === 0 ? '未滿 1 歲' : '約 ' + pet.estimatedAge + ' 歲';
  const about = [pet.species === 'other' && pet.other ? pet.other : resolvePetSpeciesLabel(pet.species, pet.other), pet.breed, age].filter(Boolean).join(' · ');
  return (
    <article className="flex min-w-0 flex-col rounded-[28px] border-2 border-[#91bdf3] bg-white p-5 text-[#17345f] shadow-[4px_5px_0_#ffd84d]">
      <div className="flex items-center gap-4">
        <Avatar pet={pet} />
        <div className="min-w-0 flex-1 break-words">
          <h3 className="text-xl font-black">{pet.name || '還沒取名'}</h3>
          <p className="mt-1 text-sm leading-6 text-[#52677e]">{about || '補上種類和生日，方便記錄年齡。'}</p>
        </div>
      </div>
      <dl className="my-4 grid flex-1 grid-cols-2 gap-3 rounded-2xl bg-[#eff6ff] p-4 text-sm">
        <div><dt>生日</dt><dd className="mt-1 font-bold">{pet.birthday?.replaceAll('-', '/') || '尚未填寫'}</dd></div>
        <div><dt>體重</dt><dd className="mt-1 font-bold">{pet.weight ? pet.weight + ' kg' : '尚未填寫'}</dd></div>
        <div className={'col-span-2 min-w-0 rounded-xl px-3 py-2 ' + (pet.allergies ? 'bg-[#fff1d2] text-[#803d11]' : 'bg-white/70 text-[#52677e]')}>
          <dt className="text-xs">過敏食材</dt>
          <dd className="mt-1 break-words font-bold">{pet.allergies || '尚未填寫'}</dd>
        </div>
      </dl>
      <Button type="button" className={secondary + ' w-full'} onClick={edit} aria-label={'編輯' + label + '的資料'}>
        <PencilLine size={17} />編輯資料
      </Button>
    </article>
  );
}

export function PetBook({ idToken }: { idToken: string }) {
  const request = useCallback((command: PetCommand, signal?: AbortSignal) =>
    send(idToken, command, signal), [idToken]);
  return <PetBookView key={idToken} request={request} reloadHref={PET_ROUTE}
    notice="這裡會帶入你用這個 LINE 帳號登記過的毛孩。"
    footer={<nav className="flex flex-wrap justify-between gap-3 text-sm font-bold text-[#2368b5]">
      <a className="py-3" href="/liff/refill?view=profile">LINE 會員中心</a>
      <a className="py-3" href="https://account.furmosa.com/orders">官網訂單</a>
    </nav>} />;
}

type BookProps = {
  request: (command: PetCommand, signal?: AbortSignal) => Promise<PetList>;
  reloadHref: string;
  notice: ReactNode | ((linked: boolean) => ReactNode);
  footer?: ReactNode;
};

// Remount for each authenticated account. Keep drafts and photos in memory only.
export function PetBookView({ request, notice, footer, reloadHref }: BookProps) {
  const [selected, setSelected] = useState('');
  const [estimate, setEstimate] = useState('');
  const [usingAge, setUsingAge] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [book, setBook] = useState<PetList | null>(null);
  const [draft, setDraft] = useState<PetData | null>(null);
  const [editId, setEditId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [reload, setReload] = useState(false);
  const [message, setMessage] = useState('');
  const editor = useRef<HTMLHeadingElement>(null);
  const pending = useRef(false);

  useEffect(() => {
    const abort = new AbortController();
    request({ action: 'list' }, abort.signal).then(result => {
      if (!abort.signal.aborted) setBook(result);
    }).catch(error => {
      if (!abort.signal.aborted) {
        setProblem(error instanceof Error && (error instanceof ReloadNeeded || error instanceof RetrySave) ? error.message : '目前讀不到毛孩資料，請稍後再試。');
        setReload(true);
      }
    });
    return () => abort.abort();
  }, [request]);

  const editing = !!draft;
  useEffect(() => { if (editing) editor.current?.focus(); }, [editing]);

  function begin(pet?: MemberPet) {
    setProblem(''); setMessage(''); setEditId(pet?.id ?? null);
    setExpanded(!!pet);
    setEstimate(pet?.estimatedAge == null ? '' : String(pet.estimatedAge));
    setUsingAge(!pet?.birthday && pet?.estimatedAge != null);
    if (!pet) { setDraft({ ...emptyPet }); return; }
    const { name, species, other, breed, weight, birthday, allergies, photo } = pet;
    setDraft({ name, species, other, breed, weight, birthday, allergies, photo });
  }

  function update(key: keyof PetData, value: string) {
    setDraft(old => old && { ...old, [key]: value });
    setProblem('');
  }

  async function pick(file?: File) {
    if (!file || pending.current) return;
    pending.current = true; setBusy(true);
    try { update('photo', await thumbnail(file)); }
    catch (error) { setProblem((error as Error).message); }
    finally { pending.current = false; setBusy(false); }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!book || pending.current || reload) return;
    if (!draft) return;
    if (usingAge && estimate && (!/^\d{1,3}$/.test(estimate) || Number(estimate) > 200)) {
      setProblem('約略年齡請填 0 到 200 的整數，或先留白。'); setExpanded(true); return;
    }
    const valid = petSchema.safeParse({ ...draft, birthday: usingAge ? '' : draft.birthday });
    if (!valid.success) { setExpanded(true); setProblem(valid.error.issues[0].message); return; }
    pending.current = true; setBusy(true); setProblem('');
    try {
      const updated = await request({ action: 'save', id: editId, version: book.version, pet: valid.data,
        estimatedAge: usingAge && estimate !== '' ? Number(estimate) : null });
      if (!editId) setSelected('');
      setBook(updated); setDraft(null); setMessage('已儲存「' + valid.data.name + '」的資料。');
    } catch (error) {
      setProblem(error instanceof Error && (error instanceof ReloadNeeded || error instanceof RetrySave) ? error.message : '尚未確認儲存成功，請重新載入確認。');
      setReload(!(error instanceof RetrySave));
    } finally { pending.current = false; setBusy(false); }
  }

  const alert = problem && <div role="alert" className="rounded-2xl bg-[#fff1e9] p-4 text-sm text-[#8b3314]">
    {problem}{reload && <a className="ml-2 font-bold underline" href={reloadHref}>重新載入</a>}
  </div>;

  if (!book) return alert || <p role="status">正在讀取毛孩資料…</p>;
  if (!draft) return (
    <div className="space-y-5">
      {notice && <div className="text-sm leading-6 text-[#435c79]">{typeof notice === 'function' ? notice(!!book.linked) : notice}</div>}
      {book.pets.length > 1 && <div role="group" aria-label="選擇毛孩" className="flex flex-wrap gap-2">
        {[null, ...book.pets].map(p => (
          <button key={p?.id ?? ''} type="button" aria-pressed={selected === (p?.id ?? '')} onClick={() => setSelected(p?.id ?? '')}
            className={'min-h-11 max-w-full break-words rounded-full border-2 px-4 py-2 text-sm font-bold ' +
              (selected === (p?.id ?? '') ? 'border-[#17345f] bg-[#17345f] text-white' : 'border-[#b8d3f0] bg-white text-[#17345f]')}>
            {p ? petChoiceLabel(p, book.pets) : '全部（' + book.pets.length + '）'}
          </button>
        ))}
      </div>}
      {message && <p role="status" className="flex items-center gap-2 text-sm"><Check size={18}/>{message}</p>}
      {book.pets.length === 0 && <div className="rounded-[28px] border-2 border-[#91bdf3] bg-white px-5 py-7 text-center shadow-[4px_5px_0_#ffd84d]">
        <h2 className="text-xl font-black">家裡的第一位毛孩叫什麼？</h2>
        <p className="mt-2 text-sm leading-6">先填名字就好，照片、生日和吃了會過敏的食材都能之後再補。</p>
      </div>}
      {book.pets.length > 0 && <div className={'grid gap-5 ' + (!selected && book.pets.length > 1 ? 'md:grid-cols-2' : '')}>
        {book.pets.filter(pet => !selected || pet.id === selected).map(pet => <Card key={pet.id} pet={pet} label={petChoiceLabel(pet, book.pets)} edit={() => begin(pet)}/>)}
      </div>}
      {book.pets.length < PET_LIMIT && <Button className={primary + ' w-full'} onClick={() => begin()}><Plus size={19}/>新增毛孩</Button>}
      {footer}
    </div>
  );

  return (
    <form onSubmit={save} onInvalid={() => setExpanded(true)} className="mx-auto max-w-xl rounded-[28px] border-2 border-[#91bdf3] bg-white p-5 text-[#17345f] shadow-[4px_5px_0_#ffd84d]">
      <h2 ref={editor} tabIndex={-1} className="mb-5 text-xl font-black">{editId ? '編輯毛孩資料' : '新增毛孩'}</h2>
      <p className="mb-4 text-sm leading-6 text-[#52677e]">先填名字就能儲存，其他資料隨時都能補。</p>
      <fieldset disabled={busy || reload} className="grid min-w-0 gap-4 text-sm font-bold sm:grid-cols-2">
        <div className="flex items-center gap-4 sm:col-span-2">
          <Avatar pet={draft} />
          <div className="flex flex-col items-start">
            <label className="relative cursor-pointer rounded-full bg-[#eff6ff] px-4 py-3 focus-within:ring-2">
              {draft.photo ? '更換照片' : '選擇照片'}
              <input type="file" className="sr-only" accept="image/jpeg,image/png,image/webp" onChange={event => {
                void pick(event.target.files?.[0]); event.target.value = '';
              }} />
            </label>
            {draft.photo && <button className="min-h-11 px-2 underline" type="button" onClick={() => update('photo', '')}>移除照片</button>}
          </div>
        </div>
        <label className="space-y-1.5">毛孩名字（必填）<Input className={field} required maxLength={80} value={draft.name} onChange={e => update('name', e.target.value)} /></label>
        <label className="space-y-1.5">種類
          <select className={field + ' mt-1.5 block'} value={draft.species} onChange={e => update('species', e.target.value)}>
            <option value="">尚未填寫</option>
            {PET_SPECIES_OPTIONS.map(item => <option key={item.code} value={item.code}>{item.label}</option>)}
          </select>
        </label>
        {draft.species === 'other' && <label className="space-y-1.5">其他種類<Input className={field} required maxLength={50} value={draft.other} onChange={e => update('other', e.target.value)} /></label>}
        <button type="button" aria-expanded={expanded} aria-controls="pet-details"
          className="flex min-h-12 items-center justify-between border-t border-[#c7ddf6] text-left text-[#1d549a] sm:col-span-2"
          onClick={() => setExpanded(!expanded)}>品種、生日、體重與過敏食材 <span aria-hidden>{expanded ? '−' : '＋'}</span></button>
        <div id="pet-details" hidden={!expanded} className={expanded ? 'grid min-w-0 gap-4 sm:col-span-2 sm:grid-cols-2' : 'hidden'}>
        <label className="space-y-1.5">品種<Input className={field} maxLength={80} value={draft.breed} onChange={e => update('breed', e.target.value)} /></label>
        <div className="min-w-0">
          {usingAge ? <label className="space-y-1.5">約略年齡（歲）<Input className={field} inputMode="numeric"
            maxLength={3} value={estimate} placeholder="例如 11" onChange={e => { setEstimate(e.target.value); setProblem(''); }}/></label> :
            <label className="space-y-1.5">生日<Input className={field} type="date" min="1800-01-01" max={taipeiDay()} value={draft.birthday} onChange={e => update('birthday', e.target.value)} /></label>}
          <button className="min-h-11 text-sm font-medium text-[#1d549a] underline" type="button"
            onClick={() => {setUsingAge(!usingAge); setProblem('');}}>{usingAge ? '改填生日' : '不確定生日？改填約略年齡'}</button>
          {usingAge && draft.birthday && <p className="font-normal text-[#803d11]">儲存後會以約略年齡取代原本的生日。</p>}
        </div>
        <label className="space-y-1.5">體重（公斤）<Input className={field} inputMode="decimal" placeholder="例如 3.25" maxLength={7} value={draft.weight} onChange={e => update('weight', e.target.value)} /></label>
        <label className="space-y-1.5 sm:col-span-2">過敏食材<Input className={field} maxLength={250} placeholder="例如 雞肉、牛奶" value={draft.allergies} onChange={e => update('allergies', e.target.value)} /></label>
        </div>
      </fieldset>
      <div className="mt-5 space-y-3" aria-live="polite">
        {alert}
        <div className="flex gap-2">
          <Button type="button" disabled={busy} className={secondary} onClick={() => {setDraft(null);setProblem('');setReload(false);}}><ChevronLeft size={16}/>取消</Button>
          <Button type="submit" className={primary + ' flex-1'} disabled={busy || reload}>{busy ? '處理中…' : '儲存資料'}</Button>
        </div>
      </div>
    </form>
  );
}
