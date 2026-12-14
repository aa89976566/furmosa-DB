import { pendingPreview, type PendingSnapshot } from './weekly-pending';
import { checkoutConversationIntent, normalizeCheckoutText } from './shop-checkout-input';
import { previewWeeklyLine, weeklyFlex } from './weekly-native';
import { type simulateWeeklyCart, weeklyCartFlex } from './weekly-cart';

type Run = ReturnType<typeof simulateWeeklyCart>;
type Check = Parameters<Run>[1];
type Input = {type:'text'|'postback'; value:string};
type Context = {
  ownerKey:string; eventId:string;
  // Verified server context. Never infer cart ownership or mode from LINE payload.
  pending?:()=>Promise<PendingSnapshot | (()=>PendingSnapshot|null)>;
  weeklyCart:boolean; run:Run; reload:()=>Promise<Check>;
};

function classify(input:Input, ownsCart:boolean) {
  if (input.type === 'text') {
    const text = normalizeCheckoutText(input.value);
    if (text === '本週優惠' || text === '再看一次本週優惠') return 'list';
    if (ownsCart && (text === '購物車' || text === '查看購物車' || text === '確認金額,繼續結帳' ||
        checkoutConversationIntent(text) === 'resume')) return 'view';
    return null;
  }
  const p = new URLSearchParams(input.value);
  const actions = p.getAll('jd');
  const weekly = actions.some(a=>a === 'shop_weekly' || a.startsWith('weekly_')) ||
    p.getAll('category').some(c=>c.trim().toLowerCase() === 'weekly');
  if (actions.includes('weekly_pending') || actions.includes('weekly_refresh')) return 'pending';
  if (!weekly) {
    if (ownsCart && actions.includes('shop_add')) return 'cart';
    if (ownsCart && actions.some(a=>['shop_cart','shop_cart_qty','shop_checkout','shop_pay_transfer'].includes(a))) return 'view';
    return null;
  }
  if (input.value.length > 300 || new Set(p.keys()).size !== p.size) return 'reject';
  if (/^jd=(?:shop_weekly|shop_category&category=weekly|shop_more&category=weekly&page=[1-9]\d*)$/.test(input.value)) return 'list';
  if (/^jd=weekly_(?:add|qty|checkout|confirm)&/.test(input.value)) return 'cart';
  return 'detail';
}

// Isolated pre-dispatch adapter. Only null permits legacy dispatch.
// Call after signature and identity checks, before #763 catalog and cart handlers.
export async function routeWeekly(input:Input, ctx:Context) {
  const route = classify(input,ctx.weeklyCart);
  if (!route) return null;
  if (route === 'reject') return weeklyCartFlex({kind:'invalid'});
  try {
    const resume = route === 'view' && ctx.weeklyCart && (input.type === 'text'
      ? checkoutConversationIntent(input.value) === 'resume'
      : input.value === 'jd=shop_checkout' || input.value.startsWith('jd=shop_pay_transfer&'));
    if (route === 'pending' || (resume && ctx.pending)) {
      if (!ctx.pending || input.value.length > 300) return weeklyCartFlex({kind:'stale'});
      const refresh = input.value === 'jd=weekly_refresh';
      const {box,line,button}=weeklyFlex;
      let state:PendingSnapshot|null;
      try {
        const loaded = await ctx.pending();
        state = typeof loaded === 'function' ? loaded() : loaded;
      } catch {
        const altText='暫時無法查詢訂單，請稍後再試。';
        return {type:'flex' as const,altText,contents:{type:'bubble',body:box([line(altText)]),
          footer:box([button('重新查看清單','jd=weekly_refresh',true),button('繼續逛街','jd=shop_browse')])}};
      }
      if (!state || state.verified!==true || state.ownerKey!==ctx.ownerKey) {
        const altText='請重新驗證會員身分後再查看訂單。';
        return {type:'flex' as const,altText,contents:{type:'bubble',body:box([line(altText)]),
          footer:box([button('繼續逛街','jd=shop_browse')])}};
      }
      const card = pendingPreview(state,ctx.ownerKey,
        input.type==='text' || refresh ? 'resume' : input.value);
      if (card) return card;
      if (route === 'pending') {
        if (refresh) return weeklyCartFlex({kind:'stale'});
        const altText='這張卡片已失效，請重新查看清單。';
        return {type:'flex' as const,altText,contents:{type:'bubble',body:box([line(altText)]),
          footer:box([button('重新查看清單','jd=weekly_refresh',true),button('查看新購物車','jd=shop_cart')])}};
      }
    }
    const check = await ctx.reload();
    if (!Number.isSafeInteger(check.now)) return weeklyCartFlex({kind:'inactive'});
    if (route === 'cart' || route === 'view') {
      const data = route === 'view' ? 'jd=shop_cart' : input.value;
      return weeklyCartFlex(ctx.run({data,ownerKey:ctx.ownerKey,eventId:ctx.eventId},check));
    }
    const result = previewWeeklyLine(route === 'list' ? {type:'text',value:'本週優惠'} : input,
      check.snapshot,check.now);
    return result.kind === 'reply' ? result.message : weeklyCartFlex({kind:'invalid'});
  } catch {
    return weeklyCartFlex({kind:'inactive'});
  }
}

