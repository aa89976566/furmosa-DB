// Offline integration contract for one store and one LINE provider.
// All inputs except the eventual button are private server state. A return
// reference locates an intent; neither it nor an owner digest proves identity.
import { createHash } from 'node:crypto';
import type { PendingSnapshot } from './weekly-pending';

type Binding = {
  shop:string; provider:string; member:string; customer:string; subject:string; generation:string;
};
type Intent = Binding & {
  channel:string; session:string; route:string; reference:string; issuedAt:number; expiresAt:number;
};
type Session = Intent & {verified:boolean};
type Row = {
  order:{shop:string; id:string; snapshotId:string; member:string|null; attributionVerified:boolean};
  evidence:{shop:string; orderId:string; customer:string|null; current:boolean; sourceVerified:boolean};
  // A separately authorized view of this exact original order, never re-keyed here.
  attempt:PendingSnapshot['orders'][number];
};
type Source = {
  intent:Intent;
  result:{kind:string; route?:string; reference?:string};
  ledger:{
    matches:(binding:Binding)=>boolean;
    checkOrder:(session:Session,order:Row['order'],evidence:Row['evidence'])=>string;
  };
  now:()=>number;
  current:()=>Session|null;
  read:(binding:Readonly<Binding>)=>Promise<readonly Row[]>;
};
const valid=(s:string)=>typeof s==='string' && s.length>0 && s.trim()===s;
const time=(n:number)=>Number.isSafeInteger(n) && n>=0;
export function pendingOwner(b:Binding) {
  return createHash('sha256').update(JSON.stringify([
    b.shop,b.provider,b.member,b.customer,b.subject,b.generation
  ])).digest('hex');
}

export function pendingAccess(source:Source) {
  const intent=Object.freeze({...source.intent});
  const {result,ledger}=source;
  const ownerKey=pendingOwner(intent);
  function authorized(now:number) {
    const s=source.current();
    if (!s || s.verified!==true || intent.channel!=='line' || intent.route!=='member' ||
        result?.kind!=='return' || result.route!==intent.route || result.reference!==intent.reference ||
        !time(now) || !time(intent.issuedAt) || !time(intent.expiresAt) ||
        now<intent.issuedAt || now>=intent.expiresAt || !time(s.issuedAt) ||
        !time(s.expiresAt) || now<s.issuedAt || now>=s.expiresAt) return null;
    for (const k of ['shop','provider','member','customer','subject','generation',
      'session','channel','reference','route'] as const) {
      if (!valid(intent[k]) || s[k]!==intent[k]) return null;
    }
    return ledger.matches(intent)===true ? s : null;
  }
  return async () => {
    const start=source.now();
    if (!authorized(start)) return () => null;
    const {shop,provider,member,customer,subject,generation}=intent;
    const rows=await source.read({shop,provider,member,customer,subject,generation});
    // Recheck synchronously in the router after its final await, even if the
    // read completed before a concurrent logout or revocation was delivered.
    return ():PendingSnapshot|null=>{
      const now=source.now();
      const session=authorized(now);
      if (!session || now<start || !Array.isArray(rows)) return null;
      const orders:Row['attempt'][]=[];
      for(const {order,evidence,attempt} of rows){
        if (ledger.checkOrder(session,order,evidence)!=='visible' ||
            attempt.id!==order.id || attempt.ownerKey!==ownerKey ||
            attempt.generation!==generation || attempt.payment.ownerKey!==ownerKey ||
            attempt.payment.orderId!==order.id) return null;
        orders.push(attempt);
      }
      return {verified:true,ownerKey,generation,now,orders};
    };
  };
}
