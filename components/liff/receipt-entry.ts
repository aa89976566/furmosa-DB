// Browser module emitted only for the isolated Preview. The module script
// and React import the same URL, so the browser runs it once per document.
import liff from '@line/liff/core';
import GetIDToken from '@line/liff/get-id-token';
import IsLoggedIn from '@line/liff/is-logged-in';
import Login from '@line/liff/login';
import Logout from '@line/liff/logout';
import { prepareReceipt } from '../../lib/line/receipt-launch';
import { reconcileRefillPath } from '../../lib/line/refill-return';

// Only the read-only entry uses the pluggable SDK. Install the same login
// and reconnect capabilities before init, without unrelated UI integrations.
liff.use(new IsLoggedIn());
liff.use(new GetIDToken());
liff.use(new Login());
liff.use(new Logout());

let pending = prepareReceipt(liff);

// On a normal primary redirect LINE navigates away while init is pending.
// If the SDK instead finishes in place, continue from the canonical route
// only after init, never from an arbitrary state URL or login parameters.
if (pending?.primary && document.querySelector('script[data-refill-primary]')) {
  const { path, ready } = pending;
  void ready.then(() => {
    const target = reconcileRefillPath(path, new URL(window.location.href).searchParams);
    window.location.replace(target);
  }).catch(() => { /* Keep the original, read-only retry link available. */ });
}

export function takeReceiptLaunch() {
  const launch = pending;
  pending = null;
  return launch;
}
