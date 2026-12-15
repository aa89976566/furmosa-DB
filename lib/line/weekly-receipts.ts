import { createHash, randomUUID } from 'node:crypto';

type State = 'pending'|'done'|'uncertain';
type Row = {receipt:string; signature:string; state:State};
type Reservation =
  | {kind:'accepted';token:string}
  | {kind:'duplicate'|'conflict'|'uncertain'|'unavailable'};

// Synchronous simulation of one shared authority. Implementations must check
// ownership of a live reservation again at the cart write, not just at intake.
export interface CartReceiptStore {
  reserve(ownerKey:string,eventId:string,request:string):Reservation;
  pending(token:string):boolean;
  finish(token:string):boolean;
  markUncertain(token:string):boolean;
  // Optional for the in-memory simulation only. A durable implementation must
  // lock the pending receipt, run apply once synchronously in the same cart
  // transaction, mark it done and commit before returning. Roll back on throw.
  commitWithCart?<T>(token:string,apply:()=>T):T;
}

const valid = (value:string)=>typeof value==='string' && value.length>0 && value.trim()===value;
const digest = (value:string)=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const hash = (value:string)=>createHash('sha256').update(value).digest('hex');
export const cartReceiptCheckpointHead = (encoded:string)=>hash(encoded);

// Shared key format for the in-memory simulation and the isolated worker test.
export function cartReceiptIdentity(ownerKey:string,eventId:string,request:string) {
  if (!valid(ownerKey) || !valid(eventId) || !valid(request) || request.length>400) return null;
  return {receipt:hash(eventId),signature:hash(JSON.stringify([ownerKey,request]))};
}

function open(seed:Row[],restored=false) {
  const rows=new Map<string,Row>(), tokens=new Map<string,string>();
  for(const input of seed) {
    if (!input || !digest(input.receipt) || !digest(input.signature) ||
        !['pending','done','uncertain'].includes(input.state) || rows.has(input.receipt))
      throw Error('invalid cart receipt checkpoint');
    rows.set(input.receipt,{...input,state:restored && input.state==='pending'?'uncertain':input.state});
  }
  let closed=false;
  function pending(token:string) {
    const receipt=tokens.get(token);
    return !closed && !!receipt && rows.get(receipt)?.state==='pending';
  }
  function reserve(ownerKey:string,eventId:string,request:string):Reservation {
    if (closed) return {kind:'unavailable'};
    const identity=cartReceiptIdentity(ownerKey,eventId,request);
    if (!identity) return {kind:'unavailable'};
    const {receipt,signature}=identity;
    const prior=rows.get(receipt);
    if (prior) {
      if (prior.signature!==signature) return {kind:'conflict'};
      return {kind:prior.state==='done'?'duplicate':'uncertain'};
    }
    const token=randomUUID();
    rows.set(receipt,{receipt,signature,state:'pending'});
    tokens.set(token,receipt);
    return {kind:'accepted',token};
  }
  function transition(token:string,state:'done'|'uncertain') {
    if (closed || !valid(token)) return false;
    const receipt=tokens.get(token), row=receipt && rows.get(receipt);
    if (!receipt || !row || row.state!=='pending') return false;
    rows.set(receipt,{...row,state});
    tokens.delete(token);
    return true;
  }
  function close() {
    if (closed) throw Error('cart receipt store already closed');
    const saved=[...rows.values()].sort((a,b)=>a.receipt.localeCompare(b.receipt));
    const encoded=JSON.stringify({version:1,rows:saved});
    closed=true;
    return {encoded,head:cartReceiptCheckpointHead(encoded)};
  }
  function summary() {
    const answer={done:0,pending:0,uncertain:0};
    for(const row of rows.values()) answer[row.state]++;
    return answer;
  }
  return {reserve,pending,finish:(token:string)=>transition(token,'done'),
    markUncertain:(token:string)=>transition(token,'uncertain'),close,summary};
}

// Offline durable-receipt model. Production must implement reserve as one
// atomic insert and persist it before invoking either cart.
export function createCartEventReceipts() {
  return open([]);
}

// A reservation present at a crash is deliberately restored as uncertain.
// Replaying it could duplicate an add, edit, removal or checkout confirmation.
export function resumeCartEventReceipts(encoded:string,trustedHead:string) {
  if (!digest(trustedHead) || typeof encoded!=='string' ||
      cartReceiptCheckpointHead(encoded)!==trustedHead) throw Error('untrusted cart receipt checkpoint');
  const data=JSON.parse(encoded);
  if (data?.version!==1 || !Array.isArray(data.rows)) throw Error('invalid cart receipt checkpoint');
  return open(data.rows,true);
}

export type CartEventReceipts = ReturnType<typeof createCartEventReceipts>;
