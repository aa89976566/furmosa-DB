// Offline LINE member history. All inputs are synthetic private server records.
// Only the output of the final synchronous check is suitable for display.
const key = v => typeof v === 'string' && v.length > 0 && v.trim() === v;
const natural = v => Number.isSafeInteger(v) && v >= 0;
const origins = new Set(['shopify', 'line', 'hq', 'partner']);
const sessionKeys = ['shop','provider','member','customer','subject','generation','session','reference'];

// One immutable original order per HQ key. A partner's own order namespace
// includes its store. An HQ mirror keeps the original channel and key.
function sameSource(order, proof) {
  return proof?.orderId === order.id && proof.shop === order.shop &&
    proof.hqId === order.hqId && proof.origin === order.origin &&
    proof.store === order.store && proof.version === order.version;
}

function visible(ledger, claims, session, order, evidence, now) {
  if (!order || order.shop !== session.shop || !origins.has(order.origin) ||
      !key(order.id) || !key(order.hqId) || !key(order.version) ||
      (order.origin === 'partner' ? !key(order.store) : order.store !== null) ||
      order.snapshotId !== order.id || order.deleted !== false || order.archived !== false ||
      !sameSource(order, evidence) || evidence.sourceVerified !== true || evidence.current !== true)
    return false;

  const direct = order.member === session.member && order.attributionVerified === true;
  const guest = order.member === null && order.attributionVerified === false &&
    claims?.allows(session,order,evidence,now) === true;
  if (!direct && !guest) return false;
  if (guest) return true;

  if (order.origin === 'shopify')
    return ledger.checkOrder(session, order, evidence) === 'visible' &&
      (evidence.member === undefined || evidence.member === session.member);
  // Native sources must independently attest the exact original HQ owner.
  // A phone, POS store, current chat subject or Shopify customer alone is insufficient.
  return evidence.member === session.member;
}

// Mirrors the decimal strings stored by shopifySnapshot. No float rounding,
// guessing a missing currency, or silently substituting zero for unknowns.
function minor(value) {
  if (typeof value !== 'string' || !/^\d{1,14}(?:\.\d{1,2})?$/.test(value)) return null;
  const [whole, fraction=''] = value.split('.');
  const amount = Number(whole + fraction.padEnd(2,'0'));
  return natural(amount) ? amount : null;
}

// Compare instants, not spellings (Taiwan offset in HQ, UTC in a fresh read).
function instant(value) {
  if (typeof value !== 'string' ||
      !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(value))
    return NaN;
  const day = value.slice(0,10);
  const midnight = new Date(day + 'T00:00:00Z');
  if (!natural(midnight.getTime()) || midnight.toISOString().slice(0,10) !== day) return NaN;
  return Date.parse(value);
}

// Read only the whitelisted fields of an HQ snapshot projection. A net goods
// subtotal and a shipping discount require distinct treatment. The latter is
// attested by the original source, never inferred from a difference in totals.
function matchesShopify({snapshot, order, evidence, statement:s}, now) {
  const raw = snapshot?.order, shipping = raw?.total_shipping_price_set?.shop_money;
  const updatedAt = instant(raw?.updated_at);
  if (snapshot?.schemaVersion !== 1 || !raw || raw.id !== order.id ||
      updatedAt !== instant(evidence.updatedAt) ||
      !natural(updatedAt) || updatedAt > now || updatedAt < order.placedAt ||
      instant(raw.created_at) !== order.placedAt ||
      raw.currency !== 'TWD' || shipping?.currency_code !== 'TWD' ||
      raw.financial_status !== s.status || !natural(s.shippingDiscountMinor) ||
      s.shippingDiscountMinor > s.shippingMinor || s.shippingDiscountMinor > s.discountMinor)
    return false;
  if (order.cancelled) {
    const at = instant(raw.cancelled_at);
    if (!natural(at) || at < order.placedAt || at > updatedAt) return false;
  } else if (raw.cancelled_at !== null) return false;
  const netGoods = s.goodsMinor - (s.discountMinor - s.shippingDiscountMinor);
  return minor(raw.subtotal_price) === netGoods && minor(raw.total_discounts) === s.discountMinor &&
    minor(shipping.amount) === s.shippingMinor && minor(raw.total_price) === s.totalMinor;
}

// Input is a complete normalized list of settled receipts/refunds, NOT webhook
// deliveries. The stable event ID identifies the transaction across retries.
function receipts(statement, seen) {
  const {events, hqId, orderId, totalMinor} = statement;
  if (!Array.isArray(events)) return null;
  const unique = new Map();
  const captures = new Map();
  let capturedMinor = 0, refundedMinor = 0;
  for (const e of events) {
    if (!e || !key(e.id) || e.hqId !== hqId || e.orderId !== orderId ||
        e.currency !== 'TWD' || e.settled !== true || !natural(e.amountMinor) ||
        e.amountMinor === 0 || !['capture','refund'].includes(e.kind) ||
        (e.kind === 'capture' ? e.parent !== null : !key(e.parent))) return null;
    const prior = unique.get(e.id);
    if (prior) {
      if (prior.kind !== e.kind || prior.parent !== e.parent || prior.amountMinor !== e.amountMinor)
        return null;
      continue;
    }
    if (seen.has(e.id)) return null;
    seen.add(e.id);
    unique.set(e.id, e);
    if (e.kind === 'capture') {
      capturedMinor += e.amountMinor;
      if (!natural(capturedMinor) || capturedMinor > totalMinor) return null;
      captures.set(e.id, e.amountMinor);
    }
  }
  // A refund may be delivered before its parent. Limit it per capture, not just per order.
  for (const e of unique.values()) {
    if (e.kind !== 'refund') continue;
    const available = captures.get(e.parent);
    if (available === undefined || e.amountMinor > available) return null;
    captures.set(e.parent, available - e.amountMinor);
    refundedMinor += e.amountMinor;
  }
  return {capturedMinor, refundedMinor, paidMinor:capturedMinor - refundedMinor};
}

// Cancellation is independent of settlement. Never infer cash movement from
// HQ "partial" or "refunded", which can also mean part-paid or voided.
function consistent(status, total, {capturedMinor:paid, refundedMinor:refund}) {
  switch (status) {
    case 'pending': return paid === 0 && total > 0;
    case 'voided': return paid === 0;
    case 'paid': return paid === total && refund === 0;
    case 'partially_paid': return paid > 0 && paid < total && refund === 0;
    case 'partially_refunded': return paid === total && refund > 0 && refund < paid;
    case 'refunded': return paid === total && paid > 0 && refund === paid;
    default: return false;
  }
}

function summary(order, statement, seen) {
  if (!sameSource(order, statement) || statement.complete !== true ||
      statement.verified !== true || statement.currency !== 'TWD' ||
      typeof order.cancelled !== 'boolean') return null;
  const {goodsMinor, shippingMinor, discountMinor, totalMinor, status} = statement;
  // Pre-discount components, all in hundredths of NT$; do not use an already
  // discounted Shopify subtotal as gross merchandise value.
  if (![goodsMinor, shippingMinor, discountMinor, totalMinor].every(natural) ||
      !natural(goodsMinor + shippingMinor) ||
      goodsMinor + shippingMinor - discountMinor !== totalMinor) return null;
  const amounts = receipts(statement, seen);
  if (!amounts || !consistent(status, totalMinor, amounts)) return null;
  return {
    origin:order.origin, placedAt:order.placedAt, orderState:order.cancelled ? 'cancelled' : 'open',
    paymentState:status, currency:'TWD', goodsMinor, shippingMinor, discountMinor, totalMinor,
    ...amounts,
  };
}

function history(ledger, claims, session, batch, revision, now) {
  if (!batch || batch.shop !== session.shop || batch.member !== session.member ||
      batch.revision !== revision || batch.complete !== true || batch.errorFree !== true ||
      !Array.isArray(batch.rows)) return null;
  const originals = new Set(), hq = new Set(), events = new Set(), output = [];
  for (const row of batch.rows) {
    const {order, evidence, statement} = row ?? {};
    if (!visible(ledger, claims, session, order, evidence, now) ||
        !natural(order.placedAt) || order.placedAt > now) return null;
    const id = JSON.stringify([order.shop, order.origin, order.store, order.id]);
    if (originals.has(id) || hq.has(order.hqId)) return null;
    originals.add(id);
    hq.add(order.hqId);
    const item = summary(order, statement, events);
    if (!item || (order.origin === 'shopify' && !matchesShopify(row, now))) return null;
    output.push(item);
  }
  return output.sort((a,b) => b.placedAt - a.placedAt);
}

function valid(ledger, session, now) {
  return session?.verified === true && session.channel === 'line' && session.route === 'member' &&
    sessionKeys.every(k => key(session[k])) && ledger.matches(session) === true &&
    natural(now) && natural(session.issuedAt) && natural(session.expiresAt) &&
    session.issuedAt <= now && now < session.expiresAt;
}

// The existing enrollment return is a locator, never a proof of ownership.
function returnedToMember(source, session, now) {
  const {intent, result, ledger} = source;
  return intent?.channel === 'line' && intent.route === 'member' &&
    result?.kind === 'return' && result.route === 'member' && result.reference === intent.reference &&
    natural(intent.issuedAt) && natural(intent.expiresAt) && intent.issuedAt <= now &&
    now < intent.expiresAt && sessionKeys.every(k => intent[k] === session[k]) &&
    ledger.matches(intent) === true;
}

// A combined revision must already cover ownership, pricing AND payments.
// For separate settlement feeds require a matching version in the snapshot
// and the live authority. Never fall back silently when one is unavailable.
function prepareGate(source) {
  const {ledger,settlementRevision}=source,claims=source.claims ?? null;
  const start=source.now(),session={...source.current()};
  if (!valid(ledger,session,start) || !returnedToMember(source,session,start)) return null;
  const until=source.intent.expiresAt;
  const owner=Object.freeze({shop:session.shop,member:session.member});
  const revision=source.revision(owner);
  const money=settlementRevision===undefined ? undefined : source.settlementRevision(owner);
  const rights=claims && claims.ownerRevision(session,start);
  if (!key(revision) || (settlementRevision!==undefined && !key(money)) ||
      (claims && (!key(rights) || typeof claims.allows!=='function'))) return null;
  let lastCheck=start;
  function current() {
    const now=source.now(),s=source.current();
    if (source.ledger!==ledger || (source.claims ?? null)!==claims ||
        !valid(ledger,s,now) || now<lastCheck || now>=session.expiresAt || now>=until ||
        s.issuedAt!==session.issuedAt || sessionKeys.some(k=>s[k]!==session[k]) ||
        !returnedToMember(source,s,now) || source.revision(owner)!==revision ||
        (claims && claims.ownerRevision(s,now)!==rights) ||
        source.settlementRevision!==settlementRevision ||
        (settlementRevision!==undefined && source.settlementRevision(owner)!==money)) return null;
    lastCheck=now;
    return {now,session:s};
  }
  return {ledger,claims,owner,revision,money,current};
}

// Keep the raw batch out of the release closure. Only allow-listed totals
// survive the read. Recheck authority after the caller's last await.
async function project(source,gate) {
  const batch=await source.read(gate.owner);
  const live=gate.current();
  if (!live || batch?.settlementRevision!==gate.money) return null;
  return history(gate.ledger,gate.claims,live.session,batch,gate.revision,live.now);
}
export async function prepareHistory(source) {
  const hidden=()=>null;
  try {
    const gate=prepareGate(source);
    if (!gate) return hidden;
    let summary=await project(source,gate);
    if (!summary) return hidden;
    return () => {
      try {
        if (summary && gate.current()) return structuredClone(summary);
      } catch {
        // A transient failure cannot be repaired by reusing an older reply.
      }
      summary=null;
      return null;
    };
  } catch {
    return hidden;
  }
}
