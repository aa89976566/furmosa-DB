// Offline only. All claims, times and opaque session handles are supplied by
// mock trusted servers. No API, browser input, customer creation or business write.
import { randomBytes } from 'node:crypto';

const routes = new Set(['cart','refill','activity','member']);
const key = s => typeof s === 'string' && s.length > 0 && s.trim() === s;
const time = t => Number.isSafeInteger(t) && t >= 0;
const result = kind => ({kind});

// Keep only the route and a server-side reference, never a URL, price or action.
export function simulateEnrollment(shop, ledger) {
  if (!key(shop)) throw Error('shop');
  const flows = new Map();
  function begin({session, channel, subject, route, reference, issuedAt, expiresAt}) {
    if (!key(session) || !routes.has(route) || !key(reference) ||
        !time(issuedAt) || !time(expiresAt) || issuedAt >= expiresAt ||
        !(channel==='web' ? subject===null : channel==='line' && key(subject))) {
      throw Error('invalid intent');
    }
    // Reopening the same operation must not extend consent or issue a second nonce.
    for (const [pendingId, active] of flows) {
      if (issuedAt>=active.expiresAt) flows.delete(pendingId);
      else if (active.session===session && active.subject===subject &&
          active.channel===channel && active.route===route && active.reference===reference)
        return pendingId;
    }
    const id = randomBytes(24).toString('hex');
    flows.set(id,{session,channel,subject,route,reference,issuedAt,expiresAt});
    return id;
  }
  function advance(id, {session, now, subject, lookup, shopify, line, consent, cancel, registration}) {
    const f=flows.get(id);
    if (!f || !time(now) || now<f.issuedAt || session!==f.session || subject!==f.subject)
      return result('deny');
    function end(kind) {
      flows.delete(id);
      return result(kind);
    }
    if (now>=f.expiresAt || cancel===true) return end('restart');
    if (f.nonce && (consent===false || now>=f.until)) return end('restart');
    if (!lookup || lookup.shop!==shop || lookup.complete!==true) return result('retry');
    if (!ledger.current(lookup)) return end(f.pending?'review':'restart');
    if (lookup.kind==='conflict') return end('review');
    // Do not infer identity from phone, name, or a customer number. New accounts
    // and unmapped refill customers require separate, independently verified steps.
    if (f.pending || (!f.owner && ['new','refill-only'].includes(lookup.kind))) {
      const candidate=JSON.stringify([lookup.kind,lookup.member,lookup.customer,lookup.revision,lookup.origin]);
      const prompt=lookup.kind==='new'?'enrollment-required':'verify-existing';
      if (!f.pending) {
        if (lookup.current!==true || lookup.unique!==true || !key(lookup.member) ||
            !key(lookup.customer) || !key(lookup.revision) || lookup.linkedSubject!==null)
          return end(prompt);
        f.pending=candidate;
        return result(prompt);
      }
      if (candidate!==f.pending) return end('review');
      if (!registration) return result(prompt);
      if (line || ledger.register({...f,flow:id},lookup,shopify,registration,now)!=='applied')
        return end('review');
      delete f.pending;
      if (f.channel==='web') {
        flows.delete(id);
        return {kind:'return',route:f.route,reference:f.reference};
      }
      // A registration grant cannot double as LINE consent. Require a new
      // mapped lookup and run the existing accountLink flow on the next step.
      f.owner=JSON.stringify([lookup.member,lookup.customer,'1',null]);
      return result('confirm-link');
    }
    if (!f.owner && lookup.kind==='guest') return result('guest');
    if (lookup.kind!=='mapped') return end('review');
    const {member,customer,generation,linkedSubject}=lookup;
    if (!ledger.matches({shop,member,customer,generation,subject:linkedSubject,epoch:lookup.epoch}))
      return end('restart');
    const owner=JSON.stringify([member,customer,generation,linkedSubject]);
    if (f.owner && f.owner!==owner) return end('restart');
    f.owner=owner;
    const needsLink=f.channel==='line' && linkedSubject===null;
    if (f.channel==='line' && linkedSubject!==null && linkedSubject!==subject)
      return end('review');
    if (f.channel==='web' || needsLink) {
      if (!shopify || shopify.verified!==true) return result('shopify-login');
      if (!ledger.current(shopify) || shopify.customer!==customer || shopify.shop!==shop || shopify.session!==session ||
          !time(shopify.expiresAt) || now>=shopify.expiresAt) return end('restart');
    } else {
      if (!ledger.current(line) || line.verified!==true || line.session!==session || line.subject!==subject ||
          line.shop!==shop || line.generation!==generation || !time(line.expiresAt) ||
          now>=line.expiresAt) return end('restart');
    }
    if (needsLink) {
      if (!f.nonce) {
        if (line) return end('restart');
        if (consent!==true) return result('confirm-link');
        f.nonce=randomBytes(24).toString('base64');
        f.started=now;
        f.until=Math.min(shopify.expiresAt, f.expiresAt);
      }
      if (now>=f.until || consent===false) return end('restart');
      // Internal handoff to the simulated LINE adapter only, never a user reply.
      if (!line) return {kind:'await-line',nonce:f.nonce};
      if (!ledger.current(line) || line.type!=='accountLink' || line.verified!==true || line.result!=='ok' ||
          line.subject!==subject || line.shop!==shop || line.nonce!==f.nonce ||
          now<f.started) return end('restart');
      const status=ledger.apply({shop,member,customer,generation,subject:null,action:'link',
        target:subject,verifiedLine:line.subject,epoch:line.epoch,ownerVerified:true,nonce:f.nonce,
        issuedAt:f.started,expiresAt:f.until},now);
      if (status!=='applied') return end('review');
    }
    flows.delete(id);
    return {kind:'return',route:f.route,reference:f.reference};
  }
  return {begin,advance};
}
