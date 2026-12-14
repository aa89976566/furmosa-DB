// Offline projection only. Inputs are synthetic trusted-server records.
// It never grants points, changes ownership, or decides promotion eligibility.
const text = v => typeof v === 'string' && v.length > 0 && v.trim() === v;
const integer = v => Number.isSafeInteger(v) && v !== 0;
const ledgers = new Set(['shopping','refill']);
const reasons = new Set(['earn','redeem','refund','reversal','adjustment']);
const channels = new Set(['shopify','line','hq','partner','refill']);

function identity(value) {
  return value && value.verified === true &&
    [value.shop,value.owner,value.subject,value.generation,value.session].every(text);
}

function matches(intent,current,now) {
  return identity(intent) && identity(current) && Number.isSafeInteger(now) && now >= 0 &&
    Number.isSafeInteger(intent.expiresAt) && now < intent.expiresAt &&
    ['shop','owner','subject','generation','session'].every(k=>intent[k]===current[k]);
}

function eventShape(e) {
  if (!e || !text(e.key) || !ledgers.has(e.ledger) || !integer(e.points) ||
      !reasons.has(e.reason) || !channels.has(e.channel) || !text(e.origin) ||
      !Number.isSafeInteger(e.occurredAt) || e.occurredAt < 0 || e.verified !== true) return false;
  for (const k of ['store','pet','activity','redemption','reverses'])
    if (e[k] != null && !text(e[k])) return false;
  return true;
}

function canonical(e) {
  return JSON.stringify({key:e.key,ledger:e.ledger,points:e.points,reason:e.reason,
    channel:e.channel,origin:e.origin,occurredAt:e.occurredAt,store:e.store??null,
    pet:e.pet??null,activity:e.activity??null,redemption:e.redemption??null,
    reverses:e.reverses??null,verified:true});
}

export function projectPointHistory(events) {
  if (!Array.isArray(events)) return null;
  const unique=new Map();
  for (const e of events) {
    if (!eventShape(e)) return null;
    const prior=unique.get(e.key), encoded=canonical(e);
    if (prior && prior.encoded!==encoded) return null;
    if (!prior) unique.set(e.key,{event:{...e},encoded});
  }
  const reversedBy=new Map();
  for (const {event:e} of unique.values()) {
    if (!e.reverses) {
      if (e.reason==='reversal') return null;
      continue;
    }
    const original=unique.get(e.reverses)?.event;
    if (!original || original.ledger!==e.ledger || original.points!==-e.points ||
        original.occurredAt>e.occurredAt || reversedBy.has(e.reverses) ||
        !['refund','reversal'].includes(e.reason)) return null;
    reversedBy.set(e.reverses,e.key);
  }
  // Every valid chain has one root and at most one successor per event.
  // Counting reachable entries detects cycles even at equal timestamps.
  let reachable=0;
  for (const {event:e} of unique.values()) if (!e.reverses) {
    for (let id=e.key; id!==undefined; id=reversedBy.get(id)) reachable++;
  }
  if (reachable!==unique.size) return null;
  const rows=[...unique.values()].map(x=>x.event)
    .sort((a,b)=>a.occurredAt-b.occurredAt || a.key.localeCompare(b.key));
  const grouped={shopping:[],refill:[]};
  const balance={shopping:0,refill:0};
  for (const e of rows) {
    balance[e.ledger]+=e.points;
    if (!Number.isSafeInteger(balance[e.ledger])) return null;
    grouped[e.ledger].push(Object.freeze({key:e.key,points:e.points,reason:e.reason,
      channel:e.channel,occurredAt:e.occurredAt,store:e.store??null,pet:e.pet??null,
      activity:e.activity??null,redemption:e.redemption??null,reverses:e.reverses??null}));
  }
  return Object.freeze({balance:Object.freeze(balance),
    shopping:Object.freeze(grouped.shopping),refill:Object.freeze(grouped.refill)});
}

export async function preparePointHistory(source) {
  if (!source || !identity(source.intent) || typeof source.current!=='function' ||
      typeof source.revision!=='function' || typeof source.read!=='function' ||
      typeof source.now!=='function') return null;
  const {intent}=source, now=source.now();
  if (!matches(intent,source.current(),now)) return null;
  const revision=source.revision(intent.owner);
  if (!text(revision)) return null;
  let events;
  try { events=await source.read(intent.owner); } catch { return null; }
  if (!matches(intent,source.current(),source.now()) || source.revision(intent.owner)!==revision)
    return null;
  return ()=>{
    if (!matches(intent,source.current(),source.now()) || source.revision(intent.owner)!==revision)
      return null;
    return projectPointHistory(events);
  };
}
