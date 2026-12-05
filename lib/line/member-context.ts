import { findCustomerByLineUserId } from '@/lib/line/bind-customer';

export type LineMemberCustomer = NonNullable<
  Awaited<ReturnType<typeof findCustomerByLineUserId>>
>;

export type LineMemberContext =
  | { state: 'guest'; customer: null; storeId: null; storeName: null }
  | {
      state: 'member_missing_store';
      customer: LineMemberCustomer;
      storeId: null;
      storeName: string | null;
    }
  | {
      state: 'member_ready';
      customer: LineMemberCustomer;
      storeId: string;
      storeName: string | null;
    };

type MemberContextOptions = {
  findCustomer?: typeof findCustomerByLineUserId;
};

const inFlightLookups = new Map<string, Promise<LineMemberContext>>();

function classifyMember(customer: LineMemberCustomer | null): LineMemberContext {
  if (!customer) {
    return { state: 'guest', customer: null, storeId: null, storeName: null };
  }
  const storeId = customer.storeId?.trim() || customer.signupStore?.trim() || null;
  if (!storeId) {
    return {
      state: 'member_missing_store',
      customer,
      storeId: null,
      storeName: customer.storeName ?? null,
    };
  }
  return {
    state: 'member_ready',
    customer,
    storeId,
    storeName: customer.storeName ?? null,
  };
}

export async function resolveLineMemberContext(
  lineUserId: string,
  options?: MemberContextOptions,
): Promise<LineMemberContext> {
  const key = lineUserId.trim();
  const existing = inFlightLookups.get(key);
  if (existing) return existing;

  const findCustomer = options?.findCustomer ?? findCustomerByLineUserId;
  const lookup = findCustomer(key).then(classifyMember);
  inFlightLookups.set(key, lookup);
  try {
    return await lookup;
  } finally {
    if (inFlightLookups.get(key) === lookup) inFlightLookups.delete(key);
  }
}
