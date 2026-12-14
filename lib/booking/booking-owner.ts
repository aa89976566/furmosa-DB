type Candidate = { id: string; phone: string | null; lineUserId: string | null };

// LINE 驗證只能證明帳號持有人。電話只作候選比對，不能當成既有會員的本人驗證。
export function assertBookingOwner(
  uid: string,
  digits: string,
  candidates: readonly Candidate[],
  owners: readonly { id: string }[],
): void {
  const owner = owners[0];
  const matched = candidates.filter(row => row.id === owner?.id);
  if (uid && digits && candidates.length === 0 && owners.length === 0) return;
  if (uid && digits && owners.length === 1 && matched.length === 1 &&
      matched[0].lineUserId === uid && matched[0].phone?.replace(/\D/g, '') === digits &&
      candidates.filter(row => row.lineUserId?.trim()).length === 1) return;
  throw new Error('請先完成會員身分確認，或聯絡客服協助預約。');
}
