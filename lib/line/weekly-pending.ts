import { createHash } from 'node:crypto';
import { weeklyFlex } from './weekly-native';

// Offline only. Reload from the verified server for every choice and click.
// ownerKey must be scoped to store, provider, member and LINE subject.
// nonce is private server randomness per payment attempt, never a credential.
export type PendingSnapshot = {
  verified:boolean; ownerKey:string; generation:string; now:number;
  orders:readonly {
    id:string; ownerKey:string; generation:string; active:boolean; createdAt?:number;
    status:string; currency:string; dueMinor:number;
    payment:{id:string; orderId:string; ownerKey:string; status:string;
      dueMinor:number; expiresAt:number; nonce:string};
  }[];
};
const key = (v:string) => typeof v==='string' && v.length>0 && v.trim()===v;
const {box,line,button,money}=weeklyFlex;
type Order=PendingSnapshot['orders'][number];
function choice(order:Order, owner:string, now:number) {
  const pay=order.payment;
  if (!key(pay.nonce) || !/^[a-f0-9]{64}$/.test(pay.nonce) ||
      order.active!==true || order.status!=='unpaid' || order.currency!=='TWD' ||
      pay.status!=='ready' || !Number.isSafeInteger(pay.expiresAt) ||
      now>=pay.expiresAt || !Number.isSafeInteger(order.dueMinor) || order.dueMinor<=0 ||
      order.dueMinor!==pay.dueMinor) return null;
  const rev=createHash('sha256').update(JSON.stringify([pay.nonce,owner,order.generation,
    order.id,pay.id,order.dueMinor,pay.expiresAt])).digest('hex');
  const at=order.createdAt;
  if (at!==undefined && (!Number.isSafeInteger(at) || at<0 || at>now || at>8640000000000000-28800000)) return null;
  const stamp=at===undefined?'訂單':new Date(at+28800000).toISOString().slice(5,16).replace('-','/').replace('T',' ');
  return {at:at??0,select:'jd=weekly_pending&rev='+rev,
    label:stamp+' · '+rev.slice(0,6).toUpperCase(),amount:order.dueMinor,
    transfer:'jd=shop_pay_transfer&id='+encodeURIComponent(pay.id)};
}

export function pendingPreview(state:PendingSnapshot, owner:string, data:string) {
  if (!key(owner) || state.verified!==true || state.ownerKey!==owner || !key(state.generation) ||
      !Number.isSafeInteger(state.now) || state.now<0 || !Array.isArray(state.orders)) return null;
  const orders=new Set<string>(), payments=new Set<string>(), labels=new Set<string>();
  const entries:NonNullable<ReturnType<typeof choice>>[]=[];
  for(const order of state.orders){
    const pay=order?.payment;
    // Reject ambiguous batches before filtering even expired rows.
    if (!pay || !key(order.id) || !key(pay.id) || orders.has(order.id) || payments.has(pay.id) ||
        order.ownerKey!==owner || pay.ownerKey!==owner || order.generation!==state.generation ||
        pay.orderId!==order.id) return null;
    orders.add(order.id);
    payments.add(pay.id);
    const item=choice(order,owner,state.now);
    if(!item) continue;
    if(labels.has(item.label)) return null;
    labels.add(item.label);
    entries.push(item);
  }
  if(!entries.length) return null;
  entries.sort((a,b)=>b.at-a.at || a.select.localeCompare(b.select));
  const review=entries.find(x=>x.select===data);
  const transfer=entries.find(x=>x.transfer===data);
  const pageMatch=/^jd=weekly_pending&page=([1-9]\d{0,6})$/.exec(data);
  if (!review && !transfer && !pageMatch && data!=='resume' && data!=='jd=shop_checkout') return null;
  const page=pageMatch?Number(pageMatch[1]):1;
  const size=4;
  const visible=transfer?[transfer]:entries.slice((page-1)*size,page*size);
  if (!visible.length) return null;
  const title=review?'原訂單付款核對':'要查看哪一筆？';
  const lines=review ? [line(review.label),line('原訂單待付 '+money(review.amount),'lg'),
    line('僅供核對，尚未付款。新購物車不會併入原訂單。')] :
    [line('待付款訂單與本週優惠購物車分開計算。'),
      ...visible.map(item=>button(entries.length===1?'查看待付款訂單':item.label,item.select,true))];
  const nav=review || transfer ? [button('查看待付款清單','jd=weekly_pending&page=1')] : [
    ...(page>1?[button('上一頁','jd=weekly_pending&page='+(page-1))]:[]),
    ...(entries.length>page*size?[button('下一頁','jd=weekly_pending&page='+(page+1))]:[])];
  return {type:'flex' as const,altText:title,contents:{type:'bubble',
    body:box([line(title,'lg'),...lines]),
    footer:box([...nav,button('查看新購物車','jd=shop_cart'),button('繼續逛街','jd=shop_browse')])}};
}
