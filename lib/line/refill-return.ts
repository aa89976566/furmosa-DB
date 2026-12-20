// The first LINE redirect carries the app query inside liff.state. The SDK
// can move it to the top level during init. Never follow a URL from state.
const base = '/liff/refill';
export const missingRefillPath = base + '?returnType=back';

export function refillReturn(params: URLSearchParams) {
  const states = params.getAll('liff.state');
  let state = states[0] ?? '';
  let invalid = states.length > 1;
  // Some clients encode the whole state twice. Don't reinterpret an escaped
  // delimiter inside an already parsed field as a second query parameter.
  if (!/[?=&]/.test(state) && /%3[fFdD]/.test(state)) {
    try { state = decodeURIComponent(state); } catch { invalid = true; }
  }
  state = state.split('#', 1)[0];
  const nested = new URLSearchParams(state.slice(state.indexOf('?') + 1));
  const directIds = params.getAll('orderId');
  const nestedIds = nested.getAll('orderId');
  const rawId = directIds[0] ?? nestedIds[0];
  const conflict = invalid || directIds.length > 1 || nestedIds.length > 1 ||
    (directIds.length === 1 && nestedIds.length === 1 && directIds[0] !== nestedIds[0]);
  const orderId = !conflict && rawId && /^[a-zA-Z0-9_-]{1,128}$/.test(rawId) ? rawId : null;
  const returning = conflict || rawId !== undefined ||
    ['paid', 'returnType'].some(k => params.has(k) || nested.has(k));
  const view = params.get('view') ?? nested.get('view');
  const result = (params.get('returnType') ?? nested.get('returnType')) === 'result';
  const paid = params.get('paid') === '1' || nested.get('paid') === '1';
  const suffix = result ? '&returnType=result' : paid ? '&paid=1' : '';
  const path = orderId ? base + '?orderId=' + orderId + suffix : returning ? missingRefillPath : null;
  const next = params.get('next') ?? nested.get('next');
  return { orderId, path, view, next };
}

// When two stages name different orders, no order is safe to open. Drop
// authentication parameters and never use a browser value to infer payment.
export function reconcileRefillPath(serverPath: string, browserParams: URLSearchParams) {
  const next = refillReturn(browserParams);
  if (!next.path) {
    if (serverPath === base && next.view === 'profile') {
      const tab = next.next === 'enter_code' || next.next === 'savings' ? '&next=' + next.next : '';
      return base + '?view=profile' + tab;
    }
    return serverPath;
  }
  const previous = refillReturn(new URLSearchParams(serverPath.split('?')[1]));
  if (!previous.path) return next.path;
  if (!previous.orderId || previous.orderId !== next.orderId) return missingRefillPath;
  return previous.path;
}
