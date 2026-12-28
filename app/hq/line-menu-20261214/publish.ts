import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { getLineChannelAccessToken } from '@/lib/line/config';

const valid = /^richmenu-[0-9a-f]{32}$/;
function menuId(id: unknown): string {
  if (typeof id !== 'string' || !valid.test(id)) throw new Error('選單識別碼錯誤');
  return id;
}
async function request(path: string, method = 'GET', body?: string | Uint8Array<ArrayBuffer>, optional = false) {
  const media = path.endsWith('/content');
  const response = await fetch('https://' + (media ? 'api-data' : 'api') + '.line.me/v2/bot' + path, {
    method, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10000),
    headers: {
      Authorization: 'Bearer ' + getLineChannelAccessToken(),
      ...(body ? { 'Content-Type': media ? 'image/jpeg' : 'application/json' } : {}),
    }, body,
  });
  if (optional && response.status === 404) return null;
  if (!response.ok) throw new Error('LINE ' + method + ' ' + path + ' HTTP ' + response.status);
  return response;
}
async function current() {
  const res = await request('/user/all/richmenu', 'GET', undefined, true);
  return res ? menuId((await res.json()).richMenuId) : 'none';
}
export async function inspectMenu() {
  const bot = await (await request('/info'))!.json();
  if (![bot.basicId, bot.premiumId].includes('@furmosa')) throw new Error('官方帳號不符');
  return current();
}
export async function publishMenus(previous: string) {
  if (previous !== await inspectMenu()) throw new Error('預設選單已變更');
  const dir = join(process.cwd(), 'scripts/line-menu-20261214');
  const entries = await Promise.all(['club','member','refill','shop'].map(async key => {
    const json = await readFile(join(dir, key + '.json'), 'utf8');
    const config = JSON.parse(json);
    const image = new Uint8Array(await readFile(join(dir, key + '.jpg')));
    if (config.name !== 'fm-20261214-' + (key === 'shop' ? 'shop-v2' : key) || image.length > 1000000) throw new Error('素材不符');
    await request('/richmenu/validate','POST',json);
    return { key, config, json, image };
  }));
  const ids = new Map<string,string>();
  for (const {key,config,json,image} of entries) {
    const alias = '/richmenu/alias/' + config.name;
    const existing = await request(alias,'GET',undefined,true);
    const id = existing ? menuId((await existing.json()).richMenuId)
      : menuId((await (await request('/richmenu','POST',json))!.json()).richMenuId);
    const path = '/richmenu/' + id;
    if (!existing) await request(path + '/content','POST',image);
    const remote = await (await request(path))!.json();
    for (const k of Object.keys(config)) {
      if (!isDeepStrictEqual(remote[k],config[k])) throw new Error('內容不符 ' + key + ' ' + k);
    }
    const bytes = await (await request(path + '/content'))!.arrayBuffer();
    if (!Buffer.from(bytes).equals(image)) throw new Error('圖片不符 ' + key);
    if (!existing) await request('/richmenu/alias','POST',JSON.stringify({richMenuAliasId:config.name,richMenuId:id}));
    if ((await (await request(alias))!.json()).richMenuId !== id) throw new Error('別名不符 ' + key);
    ids.set(key,id);
  }
  const shop = menuId(ids.get('shop'));
  if (await current() !== previous) throw new Error('預設選單已變更');
  const alias = '/richmenu/alias/fm-20261214-shop';
  const old = 'richmenu-8764838358242e5ad7c3b8f72a3919b1';
  const readAlias = async () => menuId((await (await request(alias))!.json()).richMenuId);
  const target = await readAlias();
  if (![old,shop].includes(previous) || ![old,shop].includes(target)) throw new Error('購物選單已變更');
  if (target !== shop) await request(alias,'POST',JSON.stringify({richMenuId:shop}));
  if (await readAlias() !== shop || await current() !== previous) throw new Error('請確認購物選單');
  if (shop !== previous) await request('/user/all/richmenu/' + shop,'POST');
  if (await current() !== shop) throw new Error('請重新確認預設選單');
  return { previous, active: shop, verified: Object.fromEntries(ids) };
}
