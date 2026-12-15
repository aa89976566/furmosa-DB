// Offline member-centre projection. Every adapter is a trusted-server stub;
// browser flags, contact fields and historical prices never authorize access.
const text = value => typeof value === 'string' && value.length > 0 && value.trim() === value;
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const natural = value => Number.isSafeInteger(value) && value >= 0;
const positive = value => Number.isSafeInteger(value) && value > 0;
const channels = new Set(['shopify', 'line', 'hq', 'partner']);
const orderStates = new Set(['open', 'cancelled']);
const paymentStates = new Set([
  'pending', 'voided', 'paid', 'partially_paid', 'partially_refunded', 'refunded',
]);
const petSpecies = new Set(['dog', 'cat', 'other']);
const activityStates = new Set(['registered', 'attended', 'cancelled']);
const identityKeys = ['shop', 'member', 'subject', 'generation', 'session'];

function identity(value, now) {
  return value?.verified === true && value.channel === 'line' && value.route === 'member' &&
    identityKeys.every(key => text(value[key])) && natural(value.issuedAt) &&
    natural(value.expiresAt) && value.issuedAt <= now && now < value.expiresAt;
}

function sameIdentity(intent, current, now) {
  return identity(intent, now) && identity(current, now) &&
    intent.issuedAt === current.issuedAt && intent.expiresAt === current.expiresAt &&
    identityKeys.every(key => intent[key] === current[key]);
}

function validImage(value) {
  if (value === null) return true;
  if (!text(value)) return false;
  try { return new URL(value).protocol === 'https:'; } catch { return false; }
}

function validItem(item) {
  return item && digest(item.lineKey) && text(item.title) &&
    (item.variant === null || text(item.variant)) && positive(item.quantity) &&
    validImage(item.imageUrl) && natural(item.historicalUnitMinor) &&
    (item.offerKey === null || digest(item.offerKey));
}

function validAmounts(order) {
  const amounts = ['goodsMinor', 'shippingMinor', 'discountMinor', 'totalMinor',
    'capturedMinor', 'refundedMinor', 'paidMinor'];
  if (!amounts.every(name => natural(order[name]))) return false;
  return order.goodsMinor + order.shippingMinor >= order.discountMinor &&
    order.goodsMinor + order.shippingMinor - order.discountMinor === order.totalMinor &&
    order.refundedMinor <= order.capturedMinor && order.capturedMinor <= order.totalMinor &&
    order.capturedMinor - order.refundedMinor === order.paidMinor;
}

function projectBatch(batch, owner, revision, now) {
  if (!batch || batch.complete !== true || batch.errorFree !== true ||
      batch.shop !== owner.shop || batch.member !== owner.member || batch.revision !== revision ||
      !Array.isArray(batch.rows)) return null;
  const orders = new Set(), lines = new Set(), output = [];
  for (const order of batch.rows) {
    if (!order || !digest(order.orderKey) || orders.has(order.orderKey) ||
        !channels.has(order.channel) || !natural(order.placedAt) || order.placedAt > now ||
        !orderStates.has(order.orderState) || !paymentStates.has(order.paymentState) ||
        order.currency !== 'TWD' || !validAmounts(order) || !Array.isArray(order.items) ||
        order.items.length === 0) return null;
    orders.add(order.orderKey);
    const items = [];
    for (const item of order.items) {
      if (!validItem(item) || lines.has(item.lineKey)) return null;
      lines.add(item.lineKey);
      items.push({
        title: item.title,
        variant: item.variant,
        quantity: item.quantity,
        imageUrl: item.imageUrl,
        historicalUnitMinor: item.historicalUnitMinor,
        offerKey: item.offerKey,
      });
    }
    output.push({
      placedAt: order.placedAt,
      channel: order.channel,
      orderState: order.orderState,
      paymentState: order.paymentState,
      currency: 'TWD',
      goodsMinor: order.goodsMinor,
      shippingMinor: order.shippingMinor,
      discountMinor: order.discountMinor,
      totalMinor: order.totalMinor,
      capturedMinor: order.capturedMinor,
      refundedMinor: order.refundedMinor,
      paidMinor: order.paidMinor,
      items,
    });
  }
  return output.sort((a, b) => b.placedAt - a.placedAt);
}

function quoteShape(value) {
  return value && value.verified === true && value.currency === 'TWD' &&
    natural(value.currentPriceMinor) && natural(value.stock) &&
    typeof value.sellable === 'boolean' && text(value.revision) &&
    ((value.sellable && value.stock > 0 && digest(value.token)) || value.token === null);
}

function publicOrder(order) {
  return {
    placedAt: order.placedAt,
    channel: order.channel,
    orderState: order.orderState,
    paymentState: order.paymentState,
    currency: order.currency,
    goodsMinor: order.goodsMinor,
    shippingMinor: order.shippingMinor,
    discountMinor: order.discountMinor,
    totalMinor: order.totalMinor,
    capturedMinor: order.capturedMinor,
    refundedMinor: order.refundedMinor,
    paidMinor: order.paidMinor,
    items: order.items.map(item => ({
      title: item.title, variant: item.variant, quantity: item.quantity, imageUrl: item.imageUrl,
    })),
  };
}

function projectProfileBatch(batch, owner, revision, type) {
  if (!batch || batch.complete !== true || batch.errorFree !== true || batch.verified !== true ||
      batch.shop !== owner.shop || batch.member !== owner.member || batch.revision !== revision ||
      !Array.isArray(batch.rows)) return null;
  const keys = new Set(), output = [];
  for (const row of batch.rows) {
    const key = type === 'pet' ? row?.petKey : row?.activityKey;
    if (!digest(key) || keys.has(key)) return null;
    keys.add(key);
    if (type === 'pet') {
      if (!text(row.name) || !petSpecies.has(row.species) || !validImage(row.imageUrl)) return null;
      output.push({ name: row.name, species: row.species, imageUrl: row.imageUrl });
    } else {
      if (!text(row.title) || !natural(row.startsAt) || !activityStates.has(row.status)) return null;
      output.push({ title: row.title, startsAt: row.startsAt, status: row.status });
    }
  }
  return output;
}

export async function prepareMemberProfile(source) {
  const hidden = () => null;
  try {
    if (!source || typeof source.now !== 'function' || typeof source.current !== 'function' ||
        typeof source.petRevision !== 'function' || typeof source.activityRevision !== 'function' ||
        typeof source.readPets !== 'function' || typeof source.readActivities !== 'function')
      return hidden;
    const start = source.now(), intent = Object.freeze({ ...source.intent });
    if (!sameIdentity(intent, source.current(), start)) return hidden;
    const owner = Object.freeze({ shop: intent.shop, member: intent.member });
    const petRevision = source.petRevision(owner);
    const activityRevision = source.activityRevision(owner);
    if (!text(petRevision) || !text(activityRevision)) return hidden;

    const petBatch = await source.readPets(owner);
    const afterPets = source.now();
    if (!sameIdentity(intent, source.current(), afterPets) || afterPets < start ||
        source.petRevision(owner) !== petRevision ||
        source.activityRevision(owner) !== activityRevision) return hidden;
    const pets = projectProfileBatch(petBatch, owner, petRevision, 'pet');
    if (!pets) return hidden;

    const activityBatch = await source.readActivities(owner);
    const afterActivities = source.now();
    if (!sameIdentity(intent, source.current(), afterActivities) || afterActivities < afterPets ||
        source.petRevision(owner) !== petRevision ||
        source.activityRevision(owner) !== activityRevision) return hidden;
    const activities = projectProfileBatch(activityBatch, owner, activityRevision, 'activity');
    if (!activities) return hidden;

    let profile = { pets, activities };
    return () => {
      try {
        const now = source.now();
        if (!profile || !sameIdentity(intent, source.current(), now) || now < afterActivities ||
            source.petRevision(owner) !== petRevision ||
            source.activityRevision(owner) !== activityRevision)
          throw Error('stale member profile');
        return structuredClone(profile);
      } catch {
        profile = null;
        return null;
      }
    };
  } catch { return hidden; }
}

export async function prepareMemberPurchases(source) {
  const hidden = () => null;
  try {
    if (!source || typeof source.now !== 'function' || typeof source.current !== 'function' ||
        typeof source.orderRevision !== 'function' || typeof source.readOrders !== 'function' ||
        typeof source.quote !== 'function' || typeof source.quoteRevision !== 'function') return hidden;
    const start = source.now(), intent = Object.freeze({ ...source.intent });
    if (!sameIdentity(intent, source.current(), start)) return hidden;
    const owner = Object.freeze({ shop: intent.shop, member: intent.member });
    const revision = source.orderRevision(owner);
    if (!text(revision)) return hidden;
    const batch = await source.readOrders(owner);
    const afterRead = source.now();
    if (!sameIdentity(intent, source.current(), afterRead) || afterRead < start ||
        source.orderRevision(owner) !== revision) return hidden;
    let orders = projectBatch(batch, owner, revision, afterRead);
    if (!orders) return hidden;

    // Only the five latest net-paid lines receive a live reorder quote. History
    // remains readable if one quote service fails, but that button is withheld.
    const recent = [];
    for (const order of orders) {
      if (order.paidMinor <= 0) continue;
      for (const item of order.items) {
        if (recent.length === 5) break;
        recent.push({ order, item });
      }
      if (recent.length === 5) break;
    }
    const quotes = new Map();
    for (const { item } of recent) {
      if (item.offerKey === null || quotes.has(item.offerKey)) continue;
      try {
        const quote = await source.quote(owner, item.offerKey);
        quotes.set(item.offerKey, quoteShape(quote) ? { ...quote } : null);
      } catch { quotes.set(item.offerKey, null); }
    }
    const afterQuotes = source.now();
    if (!sameIdentity(intent, source.current(), afterQuotes) || afterQuotes < afterRead ||
        source.orderRevision(owner) !== revision) return hidden;
    for (const [offer, quote] of quotes) if (quote && source.quoteRevision(offer) !== quote.revision)
      return hidden;

    const result = {
      recentPurchases: recent.map(({ order, item }) => {
        const quote = item.offerKey === null ? null : quotes.get(item.offerKey);
        const reorder = quote?.sellable === true && quote.stock > 0 ? {
          token: quote.token,
          currentPriceMinor: quote.currentPriceMinor,
          availableQuantity: quote.stock,
          requiresConfirmation: quote.currentPriceMinor !== item.historicalUnitMinor,
        } : null;
        return {
          placedAt: order.placedAt,
          title: item.title,
          variant: item.variant,
          quantity: item.quantity,
          imageUrl: item.imageUrl,
          reorder,
        };
      }),
      allOrders: orders.map(publicOrder),
    };
    return () => {
      try {
        const now = source.now();
        if (!orders || !sameIdentity(intent, source.current(), now) || now < afterQuotes ||
            source.orderRevision(owner) !== revision) throw Error('stale member screen');
        for (const [offer, quote] of quotes)
          if (quote && source.quoteRevision(offer) !== quote.revision) throw Error('stale quote');
        return structuredClone(result);
      } catch {
        orders = null;
        return null;
      }
    };
  } catch { return hidden; }
}

