// Offline guest-order attribution. A locator may come from LINE, but proof is
// obtained only through the trusted original-source adapter passed here.
import { createHash } from 'node:crypto';

const key = value => typeof value === 'string' && value.length > 0 && value.trim() === value;
const natural = value => Number.isSafeInteger(value) && value >= 0;
const origins = new Set(['shopify','line','hq','partner']);
const methods = new Map([
  ['shopify','shopify-account-order'],
  ['line','line-order-challenge'],
  ['hq','hq-order-challenge'],
  ['partner','partner-order-challenge'],
]);
const sessionKeys = ['shop','provider','member','customer','subject','generation','session','reference'];
const digest = value => createHash('sha256').update(value).digest('hex');

function validLocator(shop, locator) {
  return locator?.shop === shop && origins.has(locator.origin) && key(locator.orderId) &&
    key(locator.hqId) && key(locator.version) &&
    (locator.origin === 'partner' ? key(locator.store) : locator.store === null);
}
function scope(locator) {
  return JSON.stringify([locator.shop,locator.origin,locator.store,locator.orderId,
    locator.hqId,locator.version]);
}
function sameSession(a,b) {
  return !!a && !!b && sessionKeys.every(name => a[name] === b[name]);
}
function validSession(shop, bindings, session, now) {
  return session?.shop === shop && session.verified === true && session.channel === 'line' &&
    session.route === 'member' && sessionKeys.every(name => key(session[name])) &&
    natural(session.issuedAt) && natural(session.expiresAt) && session.issuedAt <= now &&
    now < session.expiresAt && bindings.matches(session) === true;
}
function exactProof(locator, session, proof, now) {
  if (!proof || proof.verified !== true || proof.purpose !== 'original-order-owner' ||
      proof.unique !== true || proof.current !== true || proof.orderMember !== null ||
      proof.method !== methods.get(locator.origin) || !key(proof.challengeId) ||
      !key(proof.revision) || !natural(proof.issuedAt) || !natural(proof.expiresAt) ||
      proof.issuedAt > now || now >= proof.expiresAt ||
      ['shop','origin','store','orderId','hqId','version'].some(k => proof[k] !== locator[k]))
    return false;
  if (locator.origin === 'shopify')
    return proof.customer === session.customer && proof.member === undefined;
  return proof.member === session.member && proof.customer === undefined;
}
function sameOriginal(order,evidence,locator) {
  return !!order && !!evidence && order.shop === locator.shop && order.origin === locator.origin &&
    order.store === locator.store && order.id === locator.orderId && order.hqId === locator.hqId &&
    order.version === locator.version && evidence.shop === locator.shop &&
    evidence.origin === locator.origin && evidence.store === locator.store &&
    evidence.orderId === locator.orderId && evidence.hqId === locator.hqId &&
    evidence.version === locator.version && evidence.sourceVerified === true &&
    evidence.current === true && order.member === null && order.attributionVerified === false &&
    evidence.member === null && evidence.customer === null;
}

const hashed = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const ownerKey = s => digest(JSON.stringify([s.shop,s.member,s.customer]));
const revisionOf = record => record ? 'guest-claim-'+record.sequence+'-'+record.status : null;
const requestKey = r => digest(JSON.stringify([r.action,r.target,r.owner,r.origin,r.expected]));

// One store per shop, shared by the simulated nodes. Only irreversible digests
// and transition metadata enter a checkpoint. No raw locator or session.
export function createGuestClaimStore(shop) {
  return openStore(shop, [], false);
}
export function resumeGuestClaimStore(shop, encoded, trustedHead) {
  // The pointer must come from the independent latest-state authority.
  if (!hashed(trustedHead) || typeof encoded !== 'string' || digest(encoded) !== trustedHead)
    throw Error('untrusted claim checkpoint');
  let data;
  try { data=JSON.parse(encoded); } catch { throw Error('invalid claim checkpoint'); }
  if (!key(shop) || data?.version !== 1 || data.scope !== digest(shop) ||
      !Array.isArray(data.entries) || Object.keys(data).length !== 3)
    throw Error('invalid claim checkpoint');
  return openStore(shop,data.entries,true);
}

function openStore(shop, entries, restored) {
  if (!key(shop)) throw Error('invalid shop');
  const claims=new Map(), operations=new Map(), challenges=new Map(), versions=new Map();
  const journal=[], audit=[];
  let closed=false;
  const epoch=restored ? Symbol('renew guest access') : undefined;
  const fields=['action','at','challenge','expected','issuedAt','op','origin','owner','signature','target'];
  function validEntry(r) {
    return r && Object.keys(r).sort().join('|')===fields.join('|') &&
      hashed(r.op) && hashed(r.target) && hashed(r.owner) && origins.has(r.origin) && natural(r.at) &&
      (r.action==='claim' ? r.expected===null && hashed(r.challenge) && hashed(r.signature) &&
        natural(r.issuedAt) && r.issuedAt<=r.at :
        r.action==='revoke' && hashed(r.expected) && r.challenge===null && r.signature===null && r.issuedAt===null);
  }
  function replay(op,signature) {
    if (!operations.has(op)) return null;
    return operations.get(op)===signature ? 'duplicate' : 'conflict';
  }
  // A synchronous commit models one conditional transaction. Check both
  // identifiers again here because verifying the challenge yielded control.
  function commit(r) {
    if (closed || !validEntry(r)) return 'deny';
    const request=requestKey(r), previous=replay(r.op,request);
    if (previous) return previous;
    const prior=claims.get(r.target);
    if (prior && (prior.origin!==r.origin || r.at<prior.at)) return 'deny';
    let result='applied';
    if (r.action==='claim') {
      if (challenges.has(r.challenge))
        return challenges.get(r.challenge)===r.signature ? 'duplicate' : 'conflict';
      if (prior?.status==='revoked' && r.issuedAt<=prior.at) return 'deny';
      if (prior && prior.owner!==r.owner) result='conflict';
      else if (prior?.status==='active') result='unchanged';
      challenges.set(r.challenge,r.signature);
    } else if (!prior || prior.status!=='active' || prior.owner!==r.owner ||
               digest(revisionOf(prior))!==r.expected) return 'deny';

    operations.set(r.op,request);
    journal.push(r);
    if (result==='applied') {
      const sequence=audit.length+1;
      claims.set(r.target,{owner:r.owner,origin:r.origin,at:r.at,sequence,
        status:r.action==='claim'?'active':'revoked'});
      versions.set(r.owner,sequence);
      audit.push({sequence,action:r.action,origin:r.origin,at:r.at});
    }
    return result;
  }
  // Derive current access and revocations from a single journal, not a
  // second mutable list of active orders. Reject repeated/malformed entries.
  for (const entry of entries) {
    const before=journal.length;
    commit(entry);
    if (journal.length!==before+1) throw Error('invalid claim checkpoint');
  }
  function close() {
    if (closed) throw Error('claim store closed');
    closed=true;
    const encoded=JSON.stringify({version:1,scope:digest(shop),entries:journal});
    return {encoded,head:digest(encoded)};
  }
  function attach(bindings,source) {
    if (closed || typeof bindings?.matches!=='function' || typeof source?.current!=='function' ||
        typeof source?.verify!=='function' || typeof source?.now!=='function')
      throw Error('invalid guest claim adapter');
    const authorized=(s,now)=>!closed && natural(now) && s?.claimEpoch===epoch &&
      validSession(shop,bindings,s,now);
    function revision(locator) {
      return closed || !validLocator(shop,locator) ? null : revisionOf(claims.get(digest(scope(locator))));
    }
    function ownerRevision(session,now) {
      if (!authorized(session,now)) return null;
      return 'owner-'+(versions.get(ownerKey(session)) ?? 0);
    }
    async function claim(intent,now) {
      try {
        const first={...source.current()};
        if (!authorized(first,now) || !key(intent?.operationId) || !validLocator(shop,intent.locator))
          return 'deny';
        const {origin,store,orderId,hqId,version}=intent.locator;
        const locator=Object.freeze({shop,origin,store,orderId,hqId,version});
        const request={action:'claim',op:digest(intent.operationId),target:digest(scope(locator)),
          origin,owner:ownerKey(first),expected:null};
        const retry=replay(request.op,requestKey(request));
        if (retry) return retry;
        const before=revision(locator);
        const proof=await source.verify(locator,Object.freeze({shop,member:first.member,customer:first.customer}));
        const live=source.current(),end=source.now();
        if (!authorized(live,end) || end<now || !sameSession(first,live) ||
            live.issuedAt!==first.issuedAt || end>=first.expiresAt ||
            !exactProof(locator,live,proof,end)) return 'deny';
        const duplicate=replay(request.op,requestKey(request));
        if (duplicate) return duplicate;
        if (before!==revision(locator)) return 'deny';
        const signature=digest(JSON.stringify([request.target,request.owner,proof.method,
          proof.revision,proof.issuedAt,proof.expiresAt]));
        return commit({...request,challenge:digest(proof.challengeId),signature,at:end,issuedAt:proof.issuedAt});
      } catch { return 'deny'; }
    }
    function revoke(intent,now) {
      try {
        const live=source.current();
        if (!authorized(live,now) || !key(intent?.operationId) || !key(intent.claimRevision) ||
            !validLocator(shop,intent.locator)) return 'deny';
        return commit({action:'revoke',op:digest(intent.operationId),target:digest(scope(intent.locator)),
          origin:intent.locator.origin,owner:ownerKey(live),expected:digest(intent.claimRevision),
          at:now,challenge:null,signature:null,issuedAt:null});
      } catch { return 'deny'; }
    }
    function allows(session,order,evidence,now) {
      if (!authorized(session,now)) return false;
      const locator={shop:order?.shop,origin:order?.origin,store:order?.store,
        orderId:order?.id,hqId:order?.hqId,version:order?.version};
      if (!validLocator(shop,locator) || !sameOriginal(order,evidence,locator)) return false;
      const record=claims.get(digest(scope(locator)));
      return record?.status==='active' && record.owner===ownerKey(session) && now>=record.at;
    }
    return {claim,revoke,allows,revision,ownerRevision,close,audit:()=>structuredClone(audit)};
  }
  return Object.freeze({attach,close,epoch});
}

export function createGuestOrderClaims(shop, bindings, source) {
  return createGuestClaimStore(shop).attach(bindings,source);
}
