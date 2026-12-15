import { createHash } from 'node:crypto';
import { previewWeeklyLine, weeklyFlex, type WeeklySnapshot } from './weekly-native';
import { publicPhoto, weeklyPublicFeed } from './weekly-public';

// Server-only simulation. One instance per authenticated cart. No I/O, orders or payments.
// eventId and ownerKey must come from verified LINE / account context, never postback fields.
type Event = { ownerKey: string; eventId: string; data: string };
// Independently reloaded by the server, including on confirmation. eligible means
// published, sellable at this exact standard price and outside conflicting rules.
type Regular = {
  // Trusted catalog memberships. Special campaigns require separate validation.
  categories?: readonly string[];
  productId: string; variantId: string; title: string; variantTitle: string; imageUrl: string;
  priceMinor: number; currency: string; stock: number; eligible: boolean;
};
type Check = {
  catalog?: readonly Regular[];
  snapshot: WeeklySnapshot | null;
  now: number;
  compatible: boolean;
  // Server-confirmed availability net of other channels and shared allocations.
  units: ReadonlyMap<string, number>;
};
type Row = {
  label: string;
  productId: string; variantId: string; quantity: number; revision: string | null; unitMinor: number;
  discountId: string | null;
};
type Item = Omit<Row, 'discountId'> & { restored: boolean; imageUrl: string; previousMinor: number; priceMinor: number };
type Quote = {
  items: Item[]; currency: 'TWD'; subtotalMinor: number; discountMinor: number;
  merchandiseMinor: number; expiresAt: number | null;
};
type Rejection = 'empty' | 'invalid' | 'stale' | 'inactive' | 'stock' | 'stacking' | 'duplicate' | 'conflict';
type Result =
  | Extract<ReturnType<typeof previewWeeklyLine>, { kind: 'reply' }>
  | { kind: Rejection; removals?: { label: string; data: string }[] }
  | { kind: 'removed'; version: number }
  | { kind: 'confirm'; version: number; action: string; quote: Quote }
  | { kind: 'cart' | 'checkout'; version: number; quote: Quote };

const change = /^jd=weekly_qty&v=(0|[1-9]\d*)&variant=([1-9]\d{0,19})&from=([1-9]\d*)&to=(0|[1-9]\d*)$/;
const checkout = /^jd=weekly_checkout&v=(0|[1-9]\d*)$/;
const confirm = /^jd=weekly_confirm&v=(0|[1-9]\d*)&rev=([a-f0-9]{64})$/;
const key = (v: string) => typeof v === 'string' && v.length > 0 && v.trim() === v;

export function parseRegularAdd(data:string) {
  return /^jd=shop_add&variant=([1-9]\d{0,19})&category=(all|treats|toys|gifts|lifestyle|budget|snacks|care|gifts_custom)$/.exec(data);
}

function standardPrice(check: Check, id: string, category = 'all') {
  if (!Array.isArray(check.catalog)) return null;
  const matches = check.catalog.filter((c: Regular) => c?.variantId === id);
  if (matches.length !== 1) return null;
  const c: Regular = matches[0];
  if (category !== 'all' && (!Array.isArray(c.categories) || !c.categories.includes(category))) return null;
  const imageUrl = publicPhoto(c.imageUrl);
  if (!imageUrl || !key(c.productId) || !/^[1-9]\d{0,19}$/.test(c.productId) ||
      !key(c.title) || typeof c.variantTitle !== 'string' || c.eligible !== true ||
      c.currency !== 'TWD' || !Number.isSafeInteger(c.priceMinor) || c.priceMinor <= 0) return null;
  return { productId:c.productId, title:c.title, variantTitle:c.variantTitle, imageUrl,
    priceMinor:c.priceMinor, saleMinor:c.priceMinor, stock:c.stock };
}

// A missing feed alone is never evidence that a discount was withdrawn.
function withdrawn(row: Row, snapshot: WeeklySnapshot | null) {
  const approval = snapshot?.[2];
  const discount = snapshot?.[3];
  if (!row.discountId || approval?.status !== 'revoked' || approval.revision !== row.revision ||
      approval.discountId !== row.discountId || discount?.status !== 'inactive' ||
      discount.id !== row.discountId || discount.currency !== 'TWD' ||
      !Array.isArray(discount.prices)) return false;
  const matches = discount.prices.filter(p => p.variantId === row.variantId);
  return matches.length === 1 && matches[0].productId === row.productId && matches[0].sale === row.unitMinor;
}

// One shared in-memory ledger for tests. A cart rebuild is a new, empty cart.
// The production equivalent needs an atomic owner/binding + generation + event
// check with the cart write. Two independent ledgers cannot prevent replay.
export function createCartLedger() {
  return { sequence:0, owners:new Map<string, { seen:Map<string,string>; generation:number }>() };
}

export function simulateWeeklyCartStore(ledger = createCartLedger()) {
  return (ownerKey: string) => {
    const prior = ledger.owners.get(ownerKey);
    const generation = (prior?.generation ?? 0) + 1;
    const seen = prior?.seen ?? new Map<string,string>();
    ledger.owners.set(ownerKey,{seen,generation});
    return openCart(ownerKey, seen,
      () => ledger.owners.get(ownerKey)?.generation === generation, () => ++ledger.sequence);
  };
}

export function simulateWeeklyCart(ownerKey: string) {
  return simulateWeeklyCartStore()(ownerKey);
}

function openCart(ownerKey: string, seen: Map<string,string>, active: () => boolean, advance: () => number) {
  let version = 0;
  let rows: Row[] = [];
  let pending: string | null = null;

  // One synchronous transition represents a future atomic event + version check.
  // Never reuse a previous checkout quote when LINE redelivers an event.
  return (event: Event, check: Check): Result => {
    const { data, eventId } = event;
    if (!key(ownerKey) || event.ownerKey !== ownerKey || !key(eventId) ||
        !key(data) || data.length > 300) return { kind: 'invalid' };
    if (!active()) return { kind: 'stale' };
    const prior = seen.get(eventId);
    if (prior !== undefined) return { kind: prior === data ? 'duplicate' : 'conflict' };
    seen.set(eventId, data);

    const edit = change.exec(data);
    const pay = checkout.exec(data);
    const accept = confirm.exec(data);
    const add = /^jd=weekly_add&rev=[a-f0-9]{64}&product=[1-9]\d{0,19}&variant=([1-9]\d{0,19})$/.exec(data);
    const regular = parseRegularAdd(data);
    const view = data === 'jd=shop_cart';
    const command = edit || pay || accept;
    if (!view && !command && !add && !regular) return { kind: 'invalid' };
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
        version = advance();
        return { kind: 'removed', version };
      }
      row.quantity = target;
    }
    const blocked = (kind: Rejection): Result => ({
      kind, removals: rows.map(row => ({label:row.label, data:'jd=weekly_qty&v=' + version +
        '&variant=' + row.variantId + '&from=' + row.quantity + '&to=0'})),
    });
    const { snapshot, now, units } = check;
    const feed = snapshot ? weeklyPublicFeed(...snapshot, now) : null;
    if (check.compatible !== true) return blocked('stacking');

    if (regular) {
      const variantId = regular[1];
      const existing = next.find(r => r.variantId === variantId);
      if (existing?.revision || feed?.products.some(p => p.variantId === variantId)) return blocked('conflict');
      const item = standardPrice(check, variantId, regular[2]);
      if (!item) return blocked('inactive');
      if (existing) existing.quantity++;
      else next.push({ label:'', productId:item.productId, variantId, revision:null, discountId:null,
        quantity:1, unitMinor:item.priceMinor });
    }
    if (add) {
      if (!snapshot || !feed) return blocked('inactive');
      const variantId = add[1];
      const existing = next.find(r => r.variantId === variantId);
      if (existing?.revision === null) return blocked('conflict');
      const available = units.get(variantId);
      if (available === undefined || !Number.isSafeInteger(available) ||
          available <= (existing?.quantity ?? 0)) return blocked('stock');
      const offer = previewWeeklyLine({type:'postback', value:data}, snapshot, now, {
        variantId, quantityInCart: existing?.quantity ?? 0, existingLine: existing?.revision ?
          { revision:existing.revision, unitMinor:existing.unitMinor } : null,
        compatible: true, alreadyProcessed: false, sellableUnits: available,
      });
      // The first add may have been repriced since a legacy card was refreshed.
      // Preserve the server's new offer without applying it. If this line is
      // already in the cart, the customer must review its existing quantity
      // and price there instead of being prompted to add another unit.
      if (offer.kind === 'reply') return existing ? {kind:'stale'} : offer;
      if (existing) existing.quantity = offer.quantityAfter;
      else next.push({ label:'', productId: offer.productId, variantId, revision: offer.revision,
        discountId: snapshot[2]!.discountId, quantity: offer.quantityAfter, unitMinor: offer.unitMinor });
    }
    if (!next.length) return { kind: 'invalid' };

    const items: Item[] = [];
    let subtotalMinor = 0;
    let merchandiseMinor = 0;
    let changed = false;
    for (const row of next) {
      const restored = row.revision !== null && withdrawn(row, snapshot);
      const weekly = row.revision !== null && !restored;
      const offer = feed?.products.find(p => p.variantId === row.variantId);
      if (!weekly && offer) return blocked('conflict');
      const item = weekly ? offer : standardPrice(check, row.variantId);
      if (!item || item.productId !== row.productId) return blocked('inactive');
      const stock = 'stock' in item ? item.stock :
        snapshot?.[0].variants.find(v => v.legacyResourceId === row.variantId)?.inventoryQuantity;
      const available = units.get(row.variantId);
      if (stock === undefined || !Number.isSafeInteger(stock) || available === undefined ||
          !Number.isSafeInteger(available) || !Number.isSafeInteger(row.quantity) ||
          row.quantity > Math.min(stock, available)) return blocked('stock');
      subtotalMinor += item.priceMinor * row.quantity;
      merchandiseMinor += item.saleMinor * row.quantity;
      if (!Number.isSafeInteger(subtotalMinor) || !Number.isSafeInteger(merchandiseMinor)) {
        return { kind: 'invalid' };
      }
      const previousMinor = row.unitMinor;
      const revision = weekly ? feed!.revision : null;
      const discountId = weekly ? snapshot![2]!.discountId : null;
      changed ||= row.revision !== revision || row.discountId !== discountId || row.unitMinor !== item.saleMinor;
      row.label = [item.title,item.variantTitle].filter(Boolean).join('｜');
      row.revision = revision;
      row.discountId = discountId;
      row.unitMinor = item.saleMinor;
      items.push({ productId:row.productId, variantId:row.variantId, quantity:row.quantity,
        label:row.label, unitMinor:row.unitMinor, revision, restored, previousMinor,
        imageUrl:item.imageUrl, priceMinor:item.priceMinor });
    }
    const quote: Quote = { items, currency:'TWD', subtotalMinor, merchandiseMinor,
      discountMinor: subtotalMinor - merchandiseMinor,
      expiresAt: items.some(i => i.revision !== null) ? feed!.endsAt : null };
    // Two changes can offset each other. Match the entire quote, not just its total.
    const digest = createHash('sha256').update(JSON.stringify([quote,next])).digest('hex');
    if (changed && (!accept || accept[2] !== digest)) {
      // Do not commit the edit or add. Show only a reprice of the original quantities.
      if (!pay && !accept && !view) return { kind: 'stale' };
      version = advance();
      pending = 'jd=weekly_confirm&v=' + version + '&rev=' + digest;
      return { kind: 'confirm', version, action: pending, quote };
    }
    if (accept && !changed) return { kind: 'stale' };
    if (view) return { kind: 'cart', version, quote };
    pending = null;
    rows = next;
    // Confirmation only updates the cart. Checkout must be requested again.
    version = advance();
    return { kind: pay ? 'checkout' : 'cart', version, quote };
  };
}

type CartScope = { title:string; single?:boolean; control:(data:string)=>string };

// Only an accepted weekly add gets an inline receipt. The existing list stays
// usable. Viewing, editing or repricing always uses the full cart renderer.
export function weeklyCartReply(result:Result, data:string, scope?:CartScope) {
  if (result.kind!=='cart' || !data.startsWith('jd=weekly_add&')) return weeklyCartFlex(result,scope);
  const request=new URLSearchParams(data);
  const added=result.quote.items.find(item=>item.revision!==null && item.revision===request.get('rev') &&
    item.productId===request.get('product') && item.variantId===request.get('variant'));
  if (!added) return weeklyCartFlex(result,scope);
  const count=result.quote.items.reduce((total,item)=>total+item.quantity,0);
  const control=(value:string)=>scope ? scope.control(value) : value;
  const {box,button,action,line,money}=weeklyFlex;
  const label=scope && !scope.single ? '優惠購物車' : '購物車';
  const total='商品小計 '+money(result.quote.merchandiseMinor);
  const compact=(title:string,key:string,primary=false)=>({
    ...button(title,key,primary),flex:1,paddingStart:'6px',paddingEnd:'6px',
  });
  return {
    type:'flex' as const,altText:'已加入 1 件，'+total,
    contents:{type:'bubble',body:box([
      {...line('已加入 1 件','md'),weight:'bold'},
      line(added.label),
      line(label+'共 '+count+' 件・'+total),
    ]),footer:{type:'box',layout:'horizontal',spacing:'sm',contents:[
      compact('繼續看優惠','jd=shop_weekly',true),compact('查看購物車',control('jd=shop_cart')),
    ]}},
    quickReply:{items:[{type:'action',action:action('核對結帳商品',control('jd=weekly_checkout&v='+result.version))}]},
  };
}

// Allow-list the display fields. This is a merchandise review, not payment approval.
export function weeklyCartFlex(result: Result, scope?:CartScope) {
  if (result.kind === 'reply') return result.message;
  const control = (data:string) => scope ? scope.control(data) : data;
  const { box, button, line, money } = weeklyFlex;
  const browse = button('繼續逛街', 'jd=shop_browse');
  const cart = button(scope && !scope.single ? '切換購物車' : '購物車', 'jd=shop_cart');
  const flex = (title: string, body: unknown[], footer: unknown[]) => ({
    type: 'flex' as const, altText: scope ? scope.title + '｜' + title : title,
    contents: { type:'bubble', body:box([
      ...(scope ? [line(scope.title,'sm')] : []),
      {...line(title,'lg'),weight:'bold'}, ...body]),
      footer:box(scope && !footer.includes(cart) ? [...footer,cart] : footer) },
  });
  if (!('quote' in result)) {
    const labels = {
      empty:'購物車目前沒有商品', invalid:'請重新查看購物車', stale:'購物車或優惠已更新，請重新確認',
      inactive:'目前無法確認商品價格，請稍後再試', stock:'目前可售數量不足',
      stacking:'優惠併用條件尚未確認', duplicate:'這次操作已處理', conflict:'請重新確認操作',
      removed:'已移除商品',
    };
    if (result.kind === 'empty') return flex(labels.empty, [], [button('本週優惠','jd=shop_weekly',true),browse]);
    const removals = 'removals' in result ? result.removals ?? [] : [];
    return flex(labels[result.kind], removals.flatMap(r => [line(r.label),button('移除',control(r.data))]), [cart, browse]);
  }
  const { quote, version } = result;
  const confirming = result.kind === 'confirm';
  const review = result.kind === 'checkout';
  const body: unknown[] = [];
  for (const item of quote.items) {
    const qty = item.quantity;
    const edit = (to: number) => control('jd=weekly_qty&v=' + version + '&variant=' + item.variantId +
      '&from=' + qty + '&to=' + to);
    const detail = item.revision === null ? 'jd=shop_product&variant=' + item.variantId + '&category=all'
      : 'jd=weekly_detail&rev=' + item.revision + '&product=' + item.productId + '&variant=' + item.variantId;
    const controls = [button(qty === 1 ? '移除' : '－', edit(qty-1)), button('＋', edit(qty+1))];
    body.push({type:'box',layout:'horizontal',spacing:'md',contents:[
      {type:'image',url:item.imageUrl,size:'60px',aspectMode:'fit',flex:0,
        action:weeklyFlex.action('查看商品詳情',detail)},
      {...box([
        line(item.label),
        line(item.restored && confirming ? '優惠已撤銷，請確認一般售價' : item.revision ? '本週優惠' : '一般售價','xs'),
        ...(confirming ? [line('原購物車單價 ' + money(item.previousMinor),'xs')] : []),
        line(money(item.unitMinor) + ' × ' + qty + ' 件','md'),
      ]),flex:1},
    ]});
    if (!review) body.push({ type:'box', layout:'horizontal', spacing:'sm',
      contents: confirming ? [button('移除',edit(0))] : controls });
  }
  body.push(line('商品原價 ' + money(quote.subtotalMinor)),
    ...(quote.discountMinor ? [line('本週優惠 −' + money(quote.discountMinor))] : []),
    {...line('商品小計 ' + money(quote.merchandiseMinor),'lg'),weight:'bold'},
    ...(quote.expiresAt === null ? [] : [weeklyFlex.deadline(quote.expiresAt)]),
    line('尚未計入運費，未送出訂單。','xs'));
  if (result.kind === 'confirm') return flex('價格或優惠已更新，請重新確認', body,
    [button('確認更新購物車', control(result.action), true),browse]);
  if (review) return flex('核對結帳商品',body,[cart,browse]);
  return flex(scope ? '確認商品與數量' : '購物車',body,
    [button('核對結帳商品',control('jd=weekly_checkout&v='+version),true),browse]);
}
