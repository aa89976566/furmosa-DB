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
      dueMinor:number; expiresAt:number; nonce:string;
      // Server-confirmed receipt of a report only. Never infer it from free text.
      transferReport?:{verified:boolean; ownerKey:string; generation:string;
        paymentId:string; orderId:string; receivedAt:number}};
  }[];
};
const key = (v:string) => typeof v==='string' && v.length>0 && v.trim()===v;
const {box,line,button,money}=weeklyFlex;
type Order=PendingSnapshot['orders'][number];
function choice(order:Order, owner:string, now:number) {
  const pay=order.payment;
  if (!key(pay.nonce) || !/^[a-f0-9]{64}$/.test(pay.nonce) ||
      order.active!==true || order.status!=='unpaid' || order.currency!=='TWD' ||
      !['ready','transfer','card_open'].includes(pay.status) || !Number.isSafeInteger(pay.expiresAt) ||
      now>=pay.expiresAt || !Number.isSafeInteger(order.dueMinor) || order.dueMinor<=0 ||
      order.dueMinor!==pay.dueMinor) return null;
  const report=pay.transferReport;
  if (report!==undefined && (!report || pay.status!=='transfer' || report.verified!==true ||
      report.ownerKey!==owner || report.generation!==order.generation ||
      report.orderId!==order.id || report.paymentId!==pay.id ||
      !Number.isSafeInteger(report.receivedAt) || report.receivedAt<(order.createdAt??0) ||
      report.receivedAt>now)) return null;
  const stage=pay.status==='transfer' ? (report?'reported':'selected') : pay.status;
  // Preserve existing ready buttons. A change of stage invalidates the old review.
  const revision=[pay.nonce,owner,order.generation,order.id,pay.id,order.dueMinor,pay.expiresAt];
  if (stage!=='ready') revision.push(stage,report?.receivedAt??'');
  const rev=createHash('sha256').update(JSON.stringify(revision)).digest('hex');
  const at=order.createdAt;
  if (at!==undefined && (!Number.isSafeInteger(at) || at<0 || at>now || at>8640000000000000-28800000)) return null;
  const stamp=at===undefined?'訂單':new Date(at+28800000).toISOString().slice(5,16).replace('-','/').replace('T',' ');
  return {stage,at:at??0,select:'jd=weekly_pending&rev='+rev,
    label:stamp+' · '+rev.slice(0,6).toUpperCase(),amount:order.dueMinor,
    transfer:'jd=shop_pay_transfer&id='+encodeURIComponent(pay.id)};
}

export function pendingPreview(state:PendingSnapshot, owner:string, data:string) {
  if (!key(owner) || state.verified!==true || state.ownerKey!==owner || !key(state.generation) ||
      !Number.isSafeInteger(state.now) || state.now<0 || !Array.isArray(state.orders)) return null;
  const orders=new Set<string>(), payments=new Set<string>(), labels=new Set<string>();
  const eligible:NonNullable<ReturnType<typeof choice>>[]=[];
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
    eligible.push(item);
  }
  const pageMatch=/^jd=weekly_pending&(page|transfers)=([1-9]\d{0,6})$/.exec(data);
  const transfersOnly=pageMatch?.[1]==='transfers';
  const entries=transfersOnly ? eligible.filter(item=>item.stage==='selected' || item.stage==='reported') : eligible;
  if(!entries.length) return null;
  entries.sort((a,b)=>b.at-a.at || a.select.localeCompare(b.select));
  const review=entries.find(x=>x.select===data);
  const transfer=entries.find(x=>x.transfer===data);
  if (!review && !transfer && !pageMatch && data!=='resume' && data!=='jd=shop_checkout') return null;
  const page=pageMatch?Number(pageMatch[2]):1;
  const pageKey=transfersOnly?'jd=weekly_pending&transfers=':'jd=weekly_pending&page=';
  const size=4;
  const visible=transfer?[transfer]:entries.slice((page-1)*size,page*size);
  if (!visible.length) return null;
  const progress=review && review.stage!=='ready';
  const cardOpen=review?.stage==='card_open';
  const title=cardOpen?'刷卡結果尚未確認':progress ? (review.stage==='reported'?'待人工核帳':'已選擇轉帳')
    : review?'原訂單付款核對':'要查看哪一筆？';
  const lines=review ? (progress ? [
    line(review.label),
    line(cardOpen?'已開啟信用卡付款頁，請先確認原交易結果。':
      review.stage==='reported'?'已收到轉帳回報，尚未確認入帳。':'如果已匯款，請先確認入帳進度。'),
    line(cardOpen?'請勿重複付款或改用轉帳。':'請勿重複轉帳。需要協助請聯繫客服。'),
    button('聯繫客服','jd=shop_support',true)
  ] : [line(review.label),line('原訂單待付 '+money(review.amount),'lg'),
    line('僅供核對，尚未付款。新購物車不會併入原訂單。')]) :
    [line('原訂單與本週優惠購物車分開計算。'),
      ...visible.map(item=>{
        const label=item.stage==='card_open'?'查看刷卡進度':item.stage==='ready'?'查看待付款訂單':
          item.stage==='reported'?'待人工核帳':'查看轉帳進度';
        return entries.length===1 ? button(label,item.select,true)
          : box([line(label,'xs'),button(item.label,item.select,true)]);
      })];
  const nav=review || transfer ? [button('查看原訂單清單','jd=weekly_pending&page=1')] : [
    ...(page>1?[button('上一頁',pageKey+(page-1))]:[]),
    ...(entries.length>page*size?[button('下一頁',pageKey+(page+1))]:[])];
  return {type:'flex' as const,altText:title,contents:{type:'bubble',
    body:box([line(title,'lg'),...lines]),
    footer:box([...nav,button('查看新購物車','jd=shop_cart'),button('繼續逛街','jd=shop_browse')])}};
}
