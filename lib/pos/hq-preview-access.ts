/** Gate every HQ preview read on the current HQ user's persisted role. */
export function canViewHqPosPreview(role: string | null | undefined): boolean {
  return role === 'admin';
}

export async function readHqPosPreview<T>(
  session: { userId: string } | null,
  loadCurrentRole: (userId: string) => Promise<string | null | undefined>,
  loadPreview: () => Promise<T>,
): Promise<{ allowed: false } | { allowed: true; data: T }> {
  if (!session) return { allowed: false };
  if (!canViewHqPosPreview(await loadCurrentRole(session.userId))) {
    return { allowed: false };
  }
  return { allowed: true, data: await loadPreview() };
}
