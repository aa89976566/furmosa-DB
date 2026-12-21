// Only for company-wide header counts. No session, member or store data.
// Drop the result as soon as the read settles, including on failure.
export function sharePendingHqTotal<T>(load: () => Promise<T>) {
  let pending: Promise<T> | undefined;
  return () => {
    pending ??= Promise.resolve().then(load).finally(() => { pending = undefined; });
    return pending;
  };
}

export const HQ_READ_BUSY = Symbol('HQ_READ_BUSY');

export function isPoolWaitTimeout(error: unknown) {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2024';
}

// For read-only page loaders only. A full pool is not a broken connection:
// never disconnect the shared client, interrupt other tabs or replay writes.
export async function readHqPage<T>(load: () => Promise<T>): Promise<T | typeof HQ_READ_BUSY> {
  try {
    return await load();
  } catch (error) {
    if (!isPoolWaitTimeout(error)) throw error;
  }
  await new Promise(resolve => setTimeout(resolve, 100 + Math.random() * 150));
  try {
    return await load();
  } catch (error) {
    if (!isPoolWaitTimeout(error)) throw error;
    return HQ_READ_BUSY;
  }
}
