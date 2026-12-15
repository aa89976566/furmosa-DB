import type { simulateCartSwitch } from './weekly-switch';
import { pendingPreview, type PendingSnapshot } from './weekly-pending';
import { checkoutConversationIntent, normalizeCheckoutText } from './shop-checkout-input';
import { previewWeeklyLine, weeklyFlex } from './weekly-native';
import { type simulateWeeklyCart, weeklyCartFlex, weeklyCartReply } from './weekly-cart';

type Run = ReturnType<typeof simulateWeeklyCart>;
type Check = Parameters<Run>[1];
type Input = {type:'text'|'postback'; value:string};
type Context = {
  ownerKey:string; eventId:string;
  // Verified server context. Never infer cart ownership or mode from LINE payload.
  pending?:()=>Promise<PendingSnapshot | (()=>PendingSnapshot|null)>;
  // Retain the same dispatcher through single/dual transitions. Never infer mode from LINE.
  switchCart?:ReturnType<typeof simulateCartSwitch>;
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
  if (actions.includes('weekly_switch')) return 'switch';
  if (actions.includes('weekly_pending') || actions.includes('weekly_refresh')) return 'pending';
  if (!weekly) {
    if (ownsCart && actions.includes('shop_pay_transfer')) return 'transfer';
    if (ownsCart && actions.includes('shop_add')) return 'cart';
    if (ownsCart && actions.some(a=>['shop_cart','shop_cart_qty','shop_checkout'].includes(a))) return 'view';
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
  const route = classify(input,ctx.weeklyCart || !!ctx.switchCart);
  if (!route) return null;
  if (route === 'reject') return weeklyCartFlex({kind:'invalid'});
  try {
    const resume = route === 'transfer' || (route === 'view' && (ctx.weeklyCart || !!ctx.switchCart) && (input.type === 'text'
      ? checkoutConversationIntent(input.value) === 'resume'
      : input.value === 'jd=shop_checkout'));
    if (route === 'pending' || (resume && ctx.pending)) {
      if (!ctx.pending || input.value.length > 300) return weeklyCartFlex({kind:'stale'});
      const refresh = input.value === 'jd=weekly_refresh';
      const transferRefresh = 'jd=weekly_refresh&scope=transfer';
      const retryTransfer = input.type==='text' ? normalizeCheckoutText(input.value).startsWith('重試轉帳')
        : input.value===transferRefresh;
      const transferScope = route==='transfer' || retryTransfer || input.value.startsWith('jd=weekly_pending&transfers=');
      const retryKey = transferScope ? transferRefresh : 'jd=weekly_refresh';
      const {box,line,button}=weeklyFlex;
      let state:PendingSnapshot|null;
      try {
        const loaded = await ctx.pending();
        state = typeof loaded === 'function' ? loaded() : loaded;
      } catch {
        const altText='暫時無法查詢訂單，請稍後再試。';
        return {type:'flex' as const,altText,contents:{type:'bubble',body:box([line(altText)]),
          footer:box([button('重新查看清單',retryKey,true),button('繼續逛街','jd=shop_browse')])}};
      }
      if (!state || state.verified!==true || state.ownerKey!==ctx.ownerKey) {
        const altText='請重新驗證會員身分後再查看訂單。';
        return {type:'flex' as const,altText,contents:{type:'bubble',body:box([line(altText)]),
          footer:box([button('繼續逛街','jd=shop_browse')])}};
      }
      const target = retryTransfer ? 'jd=weekly_pending&transfers=1'
        : input.type==='text' || refresh ? 'resume' : input.value;
      const card = pendingPreview(state,ctx.ownerKey,target);
      if (card) return card;
      // Expiry of a card page does not establish that a charge failed.
      if ((resume || refresh) && !transferScope && state.orders.some(o=>o.payment.status==='card_open')) {
        const altText='暫時無法確認原訂單，請勿重複付款。';
        return {type:'flex' as const,altText,contents:{type:'bubble',body:box([line(altText)]),
          footer:box([button('重新查看清單',retryKey,true),button('聯繫客服','jd=shop_support')])}};
      }
      // A stale transfer must never substitute the current cart or a different order.
      if (transferScope || (resume && state.orders.some(o=>
          o.payment.status==='transfer' || o.payment.transferReport!==undefined))) {
        const altText='暫時無法確認原訂單，請勿重複轉帳。';
        return {type:'flex' as const,altText,contents:{type:'bubble',body:box([line(altText)]),
          footer:box([button('重新查看清單',retryKey,true),button('聯繫客服','jd=shop_support')])}};
      }
      if (route === 'pending') {
        if (refresh) return weeklyCartFlex({kind:'stale'});
        const altText='這張卡片已失效，請重新查看清單。';
        return {type:'flex' as const,altText,contents:{type:'bubble',body:box([line(altText)]),
          footer:box([button('重新查看清單',retryKey,true),button('查看新購物車','jd=shop_cart')])}};
      }
    }
    if (ctx.switchCart && (route === 'switch' || route === 'view' || route === 'cart' || route === 'transfer')) {
      return await ctx.switchCart(input,ctx);
    }
    if (route === 'switch') return weeklyCartFlex({kind:'stale'});
    const check = await ctx.reload();
    if (!Number.isSafeInteger(check.now)) return weeklyCartFlex({kind:'inactive'});
    if (route === 'cart' || route === 'view' || route === 'transfer') {
      const data = route === 'cart' ? input.value : 'jd=shop_cart';
      return weeklyCartReply(ctx.run({data,ownerKey:ctx.ownerKey,eventId:ctx.eventId},check),data);
    }
    const result = previewWeeklyLine(route === 'list' ? {type:'text',value:'本週優惠'} : input,
      check.snapshot,check.now);
    return result.kind === 'reply' ? result.message : weeklyCartFlex({kind:'invalid'});
  } catch {
    return weeklyCartFlex({kind:'inactive'});
  }
}
