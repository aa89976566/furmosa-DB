// Private LINE member preview. Only verified server adapters may supply data.
// Deliberately excludes points operations, codes, customer keys and raw events.
import {projectPointHistory} from './points-ledger.mjs';
import {prepareWelcomeReview} from './welcome-review.mjs';

const key=v=>typeof v==='string' && v.length>0 && v.trim()===v;
const natural=v=>Number.isSafeInteger(v) && v>=0;

function readBalance(batch,owner,revision,now) {
  if (batch?.shop!==owner.shop || batch.member!==owner.member || batch.revision!==revision ||
      batch.complete!==true || batch.errorFree!==true || batch.verified!==true ||
      !natural(batch.expiresAt) || now>=batch.expiresAt || !Array.isArray(batch.events)) return null;
  for (const e of batch.events) {
    if (e?.shop!==owner.shop || e.member!==owner.member || e.occurredAt>now) return null;
  }
  const projection=projectPointHistory(batch.events);
  // A truncated statement must not look like a zero balance. Require
  // independent closing totals from both ledgers in the same snapshot.
  if (!projection || projection.balance.shopping!==batch.closing?.shopping ||
      projection.balance.refill!==batch.closing?.refill) return null;
  return projection.balance;
}

function flex(balance,card) {
  const text=(value,style={})=>({type:'text',text:value,wrap:true,...style});
  const amount=(label,n)=>({type:'box',layout:'horizontal',alignItems:'center',contents:[
    text(label,{size:'sm',flex:3}),text(n.toLocaleString('zh-TW')+' 點',
      {size:'lg',weight:'bold',align:'end',flex:5}),
  ]});
  return {type:'flex',altText:'匠寵會員中心｜我的點數',contents:{type:'bubble',
    header:{type:'box',layout:'vertical',backgroundColor:'#FFD54A',contents:[
      text('我的點數',{weight:'bold',size:'lg',color:'#222019'})]},
    body:{type:'box',layout:'vertical',spacing:'md',contents:[
      amount('購物點數',balance.shopping),amount('換罐點數',balance.refill),
      ...(card?[{type:'separator',margin:'md'},text(card.title,{size:'md',weight:'bold'}),
        text(card.detail,{size:'sm',color:'#555555'})]:[]),
    ]}}};
}

const unavailable=()=>({type:'text',text:'暫時無法查詢會員權益，請稍後再試。'});

// Use the existing member return, order, guest and redemption gates. Only
// after they pass may we read the owner's independent points snapshot.
// Call the returned function after the last await, just before sending.
export async function prepareMemberBenefits(source) {
  try {
    const {shop,member}=source.intent;
    const owner=Object.freeze({shop,member});
    const {readPoints,pointRevision}=source;
    if (typeof readPoints!=='function' || typeof pointRevision!=='function') return unavailable;
    const offer=await prepareWelcomeReview(source);
    if (!offer()) return unavailable;
    const revision=source.pointRevision(owner);
    if (!key(revision)) return unavailable;
    let last=source.now();
    function current() {
      const now=source.now();
      if (!natural(last) || !natural(now) || now<last || source.readPoints!==readPoints ||
          source.pointRevision!==pointRevision || source.pointRevision(owner)!==revision) return null;
      last=now;
      return offer();
    }
    if (!current()) return unavailable;
    const batch=await source.readPoints(owner);
    const review=current();
    if (!review) return unavailable;
    const balance=readBalance(batch,owner,revision,last);
    if (!balance) return unavailable;
    const until=batch.expiresAt;
    let message=flex(balance,review.card);
    return ()=>{
      try {
        if (message && current() && last<until) return structuredClone(message);
      } catch {
        // Never allow an older response to become valid again after an outage.
      }
      message=null;
      return unavailable();
    };
  } catch { return unavailable; }
}
