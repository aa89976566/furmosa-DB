// Synthetic server fixtures shared by the welcome and benefits contract tests.
import assert from 'node:assert/strict';
import {simulateBindings} from './binding-ledger.mjs';
import {simulateEnrollment} from './enrollment.mjs';
import {prepareWelcomeReview} from './welcome-review.mjs';

export const base={shop:'demo-shop',member:'private-member',subject:'private-line',generation:'1',customer:'123'};
export function row(origin='line',status='paid',cancelled=false) {
  const scope={shop:base.shop,origin,store:origin==='partner'?'store-A':null,
    orderId:'921',hqId:'mirror-'+origin,version:'v1'};
  const order={...scope,id:'921',snapshotId:'921',member:base.member,attributionVerified:true,
    deleted:false,archived:false,placedAt:4,cancelled};
  const evidence={...scope,sourceVerified:true,current:true,member:base.member,
    customer:base.customer,updatedAt:new Date(7).toISOString()};
  const events=[];
  const id='receipt-'+origin;
  const receipt={hqId:scope.hqId,orderId:'921',currency:'TWD',settled:true};
  if(!['pending','voided'].includes(status))
    events.push({...receipt,id,kind:'capture',parent:null,amountMinor:status==='partially_paid'?1000:24000});
  if(status.includes('refunded'))
    events.push({...receipt,id:'refund-'+origin,kind:'refund',parent:id,amountMinor:status==='refunded'?24000:1500});
  const statement={...scope,currency:'TWD',goodsMinor:24000,shippingMinor:0,shippingDiscountMinor:0,
    discountMinor:0,totalMinor:24000,complete:true,verified:true,status,events};
  const snapshot={schemaVersion:1,order:{id:'921',updated_at:evidence.updatedAt,
    created_at:new Date(4).toISOString(),cancelled_at:cancelled?new Date(5).toISOString():null,
    currency:'TWD',financial_status:status,subtotal_price:'240',total_discounts:'0',total_price:'240',
    total_shipping_price_set:{shop_money:{amount:'0',currency_code:'TWD'}}}};
  return {order,evidence,statement,snapshot};
}

export function fixture(rows=[]) {
  const ledger=simulateBindings(base.shop,[base],{shop:base.shop,complete:true,rows:[]});
  const session={...base,provider:'official',channel:'line',route:'member',session:'private-session',
    reference:'return-here',verified:true,issuedAt:1,expiresAt:60};
  const enrollment=simulateEnrollment(base.shop,ledger);
  const result=enrollment.advance(enrollment.begin(session),{session:session.session,subject:base.subject,
    now:5,lookup:{...base,kind:'mapped',complete:true,linkedSubject:base.subject,epoch:ledger.epoch},line:{...session}});
  assert.equal(result.kind,'return');
  const product={active:true,discountClass:'PRODUCT',
    combinesWith:{orderDiscounts:false,productDiscounts:true,shippingDiscounts:true}};
  const facts={shop:base.shop,member:base.member,customer:base.customer,revision:'promo-1',
    historyRevision:'order-1',verified:true,expiresAt:40,code:'FMMEMBER90',oncePerCustomer:true,
    inSegment:true,redemptions:0,coverage:{shopify:true,line:true,hq:true,partner:true,guests:true},
    offers:{welcome:{...product,combinesWith:{orderDiscounts:false,productDiscounts:false,shippingDiscounts:false}},
      five:structuredClone(product),christmas:structuredClone(product),shipping:{...product,discountClass:'SHIPPING'},
      weekly:{...product,active:false}}};
  const x={rows,session,ledger,time:10,facts,orders:'order-1',promo:'promo-1',payments:'payment-1',
    reads:0,during:()=>{},duringOrder:()=>{}};
  const source={ledger,now:()=>x.time,current:()=>x.session,intent:{...session},result,
    revision:()=>x.orders,settlementRevision:()=>x.payments,
    async read(){
      x.duringOrder();
      return {shop:base.shop,member:base.member,complete:true,errorFree:true,rows,
        revision:'order-1',settlementRevision:'payment-1'};
    },
    offerRevision:()=>x.promo,
    async readOffer(owner){
      assert.deepEqual(owner,{shop:base.shop,member:base.member,customer:base.customer});
      x.reads++; x.during(); return x.facts;
    }};
  x.source=source;
  x.prepare=()=>prepareWelcomeReview(source);
  x.show=async()=> (await x.prepare())();
  return x;
}
