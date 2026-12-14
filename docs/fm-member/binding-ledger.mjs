// Offline model, one store and one LINE provider. Input is synthetic trusted
// server state, never client claims. Start with a complete verified HQ map.
import { createHash } from 'node:crypto';
import { reviewOwner } from './order-owner.mjs';

const key = s => typeof s === 'string' && s.length > 0 && s.trim() === s;
const decimal = s => key(s) && /^[1-9][0-9]{0,19}$/.test(s);
const hash = value => createHash('sha256').update(value).digest('hex');
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

// Bootstrap only. Only an explicitly supplied complete, trusted history permits linking.
// A restart must use resumeBindings, never re-bootstrap from the active rows.
export function simulateBindings(shop, seed, source) {
  const complete = source?.shop===shop && source.complete===true && Array.isArray(source.rows);
  return open(shop,seed,complete ? source.rows : [],[],[],complete);
}

// trustedHead models a separate authoritative pointer, not a value from the file.
// A digest alone does not authenticate a checkpoint or prove it is current.
export function resumeBindings(shop, encoded, trustedHead, recoveredHistory) {
  if (!digest(trustedHead) || typeof encoded !== 'string' || hash(encoded)!==trustedHead)
    throw Error('untrusted checkpoint');
  const data=JSON.parse(encoded);
  if (data?.version!==1 || data.shop!==shop || !Array.isArray(data.history) ||
      !Array.isArray(data.consumed) || !Array.isArray(data.prior))
    throw Error('invalid checkpoint');
  // Only a complete, independently attested history for this exact snapshot
  // may fill a gap. Never discard an already known historical owner.
  if (recoveredHistory!==undefined) {
    const h=recoveredHistory;
    if (!h || data.complete!==false || h.shop!==shop || h.head!==trustedHead ||
        h.complete!==true || !Array.isArray(h.rows)) throw Error('invalid recovery history');
    const known=new Map(h.rows.map(r=>[r.subject,r.member]));
    if (known.size!==h.rows.length || data.prior.some(r=>known.get(r.subject)!==r.member))
      throw Error('inconsistent recovery history');
    data.prior=h.rows;
    data.complete=true;
  }
  return open(shop,data.rows,data.prior,data.consumed,data.history,data.complete===true,
    Symbol('restored instance'));
}

function open(shop, seed, prior, receipts, history, complete, epoch) {
  if (!key(shop) || !Array.isArray(seed)) throw Error('invalid scope');
  const members = new Map(), customers = new Set(), subjects = new Set();
  for (const {member, customer, subject, generation} of seed) {
    if (!key(member) || !decimal(customer) || !decimal(generation) ||
        (subject !== null && !key(subject)) || members.has(member) ||
        customers.has(customer) || (subject !== null && subjects.has(subject))) {
      throw Error('ambiguous binding');
    }
    members.set(member, {shop, member, customer, subject, generation});
    customers.add(customer);
    if (subject !== null) subjects.add(subject);
  }
  const previous = new Map(), consumed = new Map();
  function remember(subject,member) {
    if (!key(subject) || !members.has(member) ||
        (previous.has(subject) && previous.get(subject)!==member)) throw Error('ambiguous history');
    previous.set(subject,member);
  }
  for (const {subject,member} of prior) remember(subject,member);
  for (const row of members.values()) if (row.subject!==null) remember(row.subject,row.member);
  for (const [nonce,signature] of receipts) {
    if (!digest(nonce) || consumed.has(nonce) || !(signature===null || digest(signature)))
      throw Error('invalid receipt');
    consumed.set(nonce,signature);
  }
  let closed=false;
  // Only trusted mock adapters attach this in-memory marker after re-verifying.
  // Never copy it to old claims. It is not a credential or a binding version.
  const current=claim=>!closed && !!claim && claim.epoch===epoch;
  function close() {
    if (closed) throw Error('already closed');
    const encoded=JSON.stringify({version:1,shop,complete,rows:[...members.values()],
      prior:[...previous].map(([subject,member])=>({subject,member})),
      consumed:[...consumed],history});
    closed=true;
    return {encoded,head:hash(encoded)};
  }
  // A single transition models a transaction with compare-and-swap.
  // Proof represents a server record bound to the exact operation and target.
  function apply(proof, now) {
    if (closed || !proof || proof.shop !== shop || proof.ownerVerified !== true ||
        !key(proof.nonce) || !Number.isSafeInteger(now) || now < 0 ||
        !Number.isSafeInteger(proof.issuedAt) || proof.issuedAt < 0 ||
        !Number.isSafeInteger(proof.expiresAt) ||
        now < proof.issuedAt || now >= proof.expiresAt) return 'deny';
    const {member, customer, generation, subject, target, action, nonce} = proof;
    const row = members.get(member);
    if (!row || row.customer !== customer || !decimal(generation) ||
        (subject !== null && !key(subject))) return 'deny';
    if (action === 'revoke') {
      if (target !== null || subject === null) return 'deny';
    } else if (action !== 'link' || !key(target) || proof.verifiedLine !== target) {
      return 'deny';
    }
    const receipt = hash(nonce);
    const signature = hash(JSON.stringify([member,customer,generation,subject,target,action,proof.issuedAt,proof.expiresAt]));
    if (consumed.has(receipt)) return consumed.get(receipt) === signature ? 'duplicate' : 'conflict';
    // Consumed receipts above may report duplicate/conflict but cannot mutate.
    if (!current(proof)) return 'deny';
    if (row.generation !== generation || row.subject !== subject) return 'stale';
    if (target === subject) return 'unchanged';
    if (target !== null && subjects.has(target)) {
      // A refused proof must remain refused even if the other member later unlinks.
      consumed.set(receipt, null);
      return 'conflict';
    }
    if (target !== null && (!complete || (previous.has(target) && previous.get(target)!==member))) {
      consumed.set(receipt,null);
      return 'review';
    }
    const next = String(BigInt(generation) + 1n);
    if (!decimal(next)) return 'deny';
    subjects.delete(subject);
    if (target !== null) {
      remember(target,member);
      subjects.add(target);
    }
    members.set(member, {...row, subject:target, generation:next});
    consumed.set(receipt, signature);
    history.push({sequence:history.length+1, action, at:now, before:generation, after:next});
    return 'applied';
  }
  // Offline transaction. A reserved HQ key or an existing refill key comes
  // from a complete server lookup, never a member number supplied in chat.
  function register(intent, lookup, login, grant, now) {
    if (!complete || !intent || !current(lookup) || !current(grant) || !current(login) ||
        !Number.isSafeInteger(now) || now<0 || !key(intent.session) || !key(intent.flow) ||
        !Number.isSafeInteger(intent.issuedAt) || intent.issuedAt<0 ||
        !Number.isSafeInteger(intent.expiresAt) || now<intent.issuedAt || now>=intent.expiresAt)
      return 'review';
    const {kind,member,customer,revision}=lookup;
    if (!['new','refill-only'].includes(kind) || !key(member) || !decimal(customer) ||
        lookup.origin!==(kind==='new'?'reservation':'refill') ||
        !key(revision) || lookup.shop!==shop || lookup.unique!==true || lookup.complete!==true ||
        lookup.current!==true || lookup.linkedSubject!==null || members.has(member) ||
        customers.has(customer) || (intent.subject!==null &&
          (!key(intent.subject) || previous.has(intent.subject)))) return 'review';
    const scoped=p=>current(p) && p.shop===shop && p.customer===customer && p.session===intent.session &&
      Number.isSafeInteger(p.expiresAt) && now<p.expiresAt;
    const bound=p=>scoped(p) && p.flow===intent.flow && p.kind===kind && p.member===member &&
      p.revision===revision && Number.isSafeInteger(p.issuedAt) &&
      p.issuedAt>=intent.issuedAt && p.issuedAt<=now;
    if (!scoped(login) || login.verified!==true || !bound(grant) || grant.consent!==true)
      return 'review';
    if (kind==='refill-only' && (!bound(grant.refill) || grant.refill.verified!==true ||
        grant.refill.purpose!=='refill-owner')) return 'review';
    // Only the mapping changes. No points, pets, marketing or LINE link.
    members.set(member,{shop,member,customer,subject:null,generation:'1'});
    customers.add(customer);
    history.push({sequence:history.length+1,action:kind==='new'?'register':'attach-refill',
      at:now,before:null,after:'1'});
    return 'applied';
  }
  // No snapshot of the membership is accepted from a session or stale cart.
  function checkOrder(session, order, evidence) {
    if (!current(session)) return 'deny';
    const bindings = [...members.values()].filter(b=>b.subject !== null)
      .map(b=>({...b,status:'active'}));
    return reviewOwner({session, bindings, order, evidence});
  }
  // Server-only check. Explicit null denotes an unlinked, known HQ record.
  function matches(expected) {
    const row=members.get(expected?.member);
    return current(expected) && !!row && expected.shop===shop &&
      expected.customer===row.customer && expected.generation===row.generation &&
      expected.subject===row.subject;
  }
  return {epoch, current, apply, register, close, checkOrder, matches, audit:()=>structuredClone(history)};
}
