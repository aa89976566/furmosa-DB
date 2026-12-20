export const memberEntries = {
  profile: {
    path: '/liff/refill?view=profile',
    registration: '/liff/register?return=%2Fliff%2Frefill%3Fview%3Dprofile',
    action: '回會員中心', fallback: '聊天補登 會員',
  },
  refill: {
    path: '/liff/refill',
    registration: '/liff/register?return=%2Fliff%2Frefill',
    action: '繼續預購', fallback: '聊天補登 預購',
  },
  enter_code: {
    path: '/liff/refill?view=profile&next=enter_code',
    registration: '/liff/register?next=enter_code',
    action: '查看序號說明', fallback: '聊天補登 序號',
  },
  savings: {
    path: '/liff/refill?view=profile&next=savings',
    registration: '/liff/register?next=savings',
    action: '查看點數與折價券', fallback: '聊天補登 點數',
  },
} as const;

export type MemberEntry = keyof typeof memberEntries;

// The first LIFF redirect may still have the original query in liff.state.
// Rebuild links from a fixed destination, never from a caller's URL or serial.
export function memberEntry(params: Pick<URLSearchParams, 'get'>): MemberEntry | null {
  const state = params.get('liff.state');
  if (state && !params.get('next') && !params.get('return')) {
    params = new URLSearchParams(state.slice(state.indexOf('?') + 1));
  }
  const next = params.get('next');
  if (next === 'enter_code' || next === 'savings') return next;
  const path = params.get('return');
  if (path === memberEntries.refill.path) return 'refill';
  if (path === memberEntries.profile.path || path === '/liff/profile') return 'profile';
  return null;
}

export function unavailableStoreMessage(member: { storeReferenceOnly: boolean }) {
  return member.storeReferenceOnly
    ? '原店資料需要核對，請聯絡匠寵協助確認。原有點數和紀錄都會保留。'
    : '原綁定店家目前無法提供換罐預購，請聯絡匠寵協助更換合作店家。';
}
