// Private display adapter only. Pass the server's weeklyPublicFeed JSON and
// current public Shopify rows. Never include approvals, pricing rules or costs.
// A matching revision detects stale data. It does not authorize a discount.
const fields = (x, list) => x && typeof x === 'object' && !Array.isArray(x) &&
  Object.keys(x).length === list.split(' ').length && list.split(' ').every(k => Object.hasOwn(x,k));
const id = x => typeof x === 'string' && /^[1-9]\d{0,19}$/.test(x);
const price = x => Number.isSafeInteger(x) && x > 0;
const money = x => 'NT$' + Math.floor(x/100) + (x%100 ? '.' + String(x%100).padStart(2,'0') : '');

function photo(value) {
  if (typeof value !== 'string') return false;
  try {
    const u = new URL(value);
    return u.href === value && !u.username && !u.password && !u.hash &&
      (!u.search || /^\?v=\d+$/.test(u.search)) &&
      /\.(webp|jpe?g|png|avif)$/i.test(u.pathname) &&
      ((u.origin === 'https://cdn.shopify.com' && u.pathname.startsWith('/s/files/')) ||
       (u.origin === 'https://furmosa.com' && u.pathname.startsWith('/cdn/shop/')));
  } catch { return false; }
}

export async function storefrontCards(feed, catalog, now) {
  if (!fields(feed,'currency endsAt products revision startsAt version') ||
      feed.version !== 2 || feed.currency !== 'TWD' || !Array.isArray(catalog) ||
      !Number.isSafeInteger(now) || !Number.isSafeInteger(feed.startsAt) ||
      !Number.isSafeInteger(feed.endsAt) || feed.endsAt-feed.startsAt !== 604800000 ||
      new Date(feed.startsAt).getUTCDay() !== 1 || feed.startsAt%86400000 !== 3600000 ||
      now < feed.startsAt || now >= feed.endsAt || typeof feed.revision !== 'string' ||
      !/^[a-f0-9]{64}$/.test(feed.revision) || !Array.isArray(feed.products) ||
      !feed.products.length || feed.products.length > 4) return [];
  const cards = [], picks = [], products = new Set(), variants = new Set();
  for (const p of feed.products) {
    if (!fields(p,'imageUrl priceMinor productId saleMinor title variantId variantTitle') ||
        !id(p.productId) || !id(p.variantId) || products.has(p.productId) || variants.has(p.variantId) ||
        typeof p.title !== 'string' || !p.title.trim() || typeof p.variantTitle !== 'string' ||
        !photo(p.imageUrl) || !price(p.priceMinor) || !price(p.saleMinor) || p.saleMinor >= p.priceMinor) return [];
    const matches = catalog.filter(x => x?.variantId === p.variantId);
    const row = matches[0];
    if (matches.length !== 1 || row.productId !== p.productId || row.available !== true ||
        row.currency !== 'TWD' || row.priceMinor !== p.priceMinor || row.title !== p.title ||
        row.variantTitle !== p.variantTitle || row.imageUrl !== p.imageUrl ||
        typeof row.handle !== 'string' || !/^[\p{L}\p{N}_-]+$/u.test(row.handle)) return [];
    products.add(p.productId);
    variants.add(p.variantId);
    picks.push({productId:p.productId,variantId:p.variantId,price:p.priceMinor,sale:p.saleMinor});
    cards.push({
      productId:p.productId, variantId:p.variantId, title:p.title, variantTitle:p.variantTitle,
      imageUrl:p.imageUrl, href:'/products/'+encodeURIComponent(row.handle)+'?variant='+p.variantId,
      regular:'原價 '+money(p.priceMinor), sale:'優惠價 '+money(p.saleMinor),
      deadline:'台灣時間 '+new Date(feed.endsAt+28800000).toISOString().slice(0,16).replace('T',' ')+' 前有效',
    });
  }
  const bytes = new TextEncoder().encode(JSON.stringify(['weekly-v1',feed.startsAt,feed.endsAt,picks]));
  const hash = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256',bytes));
  return Array.from(hash,x=>x.toString(16).padStart(2,'0')).join('') === feed.revision ? cards : [];
}

// Mount on the contents of the home grid, mobile rail and weekly page only.
// Existing five-pack, cart, account and other sections are never targeted.
export function weeklyStorefront(roots, readPublicSnapshot, clock=Date.now) {
  let version=0, timer, stopped=false;
  function show(cards) {
    for (const root of roots) {
      const node = (tag,text) => {
        const el=root.ownerDocument.createElement(tag);
        if (text) el.textContent=text;
        return el;
      };
      if (!cards.length) {
        const browse=node('a','繼續逛街');
        browse.href='/collections/all';
        root.replaceChildren(node('p','目前沒有可用的本週優惠。'),browse);
        continue;
      }
      root.replaceChildren(...cards.map(c=>{
        const item=node('article');
        if (root.dataset.weekly==='page') item.id='deal-'+c.productId;
        if (root.dataset.weekly==='rail') item.className='fm-browse-menu-card';
        const link=node('a'), image=node('img'), prices=node('div');
        link.href=c.href;
        image.src=c.imageUrl;
        image.loading='lazy';
        image.alt='';
        link.append(image,node('span',c.title));
        if (c.variantTitle) link.append(node('small','規格 '+c.variantTitle));
        prices.className='fmw-prices';
        prices.append(node('s',c.regular),node('strong',c.sale));
        link.append(prices,node('small',c.deadline));
        item.append(link);
        return root.dataset.weekly==='home' ? link : item;
      }));
    }
  }
  async function refresh() {
    if (stopped) return;
    const run=++version;
    clearTimeout(timer);
    show([]);
    try {
      const {feed,catalog}=await readPublicSnapshot();
      const cards=await storefrontCards(feed,catalog,clock());
      if (run!==version || !cards.length) return;
      const left=feed.endsAt-clock();
      if (left<=0) return;
      show(cards);
      timer=setTimeout(()=>{if(run===version) show([])},left);
    } catch { if (run===version) show([]); }
  }
  function stop() {
    stopped=true;
    version++;
    clearTimeout(timer);
    show([]);
    window.removeEventListener('pageshow',refresh);
    document.removeEventListener('visibilitychange',refresh);
  }
  window.addEventListener('pageshow',refresh);
  document.addEventListener('visibilitychange',refresh);
  return {refresh,stop};
}
