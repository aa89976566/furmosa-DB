// Offline only. All arguments are synthetic server records, never request fields.
// One trusted shop and one LINE provider. No writes or order details returned.
const key = v => typeof v === 'string' && v.length > 0 && v.trim() === v;
const decimal = v => typeof v === 'string' && /^[1-9][0-9]{0,19}$/.test(v);

export function reviewOwner({session, bindings, order, evidence}) {
  if (!session || session.verified !== true ||
      ![session.member,session.subject,session.generation,session.shop].every(key) ||
      !Array.isArray(bindings) || !order || order.shop !== session.shop ||
      !decimal(order.id) || order.snapshotId !== order.id) return 'deny';
  if (!bindings.every(b => b && ['active','revoked'].includes(b.status) &&
      key(b.member) && key(b.shop) && key(b.subject) && decimal(b.customer) &&
      key(b.generation))) return 'deny';
  const live = bindings.filter(b=>b.status==='active' && b.shop===session.shop);
  const owners = live.filter(b=>b.subject===session.subject);
  if (owners.length!==1) return 'deny';
  const b=owners[0];
  if (b.member!==session.member || b.generation!==session.generation ||
      live.some(other=>other!==b && (other.member===b.member || other.customer===b.customer))) return 'deny';
  if (order.member!=null && order.member!==b.member) return 'deny';
  if (!evidence || evidence.sourceVerified!==true || evidence.current!==true ||
      evidence.shop!==order.shop || evidence.orderId!==order.id) return 'deny';
  if (evidence.customer===null) return 'guest-review';
  if (!decimal(evidence.customer) || evidence.customer!==b.customer) return 'deny';
  // A candidate match still requires a separate, verified attribution decision.
  return order.member===b.member && order.attributionVerified===true ? 'visible' : 'candidate-only';
}
