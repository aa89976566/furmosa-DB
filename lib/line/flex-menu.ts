import { formatRedeemButtonLabel, rewardDisplayName, type LineRewardOption } from '@/lib/line/reward-menu';
import { formatLineStorePickerLabel } from '@/lib/coupons/constants';
import { listPartnerStoresFromDb } from '@/lib/stores/partner-stores';
import { buildThreeWorldsMenuMessages } from '@/lib/line/flex-hubs';
import { buildJarDialogueBubble } from '@/lib/line/jar-dialogue-shell';
import { LINE_BTN, LINE_STORE_PROMPT } from '@/lib/line/line-copy';
import type { LineReplyMessage } from '@/lib/line/reply';

type FlexButton = {
  type: 'button';
  style: 'primary' | 'secondary' | 'link';
  height: 'sm';
  action:
    | { type: 'postback'; label: string; data: string; displayText?: string }
    | { type: 'message'; label: string; text: string };
};

function pbBtn(label: string, data: string, style: FlexButton['style'] = 'secondary'): FlexButton {
  return {
    type: 'button',
    style,
    height: 'sm',
    action: { type: 'postback', label, data, displayText: label },
  };
}

/**
 * 聊天內備援主選單與底部 Rich Menu 保持一致。
 */
export function buildMainMenuBubble(
  body: string,
  _opts?: { registered?: boolean; showJarHint?: boolean },
) {
  const msgs = buildThreeWorldsMenuMessages({ body });
  const flex = msgs.find((m) => m.type === 'flex');
  if (flex?.type === 'flex') return flex.contents;
  return {
    type: 'bubble',
    body: {
      type: 'box',
      layout: 'vertical',
      contents: [{ type: 'text', text: body, wrap: true }],
    },
  };
}

export function buildMainMenuMessages(opts?: {
  registered?: boolean;
  body?: string;
  showJarHint?: boolean;
  showRegisterHint?: boolean;
}): LineReplyMessage[] {
  const registered = opts?.registered ?? false;
  const showRegisterHint = opts?.showRegisterHint ?? !registered;
  const defaultBody = registered
    ? '可以直接購物、換罐、查點數，或問問匠寵。'
    : showRegisterHint
      ? '第一次使用換罐計畫，系統會在需要時引導你開戶。'
      : '點下面按鈕就可以繼續囉。';
  return buildThreeWorldsMenuMessages({ body: opts?.body ?? defaultBody });
}

export async function buildStorePickerMessages(): Promise<LineReplyMessage[]> {
  const stores = await listPartnerStoresFromDb();
  const storeButtons: FlexButton[] = stores.map((s) => ({
    type: 'button',
    style: 'secondary',
    height: 'sm',
    action: {
      type: 'postback',
      label: formatLineStorePickerLabel(s.name, s.slug),
      data: `jd=store&c=${s.slug}`,
    },
  }));

  return [
    {
      type: 'flex',
      altText: '選擇合作店家',
      contents: buildJarDialogueBubble({
        spacing: 'md',
        bodyContents: [
          {
            type: 'text',
            text: '選合作店',
            weight: 'bold',
            size: 'md',
            color: '#1F1A14',
          },
          {
            type: 'text',
            text: LINE_STORE_PROMPT,
            size: 'xs',
            color: '#5C5346',
            wrap: true,
          },
        ],
        footerContents: storeButtons,
      }),
    },
  ];
}

export function buildSpeciesPickerMessages(): LineReplyMessage[] {
  const speciesButtons: FlexButton[] = [
    pbBtn('犬', 'jd=sp&c=dog'),
    pbBtn('貓', 'jd=sp&c=cat'),
    pbBtn('兔', 'jd=sp&c=rabbit'),
    pbBtn('鼠兔類', 'jd=sp&c=small_mammal'),
    pbBtn('鳥／爬蟲', 'jd=sp&c=bird_reptile'),
    pbBtn('水族', 'jd=sp&c=fish'),
    pbBtn('其他', 'jd=sp&c=other'),
  ];

  return [
    {
      type: 'flex',
      altText: '選擇毛孩種類',
      contents: buildJarDialogueBubble({
        spacing: 'md',
        bodyContents: [
          {
            type: 'text',
            text: '毛孩種類',
            weight: 'bold',
            size: 'md',
          },
          {
            type: 'text',
            text: '點一個就好，不用跳轉。',
            size: 'xs',
            color: '#888888',
            wrap: true,
          },
        ],
        footerContents: speciesButtons,
      }),
    },
  ];
}

export function buildRegisterConfirmMessages(summary: string): LineReplyMessage[] {
  return [
    {
      type: 'flex',
      altText: '確認開戶資料',
      contents: buildJarDialogueBubble({
        spacing: 'md',
        bodyContents: [
          {
            type: 'text',
            text: '這樣對嗎？',
            weight: 'bold',
            size: 'lg',
          },
          {
            type: 'text',
            text: summary,
            size: 'sm',
            wrap: true,
          },
        ],
        footerContents: [
          pbBtn(LINE_BTN.confirm, 'jd=reg_ok', 'primary'),
          pbBtn(LINE_BTN.cancel, 'jd=reg_no', 'link'),
        ],
      }),
    },
  ];
}

export function buildRedeemPickerMessages(
  rewards: LineRewardOption[],
  balance: number,
  options: { availableCount?: number; notice?: string } = {},
): LineReplyMessage[] {
  const ink = '#272318';
  const yellow = '#FFDC45';
  const wallet = options.availableCount ? `${LINE_BTN.myCoupons} · ${options.availableCount}` : LINE_BTN.myCoupons;
  const items = rewards.slice(0, 4);
  const threshold = rewards.find(r => r.isStoreCoupon)?.pointsRequired;
  const canChoose = items.some(r => balance >= r.pointsRequired);
  const pick = items.map(r => {
    const after = balance - r.pointsRequired;
    const canPick = after >= 0;
    const gap = threshold !== undefined && balance >= threshold && after < threshold
      ? threshold - after : 0;
    const restriction = r.isStoreCoupon ? '限綁定店家使用' : '';
    const hint = !canPick
      ? `${restriction ? restriction + '。' : ''}再集 ${-after} 點就能換囉。`
      : `換完剩 ${after} 點` + (restriction ? ` · ${restriction}` : gap ? `，差 ${gap} 點才能換券` : '');
    return {
      type: 'box', layout: 'horizontal', alignItems: 'center', spacing: 'sm',
      backgroundColor: '#FFFFFF', cornerRadius: '14px', paddingAll: '13px',
      borderColor: '#E8E2D7', borderWidth: '1px',
      contents: [
        { type: 'box', layout: 'vertical', flex: 1, spacing: 'sm', contents: [
          { type: 'box', layout: 'horizontal', spacing: 'sm', alignItems: 'center', contents: [
            { type: 'box', layout: 'vertical', backgroundColor: yellow, cornerRadius: '7px',
              flex: 0, paddingStart: '8px', paddingEnd: '8px', paddingTop: '4px', paddingBottom: '4px',
              contents: [{ type: 'text', text: `${r.pointsRequired} 點`, weight: 'bold', size: 'sm', color: ink, align: 'center' }] },
            { type: 'text', text: rewardDisplayName(r), size: 'md', weight: 'bold', wrap: true, color: ink, flex: 1 },
          ] },
          { type: 'text', text: hint, size: 'sm', wrap: true, color: '#60574B' },
        ] },
        ...(canPick ? [{ type: 'text', text: '›', size: 'xl', color: ink, flex: 0 }] : []),
      ],
      ...(canPick ? { action: { type: 'postback', label: formatRedeemButtonLabel(r), data: 'jd=rd&rid=' + encodeURIComponent(r.id) } } : {}),
    };
  });
  return [{
    type: 'flex', altText: LINE_BTN.redeem,
    contents: {
      type: 'bubble', size: 'mega',
      header: {
        type: 'box', layout: 'horizontal', backgroundColor: yellow, paddingAll: '16px', spacing: 'sm',
        alignItems: 'center', contents: [
          { type: 'box', layout: 'vertical', flex: 1, contents: [
            { type: 'text', text: '換罐點數', color: ink, size: 'sm', weight: 'bold' },
            { type: 'text', text: `${balance} 點`, color: ink, size: 'xxl', weight: 'bold', wrap: true },
          ] },
          { type: 'box', layout: 'vertical', flex: 0, backgroundColor: '#FFFFFF',
            cornerRadius: '24px', paddingAll: '12px',
            contents: [{ type: 'text', text: `${wallet}  ›`, size: 'sm', color: ink, weight: 'bold', align: 'center' }],
            action: { type: 'postback', label: LINE_BTN.myCoupons, data: 'jd=cp_list' } },
        ],
      },
      body: {
        type: 'box', layout: 'vertical', spacing: 'md', paddingAll: '14px', backgroundColor: '#FCF9F1',
        contents: [
          ...(options.notice ? [{ type: 'text', text: options.notice, size: 'sm', wrap: true, color: '#60574B' }] : []),
          ...(items.length ? [{
            type: 'box', layout: 'horizontal', alignItems: 'center', spacing: 'xs', contents: [
              { type: 'text', text: canChoose ? '想換哪一個？' : '下次想換什麼？', weight: 'bold', color: ink, size: 'md', wrap: true },
              ...(canChoose ? [{ type: 'text', text: '確認後才會扣點', color: '#60574B', size: 'xs', align: 'end', flex: 0 }] : []),
            ],
          }] : [{ type: 'text', text: '目前沒有開放兌換的獎勵。已換好的店家券可以從「我的優惠券」查看。', color: ink, size: 'sm', wrap: true }]),
          ...pick,
        ],
      },
    },
  }];
}

export function parseLinePostbackData(data: string): URLSearchParams {
  return new URLSearchParams(data);
}

export { buildThreeWorldsMenuMessages, buildWorldHubMessages } from '@/lib/line/flex-hubs';
