// Browser module emitted only for the isolated Preview. The module script
// and React import the same URL, so the browser runs it once per document.
import liff from './read-sdk';
import { prepareReceipt, primaryReceiptTarget } from '../../lib/line/receipt-launch';

let pending = prepareReceipt(liff);

// On a normal primary redirect LINE navigates away while init is pending.
// If the SDK instead finishes in place, continue from the canonical route
// only after init, never from an arbitrary state URL or login parameters.
const firstPage = pending?.primary && document.querySelector<HTMLScriptElement>('script[data-refill-primary]');
if (pending?.primary && firstPage) {
  const { path, ready } = pending;
  void ready.then(() => {
    const target = primaryReceiptTarget(path, new URL(window.location.href).searchParams, firstPage.dataset.refillPrimary);
    window.location.replace(target);
  }).catch(() => {
    const status = document.querySelector<HTMLElement>('main [role="status"]');
    const retry = document.querySelector<HTMLAnchorElement>('main a');
    if (status) status.textContent = '暫時無法連接 LINE，請重新開啟原單。';
    if (retry) retry.style.animation = 'none';
  });
}

export function takeReceiptLaunch() {
  const launch = pending;
  pending = null;
  return launch;
}
