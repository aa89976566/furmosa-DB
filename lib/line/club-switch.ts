import { getLineChannelAccessToken } from './config';
import { allowsExternalEffects } from '../external-effects';

// Resolve the deployed aliases, never accept a rich menu id from a postback.
export async function showClubMenu(user: string, linked: boolean, onlyIfGuestMenu = false) {
  if (!allowsExternalEffects({ APP_ENV: process.env.APP_ENV, EXTERNAL_EFFECTS_MODE: process.env.EXTERNAL_EFFECTS_MODE })) return false;
  try {
    const headers = { Authorization: 'Bearer ' + getLineChannelAccessToken() };
    const signal = AbortSignal.timeout(3000);
    const endpoint = '/user/' + encodeURIComponent(user) + '/richmenu';
    const request = (path: string, method = 'GET') => fetch('https://api.line.me/v2/bot' + path,
      { headers, method, signal, cache: 'no-store' });
    async function id(path: string) {
      const res = await request(path);
      if (!res.ok) throw new Error('menu unavailable');
      const body = await res.json();
      return typeof body.richMenuId === 'string' && /^richmenu-[a-f0-9]{32}$/.test(body.richMenuId) ? body.richMenuId : null;
    }
    const prefix = '/richmenu/alias/fm-20261214-';
    const target = await id(prefix + (linked ? 'member' : 'club'));
    if (!target) return false;
    if (onlyIfGuestMenu) {
      const [current, guest] = await Promise.all([id(endpoint), id(prefix + 'club')]);
      if (!current || current !== guest) return false;
    }
    return (await request(endpoint + '/' + target, 'POST')).ok;
  } catch {
    console.warn('[line] club menu unavailable');
    return false;
  }
}
