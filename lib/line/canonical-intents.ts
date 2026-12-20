/** 六格、聊天室備援選單及分頁按鈕共用目的地，不攜帶交易資料。 */
export const LINE_ENTRIES = {
  shop: { label: '線上購物', kind: 'shop_home' },
  refill_plan: { label: '換罐計畫', kind: 'hub_jar' },
  member_center: { label: '會員中心', kind: 'status' },
  redeem_serial: { label: '輸入序號', kind: 'jar_enter' },
  points_coupons: { label: '點數折價券', kind: 'savings' },
  partner_apply: { label: '申請合作', kind: 'partner_apply' },
} as const;

export type CanonicalLineIntent = keyof typeof LINE_ENTRIES | 'main_menu';

const intentByLabel = new Map<string, CanonicalLineIntent>();
const intentByKind = new Map<string, CanonicalLineIntent>();
for (const intent of Object.keys(LINE_ENTRIES) as (keyof typeof LINE_ENTRIES)[]) {
  const entry = LINE_ENTRIES[intent];
  intentByLabel.set(entry.label, intent);
  intentByKind.set(entry.kind, intent);
}

const aliases: Record<string, CanonicalLineIntent> = {
  逛匠寵: 'shop',
  買零食: 'shop',
  換罐計劃: 'refill_plan',
  '換罐／買第一罐': 'refill_plan',
  換罐與服務: 'refill_plan',
  匠子俱樂部: 'member_center',
  加入匠子俱樂部: 'member_center',
  我的會員: 'member_center',
  我的會員卡: 'member_center',
  输入序号: 'redeem_serial',
  查看我的點數: 'points_coupons',
  預約美容: 'shop',
  漂亮一下: 'shop',
  主選單: 'main_menu',
  一起野放: 'main_menu',
  野放一下: 'main_menu',
  回家: 'main_menu',
  還有很多故事: 'main_menu',
};

for (const [label, intent] of Object.entries(aliases)) intentByLabel.set(label, intent);
for (const kind of ['main_menu', 'comic_roam', 'hub_chaos', 'comic_home', 'hub_wild', 'events_center', 'jiba_unbox', 'unboxing']) {
  intentByKind.set(kind, 'main_menu');
}

function normalizeExactLabel(raw: string): string {
  return raw.replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
}

export function parseCanonicalLineIntent(raw: string): CanonicalLineIntent | null {
  return intentByLabel.get(normalizeExactLabel(raw)) ?? null;
}

export function canonicalizeParsedKind(kind: string): CanonicalLineIntent | null {
  return intentByKind.get(kind) ?? null;
}
