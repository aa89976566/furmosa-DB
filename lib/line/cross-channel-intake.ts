import { createHash } from 'node:crypto';

type Source = 'shopify'|'line';
type Payment = 'unpaid'|'paid'|'partial'|'refunded';
export type IntakeCreate = {
  source:Source; store:string; sourceOrderId:string; eventId:string;
  sourceSequence:number; payloadHash:string; transportVerified:true;
  payment:Payment; currency:string; totalMinor:number|null;
};
type Disposition = 'saved'|'duplicate'|'conflict'|'stale'|'invalid';
type Result = {created:boolean;disposition:Disposition};
type Row = {source:Source;store:string;sourceOrderId:string;sourceSequence:number;
  payloadHash:string;payment:Payment;currency:string;totalMinor:number|null;
  omsStatus:'NEW';issues:readonly string[]};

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

function issueFlags(input:IntakeCreate) {
  const flags=['ORDER_CHANGED'];
  if (input.payment==='unpaid') flags.push('PAYMENT_PENDING');
  if (input.payment==='partial') flags.push('PAYMENT_PARTIAL');
  if (input.payment==='refunded') flags.push('PAYMENT_REFUNDED');
  if (input.currency!=='TWD') flags.push('CURRENCY_REVIEW');
  if (input.totalMinor===null) flags.push('AMOUNT_REVIEW');
  return Object.freeze(flags);
}

const orderKey=(x:IntakeCreate)=>hash(JSON.stringify([x.source,x.store,x.sourceOrderId]));
const eventKey=(x:IntakeCreate)=>hash(JSON.stringify([x.source,x.store,'create',x.eventId]));
const signature=(x:IntakeCreate)=>hash(JSON.stringify([x.source,x.store,x.sourceOrderId,
  x.sourceSequence,x.payloadHash,x.payment,x.currency,x.totalMinor]));

// Offline synchronous contract only. Production must perform event reservation,
// source-order upsert and version comparison in one transaction.
export function createCrossChannelIntake() {
  const orders=new Map<string,Row>();
  const events=new Map<string,string>();
  function ingest(input:unknown):Result {
    if (!valid(input)) return {created:false,disposition:'invalid'};
    const eKey=eventKey(input), sig=signature(input), priorEvent=events.get(eKey);
    if (priorEvent) return {created:false,disposition:priorEvent===sig?'duplicate':'conflict'};
    events.set(eKey,sig);
    const key=orderKey(input), prior=orders.get(key);
    if (prior) {
      if (input.sourceSequence<prior.sourceSequence) return {created:false,disposition:'stale'};
      if (input.sourceSequence===prior.sourceSequence) return {
        created:false,disposition:input.payloadHash===prior.payloadHash?'duplicate':'conflict'};
    }
    const row:Row={source:input.source,store:input.store,sourceOrderId:input.sourceOrderId,
      sourceSequence:input.sourceSequence,payloadHash:input.payloadHash,payment:input.payment,
      currency:input.currency,totalMinor:input.totalMinor,omsStatus:'NEW',issues:issueFlags(input)};
    orders.set(key,Object.freeze(row));
    return {created:!prior,disposition:'saved'};
  }
  function inspect(input:Pick<IntakeCreate,'source'|'store'|'sourceOrderId'>) {
    if (!input || !sources.has(input.source) || ![input.store,input.sourceOrderId].every(text)) return null;
    const row=orders.get(hash(JSON.stringify([input.source,input.store,input.sourceOrderId])));
    return row ? structuredClone(row) : null;
  }
  return Object.freeze({ingest,inspect,summary:()=>Object.freeze({orders:orders.size,events:events.size})});
}
