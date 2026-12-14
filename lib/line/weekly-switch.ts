import { randomUUID } from 'node:crypto';
import { parseRegularAdd, type simulateWeeklyCart, weeklyCartFlex } from './weekly-cart';
import { weeklyFlex } from './weekly-native';
import { createCartEventReceipts, type CartEventReceipts } from './weekly-receipts';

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

// Share across verified logins. Activate once per new session, never per event.
// Receipts outlive a screen and login. Only the newest dispatcher may operate.
export function createCartSessions(receipts:CartEventReceipts=createCartEventReceipts()) {
  const owners=new Map<string,object>();
  return (pair:Session)=>{
    const state={};
    owners.set(pair.ownerKey,state);
    return dispatch(pair,receipts,()=>owners.get(pair.ownerKey)===state);
  };
}

function dispatch({ownerKey,regular,weekly,current}:Session,receipts:CartEventReceipts,active:()=>boolean) {
  const controls=new Map<string,Command>();
  let screen=0;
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
    const reservation=receipts.reserve(ownerKey,eventId,request);
    if (reservation.kind==='duplicate' || reservation.kind==='conflict')
      return weeklyCartFlex({kind:reservation.kind});
    if (reservation.kind!=='accepted') return uncertain();
    const token=reservation.token;
    const complete=<T>(card:T):T|ReturnType<typeof uncertain>=>{
      if (receipts.finish(token)) return card;
      controls.clear();screen++;
      return uncertain();
    };
    const unknown=()=>{
      receipts.markUncertain(token);
      controls.clear();screen++;
      return uncertain();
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
        controls.clear();
        screen++;
        return complete(menu(data,version));
      }
      // Only a valid explicit add may start a new cart. Weekly adds already
      // have their own route above. Never revive the last selection.
      command={side:mode==='empty'?'regular':mode,data,revision:version};
    }
    controls.clear();
    const ticket=++screen;
    const {side,data}=command;
    if (mode==='empty' && data===view) return complete(weeklyCartFlex({kind:'empty'}));
    let check:Awaited<ReturnType<Context['reload']>> | null;
    try {
      check=await ctx.reload();
    } catch {
      check=null;
    }
    if (ticket!==screen || version!==snapshot()?.version) return complete(stale());
    if (!check || !Number.isSafeInteger(check.now) || check.now<0) {
      return complete(priceUnavailable(side,version));
    }
    const run=side==='regular'?regular:weekly;
    let result:ReturnType<Run>, next:ReturnType<typeof snapshot>;
    try {
      result=run({ownerKey,eventId,data},check);
      next=snapshot();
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
    return complete(weeklyCartFlex(result,{
      title:side==='regular'?'一般購物車':'優惠購物車',
      single:next.mode!=='both',
      control:data=>issue(side,data,next.version),
    }));
  };
}

