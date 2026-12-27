import { Prisma } from '@prisma/client';
import { REFILL_ACTIVE_STATUSES } from './constants';
import { phoneTrial, retiredDraft, trialKey, trialPrefix } from './preview-card';
import { holdsRefillStock, REFILL_DRAFT_WINDOW_MS, requireRefillPreorderStore } from './stock-holds';

type Trial = NonNullable<ReturnType<typeof phoneTrial>>;
type Scope = { customerId: string; merchantId: string; flavourId: string };
type Phase = 'offer' | 'create' | { draftId: string };

// One non-physical checkout slot. Never add, release or change a physical
// unit. The unique draft key consumes the slot even if that draft expires.
export async function phoneSlotAvailable(
  db: Prisma.TransactionClient, trial: Trial, scope: Scope, phase: Phase,
) {
  const { customerId, merchantId, flavourId } = scope;
  const live = () => {
    const now = phoneTrial();
    return now?.prior === trial.prior && now.lookup === trial.lookup && now.base === trial.base;
  };
  if (!live() || merchantId !== 'merchant_haohao') return false;
  const store = await requireRefillPreorderStore(merchantId, db);
  if (store.merchantCode !== 'MER-0029' || store.storeSlug !== 'mer_0029' ||
      store.merchantName !== '好好寵物美容' || store.storeName !== store.merchantName) return false;

  if (phase !== 'offer') {
    const locked = await db.$queryRaw<{ id: string }[]>`SELECT id FROM refill_orders WHERE customer_id = ${customerId}
      AND id IN (${trial.prior}, ${trial.lookup}, ${trial.base}, ${retiredDraft}) ORDER BY id FOR SHARE`;
    if (locked.length !== 4) return false;
  }
  // The participant, active period and physical row must still match at
  // checkout. The offer alone takes no locks and never grants admission.
  const stock = await db.$queryRaw<{ quantity: number; enabled: boolean }[]>(Prisma.sql`
    SELECT s.quantity, s.is_available AS enabled FROM merchant_refill_stocks s
      JOIN stores st ON st.id = s.store_id
      JOIN refill_flavours f ON f.id = s.flavour_id
      JOIN "Customer" c ON c.id = ${customerId}
    WHERE st.slug = ${store.storeSlug} AND s.flavour_id = ${flavourId}
      AND c."customerId" = 'furmosa-9903'
      AND COALESCE(NULLIF(c.store_id, ''), c.signup_store) IN (st.id, st.slug, ${merchantId}, ${store.merchantCode})
      AND f.name = '菜菜雞' AND f.is_active
      AND (f.available_from IS NULL OR f.available_from <= CURRENT_TIMESTAMP)
      AND (f.available_until IS NULL OR f.available_until >= CURRENT_TIMESTAMP)
    ${phase === 'offer' ? Prisma.empty : Prisma.sql`FOR UPDATE OF s FOR SHARE OF st, f, c`}`);
  if (stock.length !== 1 || stock[0].quantity !== 0 || !stock[0].enabled) return false;
  const key = trialKey(customerId, trial.prior);
  if (phase === 'offer' && await db.refillOrder.findUnique({
    where: { idempotencyKey: key }, select: { id: true },
  })) return false;

  // Include all customers' holds. Only the exact new draft being checked
  // out may be subtracted, never any of the three historical reservations.
  const candidates = await db.refillOrder.findMany({
    where: { merchantId, requestedFlavourId: flavourId, status: { in: [...REFILL_ACTIVE_STATUSES, 'payment_failed'] } },
    select: {
      id: true, idempotencyKey: true, customerId: true, merchantId: true, requestedFlavourId: true,
      orderType: true, deliveryMode: true, baseAmount: true, totalAmount: true, extraAmount: true,
      status: true, createdAt: true, paidAt: true, payments: { select: {
        provider: true, purpose: true, status: true, amount: true, paidAt: true, merchantTradeNo: true, callbackPayload: true,
      } },
    },
  });
  const now = new Date();
  // Preserve the expired phone draft and require proof it was never submitted.
  const retired = candidates.find(row => row.id === retiredDraft);
  if (!retired || retired.customerId !== customerId || retired.merchantId !== merchantId ||
      retired.requestedFlavourId !== flavourId || retired.orderType !== 'first' ||
      retired.deliveryMode !== 'first' || retired.baseAmount !== 129 || retired.totalAmount !== 129 ||
      retired.extraAmount !== 0 || retired.status !== 'draft' || retired.paidAt || retired.payments.length ||
      retired.idempotencyKey !== trialPrefix + 'phone:' + customerId + ':' + trial.prior ||
      !(now.getTime() - retired.createdAt.getTime() >= REFILL_DRAFT_WINDOW_MS) ||
      holdsRefillStock(retired, now)) return false;
  const holds = candidates.filter(row => holdsRefillStock(row, now));
  if (typeof phase === 'object') {
    const draft = holds.find(row => row.id === phase.draftId);
    if (!draft || draft.idempotencyKey !== key || draft.customerId !== customerId ||
        draft.status !== 'draft' || draft.paidAt || draft.payments.length) return false;
  }
  const old = holds.filter(row => typeof phase !== 'object' || row.id !== phase.draftId);
  if (old.length !== 3 || old.some(row => row.customerId !== customerId || row.merchantId !== merchantId ||
      row.requestedFlavourId !== flavourId || row.orderType !== 'first' || row.deliveryMode !== 'first' ||
      row.baseAmount !== 129 || row.totalAmount !== 129 || row.extraAmount !== 0 || row.payments.length !== 1 ||
      row.payments[0].provider !== 'ecpay' || row.payments[0].purpose !== 'refill' || row.payments[0].amount !== 129)) return false;
  const prior = old.find(row => row.id === trial.prior);
  const base = old.find(row => row.id === trial.base);
  const lookup = old.find(row => row.id === trial.lookup);
  return prior?.status === 'paid_waiting_return' && !!prior.paidAt && prior.payments[0].status === 'paid' &&
    prior.idempotencyKey === trialPrefix + 'phone:' + customerId + ':' + trial.base &&
    base?.status === 'paid_waiting_return' && !!base.paidAt && base.payments[0].status === 'paid' &&
    lookup?.status === 'payment_pending' && !lookup.paidAt &&
    lookup.idempotencyKey === trialPrefix + 'lookup:' + customerId + ':' + trial.base &&
    lookup.payments[0].status === 'pending' && !lookup.payments[0].paidAt &&
    /^RF[A-Z0-9]{6,18}$/.test(lookup.payments[0].merchantTradeNo) && live();
}
