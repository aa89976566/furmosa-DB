import { randomUUID } from 'node:crypto';
import { parseRegularAdd, type simulateWeeklyCart, weeklyCartFlex, weeklyCartReply } from './weekly-cart';
import { weeklyFlex } from './weekly-native';
import { createCartEventReceipts, type CartReceiptStore } from './weekly-receipts';

type Run = ReturnType<typeof simulateWeeklyCart>;
type Side = 'regular' | 'weekly';
type Mode = Side | 'both' | 'empty';
type Snapshot = {verified:boolean; ownerKey:string; revision:string};
type Pair = Record<Side,Run> & {
  ownerKey:string;
  // Re-read the authenticated binding/session and both cart versions synchronously.
  // Null when revoked or replaced. Never recycle a pair revision after a rebuild.
  current:()=>Snapshot | null;
};
type Session = Omit<Pair,'current'> & {current:()=> (Snapshot & {mode:Mode}) | null};
type Context = {ownerKey:string; eventId:string; reload:()=>Promise<Parameters<Run>[1]>};
type Command = {side:Side; data:string; revision:string};
const view = 'jd=shop_cart';
const valid = (s:string)=>typeof s==='string' && s.length>0 && s.trim()===s;

// Isolated two-cart preview. One instance per verified session, shared by its events.
// Only the latest card has actionable controls. LINE never chooses the backing store.
export function simulateCartSwitch(pair:Pair) {
  return createCartSessions()({...pair,current:()=>{
    const active=pair.current();
    return active && {...active,mode:'both'};
  }});
}

type Screen = {ticket:number; controls:Map<string,Command>};
const emptyScreen=():Screen=>({ticket:0,controls:new Map()});

// One trusted authority per simulation. Begin once after login, then attach
// individual workers using a server-only handle. Neither the handle nor the
// commands are checkpointed. On restart all old screen keys must expire.
export function createCartControlStore(receipts:CartReceiptStore) {
  const owners=new Map<string,{handle:string;screen:Screen}>();
  function begin(owner:string) {
    if (!valid(owner)) throw Error('invalid cart owner');
    const handle=randomUUID();
    owners.get(owner)?.screen.controls.clear();
    owners.set(owner,{handle,screen:emptyScreen()});
    return handle;
  }
  function end(owner:string,handle:string) {
    const state=owners.get(owner);
    if (!state || state.handle!==handle) return false;
    state.screen.controls.clear();
    return owners.delete(owner);
  }
  function attach(pair:Session,handle:string) {
    const owner=pair.ownerKey, state=owners.get(owner);
    const screen=state && state.handle===handle ? state.screen : emptyScreen();
    return dispatch(pair,receipts,screen,()=>owners.get(owner)?.screen===screen);
  }
  return {begin,end,attach};
}

// Compatibility path for a single worker. Do not call this per event.
export function createCartSessions(receipts:CartReceiptStore=createCartEventReceipts()) {
  const store=createCartControlStore(receipts);
  return (pair:Session)=>{
    return store.attach(pair,store.begin(pair.ownerKey));
  };
}

function dispatch({ownerKey,regular,weekly,current}:Session,receipts:CartReceiptStore,
                  screen:Screen,active:()=>boolean) {
  const {controls}=screen;
  function snapshot() {
    const state=current();
    if (!active() || state?.verified!==true || state.ownerKey!==ownerKey ||
        !valid(state.revision) || !['regular','weekly','both','empty'].includes(state.mode)) return null;
    return {mode:state.mode,version:JSON.stringify([state.mode,state.revision])};
  }
  function issue(side:Side,data:string,version:string) {
    const key='jd=weekly_switch&key='+randomUUID();
    controls.set(key,{side,data,revision:version});
    return key;
  }
  function menu(data:string,version:string) {
    const {box,line,button}=weeklyFlex;
    const add=data!==view;
    const title=add?'要加入哪一台購物車？':'想查看哪一台購物車？';
    const verb=add?'加入':'查看';
    return {type:'flex' as const,altText:title,contents:{type:'bubble',
      body:box([{...line(title,'lg'),weight:'bold'},line('兩台購物車分開保留，商品不會自動合併。')]),
      footer:box([button(verb+'一般購物車',issue('regular',data,version)),
        button(verb+'優惠購物車',issue('weekly',data,version),true),button('繼續逛街','jd=shop_browse')])}};
  }
  // Only use this BEFORE invoking a cart. A fresh event may re-read the
  // selected cart, never replay an add, edit, confirmation or checkout.
  function priceUnavailable(side:Side,version:string) {
    const {box,line,button}=weeklyFlex;
    const altText='目前無法確認商品價格，購物車未變更。';
    return {type:'flex' as const,altText,contents:{type:'bubble',
      body:box([line(altText)]),footer:box([
        button('重新查看購物車',issue(side,view,version),true),
        button('繼續逛街','jd=shop_browse'),
      ])}};
  }
  function uncertain() {
    const {box,line,button}=weeklyFlex;
    const altText='暫時無法確認購物車狀態，請先查看購物車，勿重複操作。';
    return {type:'flex' as const,altText,contents:{type:'bubble',body:box([line(altText)]),
      footer:box([button('查看購物車',view,true),button('聯繫客服','jd=shop_support')])}};
  }
  return async (input:{type:'text'|'postback';value:string},ctx:Context)=>{
    const {eventId}=ctx;
    const stale=()=>weeklyCartFlex({kind:'stale'});
    if (!valid(ownerKey) || ctx.ownerKey!==ownerKey || !valid(eventId) || regular===weekly) return stale();
    const state=snapshot();
    if (!state || input.value.length>300) return stale();
    const {mode,version}=state;
    const request=input.type+'|'+input.value;
    const unavailable=()=>{
      // No durable acknowledgement. Do not let that particular button
      // unexpectedly change the cart after the customer returns.
      if (input.type==='postback' && controls.has(input.value)) {
        controls.clear();
        screen.ticket++;
      }
      return uncertain();
    };
    let reservation:ReturnType<CartReceiptStore['reserve']>;
    try {
      reservation=receipts.reserve(ownerKey,eventId,request);
    } catch {
      return unavailable();
    }
    if (!reservation || reservation.kind==='unavailable') return unavailable();
    if (reservation.kind==='duplicate' || reservation.kind==='conflict')
      return weeklyCartFlex({kind:reservation.kind});
    if (reservation.kind!=='accepted') return uncertain();
    const token=reservation.token;
    if (!valid(token)) return unavailable();
    let ticket=screen.ticket;
    const advance=()=>{
      controls.clear();
      ticket=++screen.ticket;
    };
    const unknown=()=>{
      try { receipts.markUncertain(token); } catch { /* Remain pending, never retry the write. */ }
      if (ticket===screen.ticket) advance();
      return uncertain();
    };
    let committed=false;
    const complete=<T>(card:T):T|ReturnType<typeof uncertain>=>{
      if (committed) return card;
      try {
        if (receipts.finish(token)===true) return card;
      } catch { /* The result of the write is unknown. */ }
      return unknown();
    };
    const raw=input.type==='postback'?input.value:view;
    const actions=new URLSearchParams(raw).getAll('jd');
    if (actions.length!==1) return complete(stale());
    let command:Command;
    if (actions[0]==='weekly_switch') {
      const selected=controls.get(raw);
      if (!selected || selected.revision!==version) return complete(stale());
      command=selected;
    } else if (raw.startsWith('jd=weekly_add&')) {
      command={side:'weekly',data:raw,revision:version};
    } else {
      // Unscoped legacy edits and checkout cannot authorize a change in either cart.
      // A general add requires a choice when both carts are present.
      if (actions[0]==='shop_add' && !parseRegularAdd(raw)) return complete(weeklyCartFlex({kind:'invalid'}));
      const data=raw.startsWith('jd=shop_add&')?raw:view;
      if (mode==='both') {
        advance();
        return complete(menu(data,version));
      }
      // Only a valid explicit add may start a new cart. Weekly adds already
      // have their own route above. Never revive the last selection.
      command={side:mode==='empty'?'regular':mode,data,revision:version};
    }
    // Selecting a button and consuming its entire sibling set must be one
    // synchronous transition before any price lookup on either worker.
    advance();
    const {side,data}=command;
    if (mode==='empty' && data===view) return complete(weeklyCartFlex({kind:'empty'}));
    let check:Awaited<ReturnType<Context['reload']>> | null;
    try {
      check=await ctx.reload();
    } catch {
      check=null;
    }
    if (ticket!==screen.ticket || version!==snapshot()?.version) return complete(stale());
    try {
      if (receipts.pending(token)!==true) return unknown();
    } catch {
      return unknown();
    }
    if (!check || !Number.isSafeInteger(check.now) || check.now<0) {
      return complete(priceUnavailable(side,version));
    }
    const run=side==='regular'?regular:weekly;
    let result:ReturnType<Run>, next:ReturnType<typeof snapshot>;
    try {
      if (receipts.commitWithCart) {
        // The lock may have waited behind a different write or a rebind.
        // Read both the binding and cart revision again inside the transaction.
        const applied=receipts.commitWithCart(token,()=>{
          if (ticket!==screen.ticket || snapshot()?.version!==version)
            throw Error('stale cart reservation');
          const value=run({ownerKey,eventId,data},check);
          const updated=snapshot();
          if (!updated) throw Error('cart session no longer active');
          return {value,updated};
        });
        committed=true;
        result=applied.value;
        next=applied.updated;
      } else {
        result=run({ownerKey,eventId,data},check);
        next=snapshot();
      }
    } catch {
      // The write may have committed. Keep the receipt; never reissue the command.
      return unknown();
    }
    if (!next) return unknown();
    if (result.kind==='removed' && next.mode==='empty') {
      const {box,line,button}=weeklyFlex;
      const altText='已移除商品，購物車目前沒有商品。';
      return complete({type:'flex' as const,altText,contents:{type:'bubble',body:box([line(altText)]),
        footer:box([button('本週優惠','jd=shop_weekly',true),button('繼續逛街','jd=shop_browse')])}});
    }
    // The trusted adapter updates the mode synchronously with an accepted add.
    // Never suggest retrying an already committed add on an inconsistent readback.
    if (next.mode!=='both' && next.mode!==side && result.kind==='cart') {
      const {box,line,button}=weeklyFlex;
      const altText='商品已加入，請重新查看購物車，勿重複加購。';
      return complete({type:'flex' as const,altText,contents:{type:'bubble',body:box([line(altText)]),
        footer:box([button('購物車',view)])}});
    }
    return complete(weeklyCartReply(result,data,{
      title:side==='regular'?'一般購物車':'優惠購物車',
      single:next.mode!=='both',
      control:data=>issue(side,data,next.version),
    }));
  };
}

