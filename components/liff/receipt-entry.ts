// Browser module emitted only for the isolated Preview. The module script
// and React import the same URL, so the browser runs it once per document.
import liff from '@line/liff/core';
import GetIDToken from '@line/liff/get-id-token';
import IsLoggedIn from '@line/liff/is-logged-in';
import Login from '@line/liff/login';
import Logout from '@line/liff/logout';
import { prepareReceipt } from '../../lib/line/receipt-launch';

// Only the read-only entry uses the pluggable SDK. Install the same login
// and reconnect capabilities before init, without unrelated UI integrations.
liff.use(new IsLoggedIn());
liff.use(new GetIDToken());
liff.use(new Login());
liff.use(new Logout());

let pending = prepareReceipt(liff);

export function takeReceiptLaunch() {
  const launch = pending;
  pending = null;
  return launch;
}
