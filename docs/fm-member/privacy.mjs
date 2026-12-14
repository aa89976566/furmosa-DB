// Offline only. One shop and LINE provider. The session, current binding,
// email contact revision and time come from trusted mock servers, never form fields.
import {createHash,randomBytes} from 'node:crypto';

export const privacyNotice=Object.freeze({
  version:'draft-20261214-1',
  text:'匠寵使用會員編號、官網帳號、LINE 綁定資料與聯絡方式，提供會員、訂單及換罐服務。'+
    '優惠訊息由你逐項選擇。可隨時在會員中心取消，不影響購物、換罐或原有點數。'+
    '如需查詢、更正或申請刪除個人資料，請到會員中心或聯繫客服。'
});
const key=s=>typeof s==='string' && s.length>0 && s.trim()===s;
const time=n=>Number.isSafeInteger(n) && n>=0;
const digest=s=>typeof s==='string' && /^[a-f0-9]{64}$/.test(s);
const hash=s=>createHash('sha256').update(s).digest('hex');
const channels=['email','line'];
const actions=['subscribe','withdraw','delete-request'];
const outcomes=['applied','pending-review','stale','cancelled'];
const empty=()=>({pending:false,email:{revision:0,target:null},line:{revision:0,target:null}});
const copy=value=>structuredClone(value);
function validChoice(choice){
  return choice && Number.isSafeInteger(choice.revision) && choice.revision>=0 &&
    (choice.target===null || digest(choice.target));
}
function validState(state){
  return state && typeof state.pending==='boolean' &&
    validChoice(state.email) && validChoice(state.line);
}
function destination(s,channel){
  const raw=channel==='email' ? (key(s.emailVersion)?s.emailVersion:null) :
    (key(s.subject)?JSON.stringify([s.subject,s.generation]):null);
  return raw===null ? null : hash(JSON.stringify([channel,raw]));
}
function prompt(action,channel){
  if (action==='delete-request') return '送出個資刪除申請後，將由專人核對資料範圍，不會立即刪除會員或訂單。';
  const label=channel==='email'?'Email':'LINE';
  return action==='subscribe'?'我願意透過 '+label+' 收到匠寵新品與優惠訊息。':'取消 '+label+' 新品與優惠訊息。';
}

// One object models a transactional private store shared by several workers.
// The trusted checkpoint head is held separately from the encoded payload.
export function createPrivacyStore(){
  return openStore([],[],[],[]);
}
export function resumePrivacyStore(encoded,trustedHead){
  if (!digest(trustedHead) || typeof encoded!=='string' || hash(encoded)!==trustedHead)
    throw Error('untrusted checkpoint');
  let data;
  try { data=JSON.parse(encoded); } catch { throw Error('invalid checkpoint'); }
  if (data?.version!==1 || !Array.isArray(data.owners) || !Array.isArray(data.intents) ||
      !Array.isArray(data.receipts) || !Array.isArray(data.events))
    throw Error('invalid checkpoint');
  return openStore(data.owners,data.intents,data.receipts,data.events);
}
function openStore(ownerRows,intentRows,receiptRows,eventRows){
  const owners=new Map(),intents=new Map(),receipts=new Map();
  for(const row of ownerRows){
    if (!row || !digest(row.owner) || owners.has(row.owner) || !validState(row.state))
      throw Error('invalid checkpoint');
    owners.set(row.owner,copy(row.state));
  }
  for(const row of intentRows){
    const t=row?.intent;
    const shape=t?.action==='delete-request'
      ? t.channel===null && t.revision===null && t.target===null
      : channels.includes(t?.channel) && Number.isSafeInteger(t?.revision) &&
        t.revision>=0 && (t.action==='withdraw' ? t.target===null || digest(t.target) : digest(t.target));
    if (!row || !/^[a-f0-9]{48}$/.test(row.id) || intents.has(row.id) || !t ||
        !digest(t.owner) || !digest(t.scope) || !actions.includes(t.action) ||
        !shape || !time(t.issuedAt) || !time(t.expiresAt) ||
        t.expiresAt<=t.issuedAt || !owners.has(t.owner))
      throw Error('invalid checkpoint');
    intents.set(row.id,copy(t));
  }
  for(const row of receiptRows){
    if (!row || !intents.has(row.id) || receipts.has(row.id) || !outcomes.includes(row.outcome))
      throw Error('invalid checkpoint');
    receipts.set(row.id,row.outcome);
  }
  const events=copy(eventRows);
  if (events.some((e,i)=>!e || e.sequence!==i+1 || !actions.includes(e.action) ||
      !(e.channel===null || channels.includes(e.channel)) ||
      !['web','line'].includes(e.origin) || e.notice!==privacyNotice.version || !time(e.at)))
    throw Error('invalid checkpoint');
  let closed=false;
  const current=()=>!closed;
  function state(owner,create=false){
    if (closed || !digest(owner)) return null;
    if (!owners.has(owner) && create) owners.set(owner,empty());
    const value=owners.get(owner);
    return value?copy(value):null;
  }
  function begin(id,intent){
    if (closed || !/^[a-f0-9]{48}$/.test(id) || intents.has(id) || !intent ||
        !digest(intent.owner) || !digest(intent.scope) || !owners.has(intent.owner))
      return false;
    intents.set(id,copy(intent));
    return true;
  }
  // Synchronous compare-and-swap model. Real adapters must perform the same
  // intent receipt, owner revision and state update in one database transaction.
  function confirm(id,claim){
    if (closed || !claim || !digest(claim.scope) || !digest(claim.owner) ||
        !['web','line'].includes(claim.origin) || !claim.targets ||
        !(claim.targets.email===null || digest(claim.targets.email)) ||
        !(claim.targets.line===null || digest(claim.targets.line))) return 'deny';
    const t=intents.get(id);
    if (!t || t.owner!==claim.owner || t.scope!==claim.scope) return 'deny';
    if (receipts.has(id)) return 'duplicate';
    let outcome;
    if (!time(claim.now) || claim.now<t.issuedAt || claim.now>=t.expiresAt) outcome='stale';
    else if (claim.confirmed!==true) outcome='cancelled';
    else {
      const owner=owners.get(t.owner);
      if (!owner) return 'deny';
      if (t.action==='delete-request'){
        outcome='pending-review';
        if (!owner.pending){
          owner.pending=true;
          events.push({sequence:events.length+1,action:t.action,channel:null,
            origin:claim.origin,notice:privacyNotice.version,at:claim.now});
        }
      } else {
        const choice=owner[t.channel],target=claim.targets?.[t.channel]??null;
        if (t.action==='subscribe' && (owner.pending || choice.revision!==t.revision ||
            target!==t.target)) outcome='stale';
        else {
          choice.revision++;
          choice.target=t.action==='subscribe'?t.target:null;
          events.push({sequence:events.length+1,action:t.action,channel:t.channel,
            origin:claim.origin,notice:privacyNotice.version,at:claim.now});
          outcome='applied';
        }
      }
    }
    receipts.set(id,outcome);
    return outcome;
  }
  function close(){
    if (closed) throw Error('already closed');
    const encoded=JSON.stringify({version:1,
      owners:[...owners].map(([owner,state])=>({owner,state})),
      intents:[...intents].map(([id,intent])=>({id,intent})),
      receipts:[...receipts].map(([id,outcome])=>({id,outcome})),
      events});
    closed=true;
    return {encoded,head:hash(encoded)};
  }
  return {current,state,begin,confirm,close,audit:()=>closed?[]:copy(events)};
}

export function simulatePrivacy(ledger,store=createPrivacyStore()){
  function identify(s,now){
    if (!store.current() || !s || s.verified!==true || !key(s.session) || !time(now) ||
        !time(s.issuedAt) || !time(s.expiresAt) || now<s.issuedAt || now>=s.expiresAt ||
        !(s.channel==='web' || (s.channel==='line' && key(s.subject))) ||
        !ledger.matches(s)) return null;
    const owner=hash(JSON.stringify([s.shop,s.member,s.customer]));
    const scope=hash(JSON.stringify([owner,s.session,s.channel,s.subject,s.generation]));
    const state=store.state(owner,true);
    return state?{owner,scope,state}:null;
  }
  function read(s,now){
    const auth=identify(s,now);
    if (!auth) return null;
    const state=store.state(auth.owner);
    if (!state) return null;
    const enabled=c=>!state.pending && state[c].target!==null &&
      state[c].target===destination(s,c);
    return {email:enabled('email'),line:enabled('line'),
      deletion:state.pending?'pending-review':'none'};
  }
  function begin(s,{action,channel},now){
    const auth=identify(s,now);
    if (!auth) return null;
    const {owner,scope,state}=auth;
    if (action==='delete-request'){
      if (channel!==undefined) return null;
      channel=null;
    } else {
      if (!channels.includes(channel) || !['subscribe','withdraw'].includes(action)) return null;
      if (action==='subscribe' && (state.pending || !destination(s,channel) ||
          s.channel!==(channel==='email'?'web':'line'))) return null;
    }
    let id;
    do { id=randomBytes(24).toString('hex'); }
    while(!store.begin(id,{owner,scope,action,channel,issuedAt:now,expiresAt:s.expiresAt,
      revision:channel===null?null:state[channel].revision,
      target:channel===null?null:destination(s,channel)}));
    return {id,notice:privacyNotice.version,disclosure:privacyNotice.text,text:prompt(action,channel)};
  }
  function confirm(s,id,confirmed,now){
    const auth=identify(s,now);
    if (!auth) return 'deny';
    return store.confirm(id,{owner:auth.owner,scope:auth.scope,confirmed,now,
      origin:s.channel,targets:{email:destination(s,'email'),line:destination(s,'line')}});
  }
  return {begin,confirm,read,audit:()=>store.audit()};
}
