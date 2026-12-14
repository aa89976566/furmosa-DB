// Private offline audit, never an authorization, discount or code reissue.
// All offer facts are normalized together by a trusted server, never a request.
import {prepareHistory} from './order-history.mjs';

const key=v=>typeof v==='string' && v.length>0 && v.trim()===v;
const natural=v=>Number.isSafeInteger(v) && v>=0;
const fields=new Map([['PRODUCT','productDiscounts'],['ORDER','orderDiscounts'],['SHIPPING','shippingDiscounts']]);

function pair(a,b) {
  if (a?.active===false || b?.active===false) return 'inactive';
  if (a?.active!==true || b?.active!==true || !fields.has(a.discountClass) ||
      !fields.has(b.discountClass)) return 'unknown';
  const left=a.combinesWith?.[fields.get(b.discountClass)];
  const right=b.combinesWith?.[fields.get(a.discountClass)];
  if (left===false || right===false) return 'blocked';
  // This says nothing about overlap of cart lines, quantities, buyer rules,
  // minimum spend, other codes or the result selected by Shopify checkout.
  return left===true && right===true ? 'configuration-only' : 'unknown';
}

function audience(facts,welcome) {
  if (welcome?.active===false) return 'inactive';
  if (welcome?.active!==true || welcome.discountClass!=='PRODUCT' ||
      facts.oncePerCustomer!==true || !natural(facts.redemptions)) return 'unknown';
  if (facts.redemptions>0) return 'redeemed';
  if (facts.inSegment===false) return 'outside-segment';
  return facts.inSegment===true ? 'unused-in-segment' : 'unknown';
}

function prior(rows,coverage,channels) {
  if (coverage?.guests!==true || channels.some(c=>coverage[c]!==true)) return 'unknown';
  const scoped=rows.filter(r=>channels.includes(r.origin));
  if (scoped.some(r=>r.paymentState==='paid' && r.orderState==='open' && r.paidMinor>0))
    return 'paid';
  return scoped.length ? 'review' : 'none';
}

function review(rows,facts) {
  const {welcome,five,christmas,shipping,weekly}=facts.offers??{};
  const group=audience(facts,welcome);
  const allHistory=prior(rows,facts.coverage,['shopify','line','hq','partner']);
  const reviewReturns=rows.some(r=>r.orderState==='cancelled' || r.paymentState==='voided' ||
    r.refundedMinor>0);
  // No "first order" promise. Unresolved returns, absent coverage and unsettled
  // orders must not turn into a newly issued code or a restored benefit.
  const neutral=group==='unused-in-segment' && allHistory==='none';
  return {
    audience:group,shopifyHistory:prior(rows,facts.coverage,['shopify']),allHistory,reviewReturns,
    combinations:{welcomeFive:pair(welcome,five),welcomeChristmas:pair(welcome,christmas),
      welcomeShipping:pair(welcome,shipping),welcomeWeekly:pair(welcome,weekly),
      fiveChristmas:pair(five,christmas)},
    card:neutral ? {title:'新會員加入禮',detail:'指定商品優惠以結帳結果為準'} : null,
  };
}

// Only card is a customer-facing preview. It has no price, code, CTA or claim.
// Revision must cover rules, audience membership, usage and coverage together.
// The history gate separately protects binding, original orders, guest claims
// and late settlement changes through the final synchronous release.
export async function prepareWelcomeReview(source) {
  const hidden=()=>null;
  try {
    const {offerRevision,readOffer}=source;
    if (typeof offerRevision!=='function' || typeof readOffer!=='function') return hidden;
    const {shop,member,customer}=source.intent;
    const history=await prepareHistory(source);
    if (!history()) return hidden;
    const owner=Object.freeze({shop,member,customer});
    const historyRevision=source.revision({shop,member});
    const revision=source.offerRevision(owner);
    if (!key(revision) || !key(historyRevision) || !history()) return hidden;
    const facts=await source.readOffer(owner);
    if (facts?.verified!==true || facts.shop!==shop || facts.member!==member ||
        facts.customer!==customer || facts.code!=='FMMEMBER90' ||
        facts.historyRevision!==historyRevision || facts.revision!==revision ||
        !natural(facts.expiresAt)) return hidden;
    const until=facts.expiresAt;
    let last=0;
    function current() {
      const now=source.now();
      if (!natural(now) || now<last || now>=until || source.offerRevision!==offerRevision ||
          source.readOffer!==readOffer || source.offerRevision(owner)!==revision) return null;
      last=now;
      return history();
    }
    const rows=current();
    if (!rows) return hidden;
    let result=review(rows,facts);
    return ()=>{
      try {
        if (result && current()) return structuredClone(result);
      } catch {
        // A temporary outage must not revive an old coupon preview.
      }
      result=null;
      return null;
    };
  } catch { return hidden; }
}
