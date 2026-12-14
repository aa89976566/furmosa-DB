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
    evidence.member == null && evidence.customer == null;
}

export function createGuestOrderClaims(shop, bindings, source) {
  if (!key(shop) || typeof bindings?.matches !== 'function' ||
      typeof source?.current !== 'function' || typeof source?.verify !== 'function')
    throw Error('invalid guest claim adapter');
  const claims = new Map(), challenges = new Map(), operations = new Map(), audit = [];
  let sequence = 0, closed = false;
  const currentRevision = record => `guest-claim-${record.sequence}-${record.status}`;

  async function claim(intent, now) {
    try {
      if (closed || !intent || !key(intent.operationId) || !validLocator(shop,intent.locator) ||
          !natural(now)) return 'deny';
      const first = {...source.current()};
      if (!validSession(shop,bindings,first,now)) return 'deny';
      const operation = digest(JSON.stringify(['claim',scope(intent.locator),first.member,first.customer]));
      if (operations.has(intent.operationId))
        return operations.get(intent.operationId) === operation ? 'duplicate' : 'conflict';
      const proof = await source.verify(Object.freeze({...intent.locator}),
        Object.freeze({shop:first.shop,member:first.member,customer:first.customer}));
      const live = source.current();
      if (!sameSession(first,live) || !validSession(shop,bindings,live,now) ||
          !exactProof(intent.locator,live,proof,now)) return 'deny';
      const proofSignature = digest(JSON.stringify([scope(intent.locator),proof.method,
        proof.customer ?? proof.member,proof.revision,proof.issuedAt,proof.expiresAt]));
      if (challenges.has(proof.challengeId))
        return challenges.get(proof.challengeId) === proofSignature ? 'duplicate' : 'conflict';
      const id = scope(intent.locator), prior = claims.get(id);
      challenges.set(proof.challengeId,proofSignature);
      operations.set(intent.operationId,operation);
      if (prior?.status === 'active') {
        if (prior.member !== live.member || prior.customer !== live.customer) return 'conflict';
        return 'unchanged';
      }
      if (prior && (prior.member !== live.member || prior.customer !== live.customer)) return 'conflict';
      const record = {locator:{...intent.locator},member:live.member,customer:live.customer,
        status:'active',sequence:++sequence,proofRevision:proof.revision};
      claims.set(id,record);
      audit.push({sequence:record.sequence,action:'claim',origin:intent.locator.origin,at:now});
      return 'applied';
    } catch {
      return 'deny';
    }
  }

  function revoke(intent, now) {
    try {
      if (closed || !intent || !key(intent.operationId) || !key(intent.claimRevision) ||
          !validLocator(shop,intent.locator) || !natural(now)) return 'deny';
      const live = source.current();
      if (!validSession(shop,bindings,live,now)) return 'deny';
      const operation = digest(JSON.stringify(['revoke',scope(intent.locator),live.member,
        live.customer,intent.claimRevision]));
      if (operations.has(intent.operationId))
        return operations.get(intent.operationId) === operation ? 'duplicate' : 'conflict';
      const id=scope(intent.locator), prior=claims.get(id);
      if (!prior || prior.status !== 'active' || prior.member !== live.member ||
          prior.customer !== live.customer || currentRevision(prior) !== intent.claimRevision)
        return 'deny';
      operations.set(intent.operationId,operation);
      const record={...prior,status:'revoked',sequence:++sequence};
      claims.set(id,record);
      audit.push({sequence:record.sequence,action:'revoke',origin:intent.locator.origin,at:now});
      return 'applied';
    } catch {
      return 'deny';
    }
  }

  function allows(session, order, evidence, now) {
    if (closed || !natural(now) || !validSession(shop,bindings,session,now)) return false;
    const locator={shop:order?.shop,origin:order?.origin,store:order?.store,
      orderId:order?.id,hqId:order?.hqId,version:order?.version};
    if (!validLocator(shop,locator) || !sameOriginal(order,evidence,locator)) return false;
    const record=claims.get(scope(locator));
    return record?.status === 'active' && record.member === session.member &&
      record.customer === session.customer;
  }

  function revision(locator) {
    if (!validLocator(shop,locator)) return null;
    const record=claims.get(scope(locator));
    return record ? currentRevision(record) : null;
  }
  function close() { closed=true; }
  return {claim,revoke,allows,revision,close,audit:()=>structuredClone(audit)};
}
