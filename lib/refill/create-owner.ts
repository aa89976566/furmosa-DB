import { RefillError } from './errors';
import { lockRefillOwner, rethrowRefillConflict } from './write-owner';

type Intent = {
  customerId: string;
  merchantId: string;
  requestedFlavourId: string;
  orderType: 'first' | 'exchange';
};
type Candidate = {
  customerId: string;
  merchantId: string;
  requestedFlavourId: string | null;
  orderType: string;
  appointmentId: string | null;
  idempotencyKey: string | null;
};

export function refillRequestConflict(): never {
  throw new RefillError('申請內容已變動，請重新確認換罐訂單。', 'REFILL_REQUEST_CONFLICT', 409);
}

// This flow creates non-appointment orders only. An active match can have
// a different key, but must be unique and match the whole server intent.
export function reuseRefill<T extends Candidate>(row: T, intent: Intent, key?: string) {
  if (row.appointmentId !== null || row.customerId !== intent.customerId ||
      row.merchantId !== intent.merchantId || row.requestedFlavourId !== intent.requestedFlavourId ||
      row.orderType !== intent.orderType || (key !== undefined && row.idempotencyKey !== key)) {
    refillRequestConflict();
  }
  return { order: row, reused: true as const };
}

export function isRefillKeyRace(error: unknown): boolean {
  if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'P2002' ||
      !('meta' in error) || !error.meta || typeof error.meta !== 'object' || !('target' in error.meta)) return false;
  if ('modelName' in error.meta && error.meta.modelName !== 'RefillOrder') return false;
  const { target } = error.meta;
  return Array.isArray(target) && target.length === 1 &&
    (target[0] === 'idempotency_key' || target[0] === 'idempotencyKey');
}

export { lockRefillOwner as lockCreateOwner, rethrowRefillConflict as rethrowCreateConflict };
