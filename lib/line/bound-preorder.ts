import { RefillError } from '@/lib/refill/errors';
import { boundPreorderStore } from '@/lib/refill/service';
import type { CustomerStoreIdentity } from '@/lib/jar-exchange/customer-store-attribution';

/** 與預購共用資格判斷。保留原店資料，讀取故障則交由呼叫者提示重試。 */
export async function unavailableBoundStore(customer: CustomerStoreIdentity): Promise<boolean> {
  try {
    await boundPreorderStore(customer);
    return false;
  } catch (error) {
    if (error instanceof RefillError && ['STORE_NOT_READY', 'STORE_NOT_BOUND'].includes(error.code)) return true;
    throw error;
  }
}
