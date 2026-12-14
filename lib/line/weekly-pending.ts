import { createHash } from 'node:crypto';
import { weeklyFlex } from './weekly-native';

// Offline only. Reload from the verified server for every choice and click.
// ownerKey must be scoped to store, provider, member and LINE subject.
// nonce is private server randomness per payment attempt, never a credential.
export type PendingSnapshot = {
  verified:boolean; ownerKey:string; generation:string; now:number;
  orders:readonly {
    id:string; ownerKey:string; generation:string; active:boolean;
    status:string; currency:string; dueMinor:number;
    payment:{id:string; orderId:string; ownerKey:string; status:string;
      dueMinor:number; expiresAt:number; nonce:string};
  }[];
};
const key = (v:string) => typeof v==='string' && v.length>0 && v.trim()===v;
const {box,line,button,money}=weeklyFlex;
export function pendingPreview(state:PendingSnapshot, owner:string, data:string) {
  if (!key(owner) || state.verified!==true || state.ownerKey!==owner || !key(state.generation) ||
      !Number.isSafeInteger(state.now) || state.now<0 || !Array.isArray(state.orders) ||
      state.orders.length!==1) return null;
  const order:PendingSnapshot['orders'][number]=state.orders[0];
  const pay=order?.payment;
  if (!pay || !key(order.id) || !key(pay.id) || !key(pay.nonce) || !/^[a-f0-9]{64}$/.test(pay.nonce) ||
      order.ownerKey!==owner || pay.ownerKey!==owner || order.generation!==state.generation ||
      order.active!==true || order.status!=='unpaid' || order.currency!=='TWD' ||
      pay.orderId!==order.id || pay.status!=='ready' || !Number.isSafeInteger(pay.expiresAt) ||
      state.now>=pay.expiresAt || !Number.isSafeInteger(order.dueMinor) || order.dueMinor<=0 ||
      order.dueMinor!==pay.dueMinor) return null;
  const rev=createHash('sha256').update(JSON.stringify([pay.nonce,owner,state.generation,
    order.id,pay.id,order.dueMinor,pay.expiresAt])).digest('hex');
  const select='jd=weekly_pending&rev='+rev;
  const review=data===select;
  if (!review && data!=='resume' && data!=='jd=shop_checkout' &&
      data!=='jd=shop_pay_transfer&id='+encodeURIComponent(pay.id)) return null;
  const title=review?'原訂單付款核對':'要查看哪一筆？';
  const lines=review ? [line('原訂單待付 '+money(order.dueMinor),'lg'),
    line('僅供核對，尚未付款。新購物車不會併入原訂單。')] :
    [line('待付款訂單與本週優惠購物車分開計算。')];
  return {type:'flex' as const,altText:title,contents:{type:'bubble',
    body:box([line(title,'lg'),...lines]),
    footer:box([...(review?[]:[button('查看待付款訂單',select,true)]),
      button('查看新購物車','jd=shop_cart'),button('繼續逛街','jd=shop_browse')])}};
}
