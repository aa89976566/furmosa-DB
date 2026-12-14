// Offline only. One shop and LINE provider. The session, current binding,
// email contact revision and time come from trusted mock servers, never form fields.
import {randomBytes} from 'node:crypto';

export const privacyNotice=Object.freeze({
  version:'draft-20261214-1',
  text:'匠寵使用會員編號、官網帳號、LINE 綁定資料與聯絡方式，提供會員、訂單及換罐服務。'+
    '優惠訊息由你逐項選擇。可隨時在會員中心取消，不影響購物、換罐或原有點數。'+
    '如需查詢、更正或申請刪除個人資料，請到會員中心或聯繫客服。'
});
const key=s=>typeof s==='string' && s.length>0 && s.trim()===s;
const time=n=>Number.isSafeInteger(n) && n>=0;
const channels=['email','line'];
function destination(s,channel){
  if (channel==='email') return key(s.emailVersion)?s.emailVersion:null;
  return key(s.subject)?JSON.stringify([s.subject,s.generation]):null;
}
function prompt(action,channel){
  if (action==='delete-request') return '送出個資刪除申請後，將由專人核對資料範圍，不會立即刪除會員或訂單。';
  const label=channel==='email'?'Email':'LINE';
  return action==='subscribe'?'我願意透過 '+label+' 收到匠寵新品與優惠訊息。':'取消 '+label+' 新品與優惠訊息。';
}

export function simulatePrivacy(ledger){
  const preferences=new Map(), intents=new Map(), events=[];
  function identify(s,now){
    if (!s || s.verified!==true || !key(s.session) || !time(now) || !time(s.issuedAt) ||
        !time(s.expiresAt) || now<s.issuedAt || now>=s.expiresAt ||
        !(s.channel==='web' || (s.channel==='line' && key(s.subject))) ||
        !ledger.matches(s)) return null;
    const owner=JSON.stringify([s.shop,s.member,s.customer]);
    const scope=JSON.stringify([owner,s.session,s.channel,s.subject,s.generation]);
    if (!preferences.has(owner)) preferences.set(owner,{pending:false,
      email:{revision:0,target:null},line:{revision:0,target:null}});
    return {scope,state:preferences.get(owner)};
  }
  function read(s,now){
    const auth=identify(s,now);
    if (!auth) return null;
    const {state}=auth;
    const enabled=c=>!state.pending && state[c].target!==null && state[c].target===destination(s,c);
    return {email:enabled('email'),line:enabled('line'),deletion:state.pending?'pending-review':'none'};
  }
  function begin(s,{action,channel},now){
    const auth=identify(s,now);
    if (!auth) return null;
    const {scope,state}=auth;
    if (action==='delete-request'){
      if (channel!==undefined) return null;
    } else {
      if (!channels.includes(channel) || !['subscribe','withdraw'].includes(action)) return null;
      if (action==='subscribe' && (state.pending || !destination(s,channel) ||
          s.channel!==(channel==='email'?'web':'line'))) return null;
    }
    const id=randomBytes(24).toString('hex');
    intents.set(id,{scope,action,channel,issuedAt:now,expiresAt:s.expiresAt,
      revision:state[channel]?.revision,target:channel?destination(s,channel):null,used:false});
    return {id,notice:privacyNotice.version,disclosure:privacyNotice.text,text:prompt(action,channel)};
  }
  function confirm(s,id,confirmed,now){
    const auth=identify(s,now),t=intents.get(id);
    if (!auth || !t || auth.scope!==t.scope) return 'deny';
    if (t.used) return 'duplicate';
    t.used=true;
    if (now<t.issuedAt || now>=t.expiresAt) return 'stale';
    if (confirmed!==true) return 'cancelled';
    const {state}=auth;
    const {action,channel}=t;
    if (action==='delete-request'){
      if (state.pending) return 'pending-review';
      // Precaution in this preview only. Never erase records or close an account.
      state.pending=true;
    } else {
      const choice=state[channel];
      if (action==='subscribe' && (state.pending || choice.revision!==t.revision ||
          destination(s,channel)!==t.target)) return 'stale';
      // Even withdrawing an unchecked preference invalidates older grant screens.
      choice.revision++;
      choice.target=action==='subscribe'?t.target:null;
    }
    events.push({sequence:events.length+1,action,channel:channel??null,
      origin:s.channel,notice:privacyNotice.version,at:now});
    return action==='delete-request'?'pending-review':'applied';
  }
  return {begin,confirm,read,audit:()=>structuredClone(events)};
}
