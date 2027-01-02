import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CATSHOME_FIXTURE_DB, fixtureProgress, fixtureTransition, isCatshomeStatusFixtureEnabled, fixtureEntityId, type FixtureEvent } from '../catshome-fixture-ledger';

const actor='synthetic-admin';
test('fixture cannot connect to arbitrary, cloud or production database, even if CI flag is present',()=>{
  const ci={CI:'true',DATABASE_URL:CATSHOME_FIXTURE_DB,DIRECT_URL:CATSHOME_FIXTURE_DB};
  assert.equal(isCatshomeStatusFixtureEnabled(ci),true);
  for(const changed of [{CI:'false'},{DATABASE_URL:'postgresql://not-ci'}, {DIRECT_URL:'postgresql://not-ci'},
    {VERCEL_ENV:'preview'}, {VERCEL_ENV:'production'}, {VERCEL:'1'}, {RAILWAY_PROJECT_ID:'fake'}, {RAILWAY_ENVIRONMENT_NAME:'catshome-review'},{RAILWAY_ENVIRONMENT_ID:'fake'},{RAILWAY_SERVICE_ID:'fake'}]) {
    assert.equal(isCatshomeStatusFixtureEnabled({...ci,...changed}),false);
  }
  assert.equal(isCatshomeStatusFixtureEnabled({}),false);
});
test('two synthetic groups advance independently with distinct actor-scoped identity',()=>{
  assert.notEqual(fixtureEntityId(actor,'vendor-direct'),fixtureEntityId(actor,'local-warehouse'));
  assert.notEqual(fixtureEntityId(actor,'vendor-direct'),fixtureEntityId('another-admin','vendor-direct'));
  const vendor:FixtureEvent[]=[], local:FixtureEvent[]=[];
  local.push(fixtureTransition('local-warehouse',actor,local,0,'LOCAL_READY')!);
  local.push(fixtureTransition('local-warehouse',actor,local,1,'DISPATCH_RECORDED')!);
  assert.equal(fixtureProgress('vendor-direct',actor,vendor)?.status,'PENDING');
  assert.equal(fixtureProgress('local-warehouse',actor,local)?.status,'DISPATCH_RECORDED');
  vendor.push(fixtureTransition('vendor-direct',actor,vendor,0,'VENDOR_ACKNOWLEDGED')!);
  assert.equal(fixtureProgress('vendor-direct',actor,vendor)?.status,'VENDOR_ACKNOWLEDGED');
  assert.equal(fixtureProgress('local-warehouse',actor,local)?.revision,2);
});
test('replays, stale revision, skip or group-incompatible transitions never append',()=>{
  const first=fixtureTransition('vendor-direct',actor,[],0,'VENDOR_ACKNOWLEDGED')!;
  assert.equal(fixtureTransition('vendor-direct',actor,[first],0,'VENDOR_ACKNOWLEDGED'),null);
  assert.equal(fixtureTransition('vendor-direct',actor,[first],0,'DISPATCH_RECORDED'),null);
  assert.equal(fixtureTransition('vendor-direct',actor,[],0,'DELIVERY_RECORDED'),null);
  assert.equal(fixtureTransition('vendor-direct',actor,[],0,'LOCAL_READY'),null);
  assert.equal(fixtureTransition('local-warehouse',actor,[],0,'VENDOR_ACKNOWLEDGED'),null);
});
test('duplicate, malformed, cross-group, cross-actor and forged progress history fail closed',()=>{
  const first=fixtureTransition('vendor-direct',actor,[],0,'VENDOR_ACKNOWLEDGED')!;
  for(const events of [[first,first],[{...first,metadataJson:'invalid'}],[{...first,newStatus:'DELIVERY_RECORDED'}],[{...first,actorId:'another-admin'}],[{...first,metadataJson:JSON.stringify({version:'old-version',group:'vendor-direct',revision:1})}]]) {
    assert.equal(fixtureProgress('vendor-direct',actor,events),null);
  }
  assert.equal(fixtureProgress('local-warehouse',actor,[first]),null);
  assert.equal(fixtureProgress('vendor-direct','another-admin',[first]),null);
});
test('terminal status is not repeatable; ordered history survives unordered DB read',()=>{
  const first=fixtureTransition('vendor-direct',actor,[],0,'VENDOR_ACKNOWLEDGED')!;
  const second=fixtureTransition('vendor-direct',actor,[first],1,'DISPATCH_RECORDED')!;
  const third=fixtureTransition('vendor-direct',actor,[second,first],2,'DELIVERY_RECORDED')!;
  const history=[third,first,second];
  assert.deepEqual(fixtureProgress('vendor-direct',actor,history),{revision:3,status:'DELIVERY_RECORDED',next:null});
  assert.equal(fixtureTransition('vendor-direct',actor,history,3,'DELIVERY_RECORDED'),null);
});
