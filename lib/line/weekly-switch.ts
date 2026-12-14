import { randomUUID } from 'node:crypto';
import { parseRegularAdd, type simulateWeeklyCart, weeklyCartFlex } from './weekly-cart';
import { weeklyFlex } from './weekly-native';

type Run = ReturnType<typeof simulateWeeklyCart>;
type Side = 'regular' | 'weekly';
type Pair = Record<Side,Run> & {
  ownerKey:string;
  // Re-read the authenticated binding/session and both cart versions synchronously.
  // Null when revoked or replaced. Never recycle a pair revision after a rebuild.
  current:()=>{verified:boolean; ownerKey:string; revision:string} | null;
};
type Context = {ownerKey:string; eventId:string; reload:()=>Promise<Parameters<Run>[1]>};
type Command = {side:Side; data:string; revision:string};
const view = 'jd=shop_cart';
const valid = (s:string)=>typeof s==='string' && s.length>0 && s.trim()===s;

// Isolated two-cart preview. One instance per verified session, shared by its events.
// Only the latest card has actionable controls. LINE never chooses the backing store.
export function simulateCartSwitch({ownerKey,regular,weekly,current}:Pair) {
  const seen=new Map<string,string>();
  const controls=new Map<string,Command>();
  let screen=0;
  function revision() {
    const state=current();
    return state?.verified===true && state.ownerKey===ownerKey && valid(state.revision)
      ? state.revision : null;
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
  return async (input:{type:'text'|'postback';value:string},ctx:Context)=>{
    const {eventId}=ctx;
    const stale=()=>weeklyCartFlex({kind:'stale'});
    if (!valid(ownerKey) || ctx.ownerKey!==ownerKey || !valid(eventId) || regular===weekly) return stale();
    const version=revision();
    if (!version || input.value.length>300) return stale();
    const request=input.type+'|'+input.value;
    const prior=seen.get(eventId);
    if (prior!==undefined) return weeklyCartFlex({kind:prior===request?'duplicate':'conflict'});
    seen.set(eventId,request);
    const raw=input.type==='postback'?input.value:view;
    const actions=new URLSearchParams(raw).getAll('jd');
    if (actions.length!==1) return stale();
    let command:Command;
    if (actions[0]==='weekly_switch') {
      const selected=controls.get(raw);
      if (!selected || selected.revision!==version) return stale();
      command=selected;
    } else if (raw.startsWith('jd=weekly_add&')) {
      command={side:'weekly',data:raw,revision:version};
    } else {
      // Unscoped legacy edits and checkout cannot authorize a change in either cart.
      // A general add needs an explicit target before the normal catalog checks.
      if (actions[0]==='shop_add' && !parseRegularAdd(raw)) return weeklyCartFlex({kind:'invalid'});
      controls.clear();
      screen++;
      return menu(raw.startsWith('jd=shop_add&')?raw:view,version);
    }
    controls.clear();
    const ticket=++screen;
    const check=await ctx.reload();
    if (ticket!==screen || version!==revision() || !Number.isSafeInteger(check.now)) return stale();
    const {side,data}=command;
    const run=side==='regular'?regular:weekly;
    const result=run({ownerKey,eventId,data},check);
    const next=revision();
    if (!next) return stale();
    return weeklyCartFlex(result,{
      title:side==='regular'?'一般購物車':'優惠購物車',
      control:data=>issue(side,data,next),
    });
  };
}
