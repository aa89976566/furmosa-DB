// Browser module emitted only for the isolated Preview. The module script
// and React import the same URL, so the browser runs it once per document.
import liff from '@line/liff';
import { prepareReceipt } from '../../lib/line/receipt-launch';

let pending = prepareReceipt(liff);

export function takeReceiptLaunch() {
  const launch = pending;
  pending = null;
  return launch;
}
