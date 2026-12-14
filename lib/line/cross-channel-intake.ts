import { createHash } from 'node:crypto';

type Source = 'shopify'|'line';
type Payment = 'unpaid'|'paid'|'partial'|'refunded';
export type IntakeCreate = {
  source:Source; store:string; sourceOrderId:string; eventId:string;
  sourceSequence:number; payloadHash:string; transportVerified:true;
  payment:Payment; currency:string; totalMinor:number|null;
};
type Settlement = Omit<IntakeCreate,'payment'|'totalMinor'> & {
  topic:'capture'|'refund'; complete:true; currency:'TWD'; totalMinor:number;
  capturedMinor:number; refundedMinor:number;
};
type Amounts = Pick<Settlement,'capturedMinor'|'refundedMinor'> & {paidMinor:number};
type Disposition = 'awaiting-create'|'saved'|'duplicate'|'conflict'|'stale'|'invalid';
type Result = {created:boolean;disposition:Disposition};
type Row = {source:Source;store:string;sourceOrderId:string;sourceSequence:number;
  payloadHash:string;payment:Payment;currency:string;totalMinor:number|null;
  settlement?:Readonly<Amounts>;omsStatus:'NEW';issues:readonly string[]};

const text=(v:unknown):v is string=>typeof v==='string' && v.length>0 && v.trim()===v;
const digest=(v:unknown):v is string=>typeof v==='string' && /^[a-f0-9]{64}$/.test(v);
const sources=new Set(['shopify','line']);
const payments=new Set(['unpaid','paid','partial','refunded']);
const expected=['currency','eventId','payloadHash','payment','source','sourceOrderId',
  'sourceSequence','store','totalMinor','transportVerified'].sort().join('|');
const hash=(v:string)=>createHash('sha256').update(v).digest('hex');

function valid(input:unknown):input is IntakeCreate {
  if (!input || typeof input!=='object' || Array.isArray(input)) return false;
  const x=input as Record<string,unknown>;
  if (Object.keys(x).sort().join('|')!==expected || !sources.has(x.source as string) ||
      ![x.store,x.sourceOrderId,x.eventId].every(text) || !digest(x.payloadHash) ||
      !Number.isSafeInteger(x.sourceSequence) || (x.sourceSequence as number)<0 ||
      x.transportVerified!==true || !payments.has(x.payment as string) ||
      typeof x.currency!=='string' || !/^[A-Z]{3}$/.test(x.currency)) return false;
  return x.totalMinor===null || (Number.isSafeInteger(x.totalMinor) && (x.totalMinor as number)>=0);
}

// The source reconciler must attest cumulative receipts and refunds against
// original transactions. No webhook delta or amount from a browser is accepted.
function validSettlement(input:unknown):input is Settlement {
  if (!input || typeof input!=='object' || Array.isArray(input)) return false;
  const {topic,complete,capturedMinor:paid,refundedMinor:refund,...scope}=input as Record<string,unknown>;
  return !('payment' in scope) && valid({...scope,payment:'paid'}) &&
    complete===true && scope.currency==='TWD' && typeof scope.totalMinor==='number' &&
    typeof paid==='number' && Number.isSafeInteger(paid) && paid>0 && paid<=scope.totalMinor &&
    typeof refund==='number' && Number.isSafeInteger(refund) && refund>=0 && refund<=paid &&
    ((topic==='refund' && refund>0) || (topic==='capture' && refund===0));
}

function issueFlags(input:Pick<Row,'currency'|'totalMinor'|'payment'>,amounts?:Amounts) {
  const flags=['ORDER_CHANGED'];
  if (input.payment==='unpaid') flags.push('PAYMENT_PENDING');
  if (input.payment==='partial') flags.push(amounts?.refundedMinor ? 'PAYMENT_PARTIALLY_REFUNDED' : 'PAYMENT_PARTIAL');
  if (input.payment==='refunded') flags.push('PAYMENT_REFUNDED');
  if (input.currency!=='TWD') flags.push('CURRENCY_REVIEW');
  if (input.totalMinor===null) flags.push('AMOUNT_REVIEW');
  return Object.freeze(flags);
}

type Origin = Pick<IntakeCreate,'source'|'store'|'sourceOrderId'>;
const orderKey=(x:Origin)=>hash(JSON.stringify([x.source,x.store,x.sourceOrderId]));
const signature=(x:Omit<IntakeCreate,'transportVerified'|'eventId'>)=>hash(JSON.stringify([
  x.source,x.store,x.sourceOrderId,x.sourceSequence,x.payloadHash,x.payment,x.currency,x.totalMinor]));

// Offline synchronous contract only. Production must perform event reservation,
// source-order upsert and version comparison in one transaction.
export function createCrossChannelIntake() {
  const orders=new Map<string,Row>();
  const events=new Map<string,{sig:string;state:Disposition}>();

  function apply(input:IntakeCreate,topic:'create'|'capture'|'refund',amounts?:Amounts):Result {
    const eKey=hash(JSON.stringify([input.source,input.store,topic,input.eventId]));
    const sig=hash(JSON.stringify([signature(input),amounts]));
    const priorEvent=events.get(eKey);
    if (priorEvent) {
      if (priorEvent.sig!==sig) return {created:false,disposition:'conflict'};
      if (priorEvent.state!=='awaiting-create') return {created:false,
        disposition:priorEvent.state==='saved'?'duplicate':priorEvent.state};
    }
    const finish=(state:Disposition,created=false):Result=>{
      events.set(eKey,{sig,state});
      return {created,disposition:state};
    };
    const key=orderKey(input),prior=orders.get(key);
    if (!prior && topic!=='create') return finish('awaiting-create');
    if (prior) {
      if (input.sourceSequence<prior.sourceSequence) return finish('stale');
      const old=prior.settlement;
      if (input.sourceSequence===prior.sourceSequence) {
        if (signature(input)!==signature(prior)) return finish('conflict');
        if (!amounts) return finish('duplicate');
        if (old) return finish(amounts.capturedMinor===old.capturedMinor &&
          amounts.refundedMinor===old.refundedMinor?'duplicate':'conflict');
        // A matching create projection may lack its full settlement breakdown.
      }
      if (old || amounts) {
        if (prior.currency!==input.currency || prior.totalMinor!==input.totalMinor)
          return finish('conflict');
        if (!amounts && input.payment!==prior.payment) return finish('conflict');
        if (amounts && ((old && (amounts.capturedMinor<old.capturedMinor ||
            amounts.refundedMinor<old.refundedMinor)) ||
            (prior.payment==='paid' && amounts.capturedMinor!==prior.totalMinor) ||
            (prior.payment==='refunded' && input.payment!=='refunded'))) return finish('conflict');
      }
    }
    const settlement=amounts??prior?.settlement;
    const row:Row={source:input.source,store:input.store,sourceOrderId:input.sourceOrderId,
      sourceSequence:input.sourceSequence,payloadHash:input.payloadHash,payment:input.payment,
      currency:input.currency,totalMinor:input.totalMinor,omsStatus:'NEW',
      ...(settlement?{settlement:Object.freeze(settlement)}:{}),issues:issueFlags(input,settlement)};
    orders.set(key,Object.freeze(row));
    return finish('saved',!prior);
  }
  function ingest(input:unknown):Result {
    if (!valid(input)) return {created:false,disposition:'invalid'};
    return apply(input,'create');
  }
  function settle(input:unknown):Result {
    if (!validSettlement(input)) return {created:false,disposition:'invalid'};
    const {topic,capturedMinor,refundedMinor,...scope}=input;
    const paidMinor=capturedMinor-refundedMinor;
    const payment:Payment=paidMinor===0?'refunded':paidMinor===scope.totalMinor?'paid':'partial';
    return apply({...scope,payment},topic,{capturedMinor,refundedMinor,paidMinor});
  }
  function inspect(input:Origin) {
    if (!input || !sources.has(input.source) || ![input.store,input.sourceOrderId].every(text)) return null;
    const row=orders.get(orderKey(input));
    return row ? structuredClone(row) : null;
  }
  return Object.freeze({ingest,settle,inspect,summary:()=>Object.freeze({orders:orders.size,events:events.size})});
}
