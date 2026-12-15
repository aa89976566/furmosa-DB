import assert from 'node:assert/strict';
import {it} from 'node:test';
import {recheckFivePackStage, type FivePackStage} from '../weekly-five-pack-stage-gate';

const expected={id:'mock-rule',revision:'r1'};
function snapshot(stage:FivePackStage='add',available=8) {
  return {
    stage,
    lines:[{productId:'5',variantId:'51',category:'five_pack',quantity:5,price:100}],
    rule:{...expected,currency:'TWD',verified:true,complete:true,compatible:true,
      minimum:5,percent:10,startsAt:10,endsAt:20,
      variants:[{productId:'5',variantId:'51',priceMinor:10000,available,
        verified:true,fivePack:true,weekly:false}]},
    expected,
    now:10,
  };
}

it('loads a fresh trusted snapshot for add, quantity, checkout and HQ order stages',async()=>{
  const stages:FivePackStage[]=['add','quantity','checkout','order'];
  const loaded:FivePackStage[]=[];
  for (const stage of stages) {
    const result=await recheckFivePackStage(stage,async(received)=>{
      loaded.push(received);
      return snapshot(received);
    },(items)=>items.length);
    assert.deepEqual(result,{kind:'ready',eligibleQuantity:5,quote:1});
  }
  assert.deepEqual(loaded,stages);
});

it('does not reuse an earlier ready result after stock changes before checkout',async()=>{
  let available=8;
  let calculations=0;
  const load=async(stage:FivePackStage)=>snapshot(stage,available);
  const calculate=()=>{calculations++;return {discount:50};};

  assert.equal((await recheckFivePackStage('add',load,calculate)).kind,'ready');
  available=4;
  assert.deepEqual(await recheckFivePackStage('checkout',load,calculate),{kind:'hold'});
  assert.equal(calculations,1);
});

it('holds when a loader returns a snapshot captured for another stage',async()=>{
  let calculations=0;
  const result=await recheckFivePackStage('checkout',async()=>snapshot('add'),()=>{
    calculations++;
    return 'forbidden';
  });

  assert.deepEqual(result,{kind:'hold'});
  assert.equal(calculations,0);
});

it('holds without pricing when the trusted loader fails or returns no snapshot',async()=>{
  let calculations=0;
  const calculate=()=>{calculations++;return 'forbidden';};
  const failed=await recheckFivePackStage('order',async()=>{throw new Error('unavailable');},calculate);
  const missing=await recheckFivePackStage('order',async()=>null,calculate);

  assert.deepEqual(failed,{kind:'hold'});
  assert.deepEqual(missing,{kind:'hold'});
  assert.equal(calculations,0);
});

it('rejects an unknown stage before reading or pricing',async()=>{
  let loads=0,calculations=0;
  const result=await recheckFivePackStage('payment' as FivePackStage,async()=>{
    loads++;
    return snapshot();
  },()=>{calculations++;return 'forbidden';});

  assert.deepEqual(result,{kind:'hold'});
  assert.equal(loads,0);
  assert.equal(calculations,0);
});
