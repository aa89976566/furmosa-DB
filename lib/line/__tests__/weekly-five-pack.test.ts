import {it} from 'node:test';
import assert from 'node:assert/strict';
import {prepareFivePackPricing} from '../weekly-five-pack';

const expected={id:'mock-rule',revision:'r1'};
function fixture() {
  const productId='5';
  const lines=[
    {productId,variantId:'51',category:'five_pack',quantity:4,price:100},
    {productId,variantId:'52',category:'weekly',quantity:1,price:100},
  ];
  const rule={...expected,currency:'TWD',verified:true,complete:true,compatible:true,
    minimum:5,percent:10,startsAt:10,endsAt:20,
    variants:lines.map(({variantId})=>({productId,variantId,priceMinor:10000,
      available:8,verified:true,fivePack:variantId==='51',weekly:variantId==='52'}))};
  return {lines,rule,read:(now=10)=>prepareFivePackPricing(lines,rule,expected,now)};
}

it('four eligible packs plus one weekly-only SKU need separate review, with no partial quote',()=>{
  const {read}=fixture();
  assert.deepEqual(read(),{kind:'weekly-review',eligibleQuantity:4});
});
it('five weekly-only units do not unlock a five-pack discount',()=>{
  const {read,lines}=fixture();
  lines.shift();lines[0].quantity=5;
  assert.deepEqual(read(),{kind:'weekly-review',eligibleQuantity:0});
});
it('an independently verified five-pack SKU remains eligible from the weekly fallback page',()=>{
  const {read,rule,lines}=fixture();
  Object.assign(rule.variants[1],{weekly:false,fivePack:true});
  const result=read();
  assert.equal(result.kind,'ready');
  assert.equal(result.eligibleQuantity,5);
  assert.deepEqual(result.items.map(x=>x.category),['five_pack','five_pack']);
  assert.equal(lines[1].category,'weekly');
});
it('a verified item from all products counts but ordinary items never count',()=>{
  const {read,rule,lines}=fixture();
  rule.variants[1].weekly=false;
  lines.forEach(l=>l.category='all');
  const result=read();
  assert.equal(result.kind,'ready');
  assert.equal(result.eligibleQuantity,4);
  assert.deepEqual(result.items.map(x=>x.category),['five_pack','all']);
});
it('a mixed cart remains on hold even if five eligible packs were already present',()=>{
  const {read,lines}=fixture();
  lines[0].quantity=5;
  assert.deepEqual(read(),{kind:'weekly-review',eligibleQuantity:5});
});
it('a fresh eligibility check catches a changed offer or stock after a previous approval',()=>{
  const {read,rule,lines}=fixture();
  lines.pop();lines[0].quantity=5;
  assert.equal(read().kind,'ready');
  rule.variants[0].available=4;
  assert.deepEqual(read(),{kind:'hold'});
  rule.variants[0].available=5;rule.revision='r2';
  assert.deepEqual(read(),{kind:'hold'});
});

type Fixture=ReturnType<typeof fixture>;
const cases:Record<string,(x:Fixture)=>void>={
  'claimed membership only':x=>{x.rule.variants[0].fivePack=false;},
  'overlapping promotion':x=>{x.rule.variants[1].fivePack=true;},
  'stale weekly classification':x=>{x.rule.variants[1].weekly=false;},
  'product mismatch':x=>{x.rule.variants[0].productId='7';},
  'missing variant':x=>{x.rule.variants.pop();},
  'duplicate record':x=>{x.rule.variants.push(x.rule.variants[0]);},
  'duplicate cart row':x=>{x.lines.push(x.lines[0]);},
  'price mismatch':x=>{x.lines[0].price=1;},
  'unrepresentable price':x=>{x.rule.variants[0].priceMinor=10050;x.lines[0].price=100.50;},
  'missing approval':x=>{x.rule.verified=false;},
  'unknown compatibility':x=>{x.rule.compatible=false;},
  'unknown item approval':x=>{x.rule.variants[1].verified=false;},
  'invalid quantity':x=>{x.lines[0].quantity=0;},
  'unsafe line sum':x=>{x.lines[0].quantity=x.rule.variants[0].available=Number.MAX_SAFE_INTEGER;},
  'incomplete scan':x=>{x.rule.complete=false;},
  'wrong discount':x=>{x.rule.id='different';},
  'changed minimum':x=>{x.rule.minimum=4;},
  'changed percent':x=>{x.rule.percent=15;},
  'different currency':x=>{x.rule.currency='USD';},
};
for (const [label,change] of Object.entries(cases)) it('holds '+label,()=>{
  const x=fixture();change(x);assert.deepEqual(x.read(),{kind:'hold'});
});
it('rejects future, expired and absent proof without a regular-price fallback',()=>{
  const {lines,read}=fixture();
  for (const now of [9,20,Number.NaN]) assert.deepEqual(read(now),{kind:'hold'});
  assert.deepEqual(prepareFivePackPricing(lines,null,expected,10),{kind:'hold'});
});
