/** Vendor-level shortcuts. No Google account, sharing setting or API token is stored. */
export type VendorSheets = { order: string | null; dispatch: string | null };

const markers = { order: '[HQ訂貨表]', dispatch: '[HQ寄貨明細表]' } as const;
const kinds = ['order', 'dispatch'] as const;
const lines = (notes?: string | null) => (notes ?? '').split(/\r\n|[\r\n\u2028\u2029]/);
const reserved = (line: string) => kinds.some(kind => line.trimStart().startsWith(markers[kind]));

export function googleSheetUrl(input: string): string | null {
  const value = input.trim();
  if (!value) return null;
  const path = /^https:\/\/docs\.google\.com\/spreadsheets\/(?:u\/\d+\/)?d\/([\w-]{1,256})(?:\/(?:edit|view|preview|htmlview))?\/?(?:[?#].*)?$/i;
  const id = value.match(path)?.[1];
  if (!id || value.length > 2048 || /[\s\\<>\u0000-\u001f\u007f]/.test(value)) {
    throw new Error('請貼上 Google 試算表的完整連結');
  }
  const url = new URL(value);
  // Keep only navigation data. Never retain authuser, tokens or sharing parameters.
  const hash = new URLSearchParams(url.hash.slice(1));
  const gid = hash.get('gid') ?? url.searchParams.get('gid');
  const range = hash.get('range') ?? url.searchParams.get('range');
  const location: string[] = [];
  if (gid !== null) {
    if (!/^\d{1,10}$/.test(gid)) throw new Error('請核對 Google 試算表的分頁編號');
    location.push('gid=' + gid);
  }
  if (range !== null) {
    if (!/^(?:\$?[a-z]{1,3}\$?\d+|\$?(?:[a-z]{1,3}(?:\$?\d+)?|\d+):\$?(?:[a-z]{1,3}(?:\$?\d+)?|\d+))$/i.test(range)) {
      throw new Error('請核對試算表的儲存格範圍，或改貼分頁連結');
    }
    location.push('range=' + range);
  }
  return 'https://docs.google.com/spreadsheets/d/' + id + '/edit' + (location.length ? '#' + location.join('&') : '');
}

export function readVendorSheets(notes?: string | null): VendorSheets {
  const sheets: VendorSheets = { order: null, dispatch: null };
  for (const kind of kinds) {
    const matches = lines(notes).map(line => line.trim()).filter(line => line.startsWith(markers[kind]));
    if (matches.length !== 1) continue;
    try {
      sheets[kind] = googleSheetUrl(matches[0].slice(markers[kind].length));
    } catch {
      // Bad legacy data must never become a clickable link or prevent another vendor from loading.
    }
  }
  return sheets;
}

export function visibleVendorNotes(notes?: string | null) {
  return lines(notes).filter(line => !reserved(line)).join('\n').trim() || null;
}

export function vendorNotesForSave(form: FormData, original: string | null, canEditSheets: boolean) {
  function field(key: string) {
    const values = form.getAll(key);
    if (values.length !== 1 || typeof values[0] !== 'string') throw new Error('廠商資料不完整，請重新載入');
    return values[0].trim();
  }
  const text = form.has('notes') ? field('notes') : visibleVendorNotes(original);
  if (lines(text).some(reserved)) throw new Error('請使用廠商表單欄位設定 Google 試算表');
  let saved = lines(original).filter(reserved);
  if (form.has('orderSheetUrl') || form.has('dispatchSheetUrl')) {
    if (!canEditSheets) throw new Error('管理員或倉管才能設定廠商表單');
    const previous = readVendorSheets(original);
    if (saved.length !== kinds.filter(kind => previous[kind]).length) {
      throw new Error('舊有廠商表單重複或格式異常，請先核對原始資料');
    }
    const next: VendorSheets = {
      order: googleSheetUrl(field('orderSheetUrl')),
      dispatch: googleSheetUrl(field('dispatchSheetUrl')),
    };
    saved = kinds.filter(kind => next[kind]).map(kind => markers[kind] + ' ' + next[kind]);
  }
  return [...saved, text].filter(Boolean).join('\n') || null;
}
