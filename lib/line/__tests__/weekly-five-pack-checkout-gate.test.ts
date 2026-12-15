import {it} from 'node:test';
import assert from 'node:assert/strict';
import {runFivePackCheckoutGate} from '../weekly-five-pack-checkout-gate';

const expected={id:'mock-rule',revision:'r1'};
function fixture() {
  const lines=[{productId:'5',variantId:'51',category:'five_pack',quantity:5,price:100}];
  const rule={...expected,currency:'TWD',verified:true,complete:true,compatible:true,
    minimum:5,percent:10,startsAt:10,endsAt:20,
    variants:[{productId:'5',variantId:'51',priceMinor:10000,available:8,
      verified:true,fivePack:true,weekly:false}]};
  return {lines,rule};
}

it('runs the legacy calculator only with freshly verified immutable pricing lines',()=>{
  const {lines,rule}=fixture();
  let calls=0;
  const result=runFivePackCheckoutGate(lines,rule,expected,10,(items)=>{
    calls++;
    assert.equal(Object.isFrozen(items),true);
    assert.equal(Object.isFrozen(items[0]),true);
    assert.deepEqual(items,[{productId:'5',variantId:'51',quantity:5,price:100,category:'five_pack'}]);
    return {discount:50};
  });
  assert.equal(calls,1);
  assert.deepEqual(result,{kind:'ready',eligibleQuantity:5,quote:{discount:50}});
  assert.equal(lines[0].category,'five_pack');
});

it('never calls the legacy calculator when a weekly-only item needs its own engine',()=>{
  const {lines,rule}=fixture();
  lines[0].category='weekly';
  Object.assign(rule.variants[0],{fivePack:false,weekly:true});
  let calls=0;
  const result=runFivePackCheckoutGate(lines,rule,expected,10,()=>{calls++;return 'forbidden';});
  assert.equal(calls,0);
  assert.deepEqual(result,{kind:'weekly-review',eligibleQuantity:0});
  assert.equal('quote' in result,false);
});

it('never calls the legacy calculator when proof is stale or stock is insufficient',()=>{
  const {lines,rule}=fixture();
  rule.variants[0].available=4;
  let calls=0;
  const result=runFivePackCheckoutGate(lines,rule,expected,10,()=>{calls++;return 'forbidden';});
  assert.equal(calls,0);
  assert.deepEqual(result,{kind:'hold'});
  assert.equal('quote' in result,false);
});

