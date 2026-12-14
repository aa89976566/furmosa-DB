// Offline model, one store and one LINE provider. Input is synthetic trusted
// server state, never client claims. Start with a complete verified HQ map.
import { reviewOwner } from './order-owner.mjs';

const key = s => typeof s === 'string' && s.length > 0 && s.trim() === s;
const decimal = s => key(s) && /^[1-9][0-9]{0,19}$/.test(s);
export function simulateBindings(shop, seed) {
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
  const consumed = new Map(), history = [];
  // A single transition models a transaction with compare-and-swap.
  // Proof represents a server record bound to the exact operation and target.
  function apply(proof, now) {
    if (!proof || proof.shop !== shop || proof.ownerVerified !== true ||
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
    const signature = JSON.stringify([member,customer,generation,subject,target,action,proof.issuedAt,proof.expiresAt]);
    if (consumed.has(nonce)) return consumed.get(nonce) === signature ? 'duplicate' : 'conflict';
    if (row.generation !== generation || row.subject !== subject) return 'stale';
    if (target === subject) return 'unchanged';
    if (target !== null && subjects.has(target)) {
      // A refused proof must remain refused even if the other member later unlinks.
      consumed.set(nonce, null);
      return 'conflict';
    }
    const next = String(BigInt(generation) + 1n);
    if (!decimal(next)) return 'deny';
    subjects.delete(subject);
    if (target !== null) subjects.add(target);
    members.set(member, {...row, subject:target, generation:next});
    consumed.set(nonce, signature);
    history.push({sequence:history.length+1, action, at:now, before:generation, after:next});
    return 'applied';
  }
  // No snapshot of the membership is accepted from a session or stale cart.
  function checkOrder(session, order, evidence) {
    const bindings = [...members.values()].filter(b=>b.subject !== null)
      .map(b=>({...b,status:'active'}));
    return reviewOwner({session, bindings, order, evidence});
  }
  return {apply, checkOrder, audit:()=>structuredClone(history)};
}
