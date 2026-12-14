import { previewWeeklyLine, weeklyFlex, type WeeklySnapshot } from './weekly-native';
import { weeklyPublicFeed } from './weekly-public';

// Server-only simulation. One instance per authenticated cart. No I/O, orders or payments.
// eventId and ownerKey must come from verified LINE / account context, never postback fields.
type Event = { ownerKey: string; eventId: string; data: string };
type Check = {
  snapshot: WeeklySnapshot | null;
  now: number;
  compatible: boolean;
  // Server-confirmed availability net of other channels and shared allocations.
  units: ReadonlyMap<string, number>;
};
type Row = {
  label: string;
  productId: string; variantId: string; quantity: number; revision: string; unitMinor: number;
};
type Item = Row & { imageUrl: string; previousMinor: number; priceMinor: number };
type Quote = {
  items: Item[]; currency: 'TWD'; subtotalMinor: number; discountMinor: number;
  merchandiseMinor: number; expiresAt: number;
};
type Rejection = 'empty' | 'invalid' | 'stale' | 'inactive' | 'stock' | 'stacking' | 'duplicate' | 'conflict';
type Result =
  | { kind: Rejection; removals?: { label: string; data: string }[] }
  | { kind: 'removed'; version: number }
  | { kind: 'confirm'; version: number; action: string; quote: Quote }
  | { kind: 'cart' | 'checkout'; version: number; quote: Quote };

const change = /^jd=weekly_qty&v=(0|[1-9]\d*)&variant=([1-9]\d{0,19})&from=([1-9]\d*)&to=(0|[1-9]\d*)$/;
const checkout = /^jd=weekly_checkout&v=(0|[1-9]\d*)$/;
const confirm = /^jd=weekly_confirm&v=(0|[1-9]\d*)&rev=([a-f0-9]{64})$/;
const key = (v: string) => typeof v === 'string' && v.length > 0 && v.trim() === v;

export function simulateWeeklyCart(ownerKey: string) {
  let version = 0;
  let rows: Row[] = [];
  let pending: string | null = null;
  const seen = new Map<string, string>();

  // One synchronous transition represents a future atomic event + version check.
  // Never reuse a previous checkout quote when LINE redelivers an event.
  return (event: Event, check: Check): Result => {
    const { data, eventId } = event;
    if (!key(ownerKey) || event.ownerKey !== ownerKey || !key(eventId) ||
        !key(data) || data.length > 300) return { kind: 'invalid' };
    const prior = seen.get(eventId);
    if (prior !== undefined) return { kind: prior === data ? 'duplicate' : 'conflict' };
    seen.set(eventId, data);

    const edit = change.exec(data);
    const pay = checkout.exec(data);
    const accept = confirm.exec(data);
    const add = /^jd=weekly_add&rev=[a-f0-9]{64}&product=[1-9]\d{0,19}&variant=([1-9]\d{0,19})$/.exec(data);
    const view = data === 'jd=shop_cart';
    const command = edit || pay || accept;
    if (!view && !command && !add) return { kind: 'invalid' };
    if (view && !rows.length) return { kind: 'empty' };
    if (command && Number(command[1]) !== version) return { kind: 'stale' };
    if (accept && pending !== data) return { kind: 'stale' };

    const next = rows.map(row => ({ ...row }));
    if (edit) {
      const row = next.find(r => r.variantId === edit[2]);
      const target = Number(edit[4]);
      if (!row || row.quantity !== Number(edit[3])) return { kind: 'stale' };
      if (!Number.isSafeInteger(target) || (target !== 0 && Math.abs(target - row.quantity) !== 1)) {
        return { kind: 'invalid' };
      }
      // Customers can remove an expired line even when current pricing is unavailable.
      if (target === 0) {
        rows = next.filter(r => r !== row);
        pending = null;
        return { kind: 'removed', version: ++version };
      }
      row.quantity = target;
    }
    const blocked = (kind: Rejection): Result => ({
      kind, removals: rows.map(row => ({label:row.label, data:'jd=weekly_qty&v=' + version +
        '&variant=' + row.variantId + '&from=' + row.quantity + '&to=0'})),
    });
    const { snapshot, now, units } = check;
    if (!snapshot) return blocked('inactive');
    const feed = weeklyPublicFeed(...snapshot, now);
    if (!feed) return blocked('inactive');
    if (check.compatible !== true) return blocked('stacking');

    if (add) {
      const variantId = add[1];
      const existing = next.find(r => r.variantId === variantId);
      const available = units.get(variantId);
      if (available === undefined || !Number.isSafeInteger(available) ||
          available <= (existing?.quantity ?? 0)) return blocked('stock');
      const offer = previewWeeklyLine({type:'postback', value:data}, snapshot, now, {
        variantId, quantityInCart: existing?.quantity ?? 0, existingLine: existing ?? null,
        compatible: true, alreadyProcessed: false, sellableUnits: available,
      });
      if (offer.kind !== 'quote') return { kind: 'stale' };
      if (existing) existing.quantity = offer.quantityAfter;
      else next.push({ label:'', productId: offer.productId, variantId, revision: offer.revision,
        quantity: offer.quantityAfter, unitMinor: offer.unitMinor });
    }
    if (!next.length) return { kind: 'invalid' };

    const items: Item[] = [];
    let subtotalMinor = 0;
    let merchandiseMinor = 0;
    let changed = false;
    for (const row of next) {
      const item = feed.products.find(p => p.productId === row.productId && p.variantId === row.variantId);
      if (!item) return blocked('inactive');
      const stock = snapshot[0].variants.find(v => v.legacyResourceId === row.variantId)?.inventoryQuantity;
      const available = units.get(row.variantId);
      if (stock === undefined || available === undefined || !Number.isSafeInteger(available) ||
          row.quantity > Math.min(stock, available)) return blocked('stock');
      subtotalMinor += item.priceMinor * row.quantity;
      merchandiseMinor += item.saleMinor * row.quantity;
      if (!Number.isSafeInteger(subtotalMinor) || !Number.isSafeInteger(merchandiseMinor)) {
        return { kind: 'invalid' };
      }
      const previousMinor = row.unitMinor;
      changed ||= row.revision !== feed.revision || row.unitMinor !== item.saleMinor;
      row.label = [item.title,item.variantTitle].filter(Boolean).join('｜');
      row.revision = feed.revision;
      row.unitMinor = item.saleMinor;
      items.push({ ...row, previousMinor, imageUrl: item.imageUrl, priceMinor: item.priceMinor });
    }
    const quote: Quote = { items, currency:'TWD', subtotalMinor, merchandiseMinor,
      discountMinor: subtotalMinor - merchandiseMinor, expiresAt: feed.endsAt };
    if (changed && (!accept || accept[2] !== feed.revision)) {
      // Do not commit the edit or add. Show only a reprice of the original quantities.
      if (!pay && !accept && !view) return { kind: 'stale' };
      pending = 'jd=weekly_confirm&v=' + (++version) + '&rev=' + feed.revision;
      return { kind: 'confirm', version, action: pending, quote };
    }
    if (accept && (!changed || accept[2] !== feed.revision)) return { kind: 'stale' };
    if (view) return { kind: 'cart', version, quote };
    pending = null;
    rows = next;
    // Confirmation only updates the cart. Checkout must be requested again.
    return { kind: pay ? 'checkout' : 'cart', version: ++version, quote };
  };
}

// Allow-list the display fields. This is a merchandise review, not payment approval.
export function weeklyCartFlex(result: Result) {
  const { box, button, line, money } = weeklyFlex;
  const browse = button('繼續逛街', 'jd=shop_browse');
  const cart = button('購物車', 'jd=shop_cart');
  const flex = (title: string, body: unknown[], footer: unknown[]) => ({
    type: 'flex' as const, altText: title,
    contents: { type:'bubble', body:box([{...line(title,'lg'),weight:'bold'}, ...body]), footer:box(footer) },
  });
  if (!('quote' in result)) {
    const labels = {
      empty:'購物車目前沒有本週優惠商品', invalid:'請重新查看購物車', stale:'購物車或優惠已更新，請重新確認',
      inactive:'目前無法使用本週優惠，未改按原價結帳', stock:'目前可售數量不足',
      stacking:'優惠併用條件尚未確認', duplicate:'這次操作已處理', conflict:'請重新確認操作',
      removed:'已移除商品',
    };
    if (result.kind === 'empty') return flex(labels.empty, [], [button('本週優惠','jd=shop_weekly',true),browse]);
    const removals = 'removals' in result ? result.removals ?? [] : [];
    return flex(labels[result.kind], removals.flatMap(r => [line(r.label),button('移除',r.data)]), [cart, browse]);
  }
  const { quote, version } = result;
  const confirming = result.kind === 'confirm';
  const review = result.kind === 'checkout';
  const body: unknown[] = [];
  for (const item of quote.items) {
    const qty = item.quantity;
    const edit = (to: number) => 'jd=weekly_qty&v=' + version + '&variant=' + item.variantId +
      '&from=' + qty + '&to=' + to;
    const detail = 'jd=weekly_detail&rev=' + item.revision + '&product=' + item.productId + '&variant=' + item.variantId;
    const controls = [button(qty === 1 ? '移除' : '－', edit(qty-1)), button('＋', edit(qty+1))];
    body.push({type:'box',layout:'horizontal',spacing:'md',contents:[
      {type:'image',url:item.imageUrl,size:'60px',aspectMode:'fit',flex:0,
        action:weeklyFlex.action('查看商品詳情',detail)},
      {...box([
        line(item.label),
        ...(confirming ? [line('原購物車單價 ' + money(item.previousMinor),'xs')] : []),
        line(money(item.unitMinor) + ' × ' + qty + ' 件','md'),
      ]),flex:1},
    ]});
    if (!review) body.push({ type:'box', layout:'horizontal', spacing:'sm',
      contents: confirming ? [button('移除',edit(0))] : controls });
  }
  body.push(line('商品原價 ' + money(quote.subtotalMinor)),
    line('本週優惠 −' + money(quote.discountMinor)),
    {...line('商品小計 ' + money(quote.merchandiseMinor),'lg'),weight:'bold'},
    weeklyFlex.deadline(quote.expiresAt),
    line('尚未計入運費，未送出訂單。','xs'));
  if (result.kind === 'confirm') return flex('優惠已更新，請確認新價格', body,
    [button('確認更新購物車', result.action, true),browse]);
  if (review) return flex('核對結帳商品',body,[cart,browse]);
  return flex('本週優惠購物車',body,
    [button('核對結帳商品','jd=weekly_checkout&v='+version,true),browse]);
}
