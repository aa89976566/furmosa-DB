import assert from 'node:assert/strict';
import { it } from 'node:test';
import { pendingAccess, pendingOwner } from '../weekly-access';
import { pendingPreview, type PendingSnapshot } from '../weekly-pending';

function setup(){
  const intent={channel:'line',route:'member',session:'mock-session',reference:'mock-reference',
    shop:'mock-store',member:'mock-member',customer:'71',subject:'mock-line',generation:'1',
    provider:'mock-provider',issuedAt:1,expiresAt:30};
  const session={...intent,verified:true,expiresAt:20};
  const state={clock:10,live:true,reads:0};
  const access=pendingAccess({
    intent,result:{kind:'return',route:intent.route,reference:intent.reference},
    ledger:{matches:()=>state.live,checkOrder:()=> 'deny'},
    now:()=>state.clock,current:()=>session,read:async()=>{state.reads++;return []}
  });
  return {state,session,intent,access};
}

it('checks session lifetime again after the read, just before rendering',async()=>{
  const {state,access}=setup();
  const finish=await access();
  state.clock=20;
  assert.equal(finish(),null);
  assert.equal(state.reads,1);
});
it('checks the binding again after the read has already resolved',async()=>{
  const {state,access}=setup();
  const finish=await access();
  state.live=false;
  assert.equal(finish(),null);
  assert.equal((await access())(),null);
  assert.equal(state.reads,1);
});
it('rechecks a fresh session and cannot be redirected by mutating the input intent',async()=>{
  const {state,session,intent,access}=setup();
  assert.deepEqual((await access())()?.orders,[]);
  session.session=intent.session='other';
  assert.equal((await access())(),null);
  assert.equal(state.reads,1);
});
it('separates the scope of each provider, shop, person and binding version',()=>{
  const {intent}=setup();
  const keys=new Set([pendingOwner(intent)]);
  for (const field of ['shop','provider','member','customer','subject','generation']){
    keys.add(pendingOwner({...intent,[field]:'82'}));
  }
  assert.equal(keys.size,7);
});
it('withholds two indistinguishable short labels even when their full hashes differ',()=>{
  const ownerKey='scope',generation='1',dueMinor=10000;
  // Deterministic fixture. Both hashes begin with 728E58.
  const orders=['27','6491'].map(id=>({ownerKey,generation,id,active:true,status:'unpaid',
    currency:'TWD',dueMinor,payment:{id:'p'+id,orderId:id,ownerKey,status:'ready',dueMinor,
      expiresAt:60,nonce:'a'.repeat(64)}}));
  const state:PendingSnapshot={verified:true,ownerKey,generation,now:10,orders};
  const buttons=orders.map(order=>{
    const json=JSON.stringify(pendingPreview({...state,orders:[order]},ownerKey,'resume'));
    const key=json.match(/jd=weekly_pending&rev=728e58[a-f0-9]{58}/)?.[0];
    assert.ok(key);
    return key;
  });
  assert.notEqual(buttons[0],buttons[1]);
  for(const data of ['resume',...buttons]) assert.equal(pendingPreview(state,ownerKey,data),null);
});
