// Local-only read receipts. Never change the server-side review status.
const MAX_READ_KEYS = 1000;
export function reviewReadStorageKey(userId: string) {
  return `furmosa-hq-review-read-v1:${encodeURIComponent(userId)}`;
}
export function parseReviewReadKeys(raw: string | null): string[] {
  try {
    const values: unknown = JSON.parse(raw ?? '[]');
    return Array.isArray(values)
      ? [...new Set(values.filter((value): value is string => typeof value === 'string'))].slice(-MAX_READ_KEYS)
      : [];
  } catch {
    return [];
  }
}
export function rememberReviewKey(keys: string[], key: string): string[] {
  return [...keys.filter((value) => value !== key), key].slice(-MAX_READ_KEYS);
}
