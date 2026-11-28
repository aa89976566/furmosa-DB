export const purchaseSourceLinkLine = /^[ \t]*(?:蝦皮採購|採購連結|貨源連結|貨源)[：:]\s*(https?:\/\/[^\s｜|<>"']+)/im;
const lineChannel = /^[ \t]*貨源[：:][ \t]*LINE\b/im;

export function purchaseSource(notes?: string | null) {
  const raw = notes?.match(purchaseSourceLinkLine)?.[1];
  try {
    const url = raw ? new URL(raw) : null;
    if (url && !url.username && !url.password && ['https:', 'http:'].includes(url.protocol)) {
      return { url: url.href, isLine: ['line.me', 'lin.ee'].some(host => url.hostname === host || url.hostname.endsWith('.' + host)) };
    }
  } catch {
    // Ignore malformed legacy links.
  }
  return { url: null, isLine: lineChannel.test(notes ?? '') };
}

export function resolvePurchaseSource(productNotes?: string | null, vendorNotes?: string | null) {
  const product = purchaseSource(productNotes);
  const vendor = purchaseSource(vendorNotes);
  if (product.url || (product.isLine && !vendor.isLine)) return product;
  return vendor;
}
