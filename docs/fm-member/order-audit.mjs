// Private dry run only. One trusted shop, no exports of source rows or identifiers.
// The caller must attest that all requested pages were read without field errors.
const id = value => typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value);
export function auditOrders(shop, orders, batch) {
  if(typeof shop!=='string'||!shop||shop.trim()!==shop||!Array.isArray(orders)) throw Error('scope');
  const out={total:orders.length,invalid:0,duplicate:0,unverified:0,notFound:0,
    conflict:0,unknown:0,noCustomer:0,withCustomer:0,distinctCustomers:0};
  const counts=new Map(), byOrder=new Map(), customers=new Set();
  for(const row of orders) if(row?.shop===shop && id(row.id))
    counts.set(row.id,(counts.get(row.id)??0)+1);
  const trusted=batch?.shop===shop && batch.complete===true && batch.current===true &&
    batch.errorFree===true && Array.isArray(batch.rows) && batch.rows.every(row=>
      row?.shop===shop && id(row.orderId) && counts.has(row.orderId));
  if(trusted) for(const row of batch.rows){
    const group=byOrder.get(row.orderId)??new Set();
    group.add(row.customer===null || id(row.customer) ? row.customer : undefined);
    byOrder.set(row.orderId,group);
  }
  for(const row of orders){
    if(row?.shop!==shop||!id(row.id)||row.id!==row.snapshotId){out.invalid++;continue}
    if(counts.get(row.id)!==1){out.duplicate++;continue}
    if(!trusted){out.unverified++;continue}
    const group=byOrder.get(row.id);
    if(!group){out.notFound++;continue}
    if(group.size!==1){out.conflict++;continue}
    const [customer]=group;
    if(customer===undefined) out.unknown++;
    else if(customer===null) out.noCustomer++;
    else {out.withCustomer++;customers.add(customer)}
  }
  out.distinctCustomers=customers.size;
  return out;
}
