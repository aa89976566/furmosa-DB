import { formatLineRewardLabel, type LineRewardOption } from '@/lib/line/reward-menu';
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
): LineReplyMessage[] {
  if (rewards.length === 0) {
    return [
      {
        type: 'text',
        text: '目前沒有開放兌換的獎勵。想查已換好的店家券，請點「我的優惠券」。',
      },
    ];
  }

  const pick = rewards.slice(0, 4).map((r) => {
    const missing = r.pointsRequired - balance;
    const label = r.isStoreCoupon ? '查看折價券' : `用 ${r.pointsRequired} 點兌換`;
    const hint = missing > 0
      ? `${r.isStoreCoupon ? '限綁定店家使用。' : ''}再集 ${missing} 點就能換囉。`
      : r.isStoreCoupon ? '限綁定店家使用，確認後才會扣點。' : '';
    return {
      type: 'box', layout: 'vertical', spacing: 'sm', margin: 'md',
      backgroundColor: '#FFFFFF', cornerRadius: '12px', paddingAll: '14px',
      contents: [
        { type: 'text', text: formatLineRewardLabel(r), size: 'md', weight: 'bold', wrap: true, color: '#25231F' },
        ...(hint ? [{ type: 'text', size: 'sm', wrap: true, color: '#60574B', text: hint }] : []),
        ...(missing > 0 ? [] : [{
          type: 'button', style: 'primary', color: '#25231F', height: 'sm',
          action: { type: 'postback', label, data: 'jd=rd&rid=' + encodeURIComponent(r.id) },
        }]),
      ],
    };
  });

  return [
    {
      type: 'flex',
      altText: LINE_BTN.redeem,
      contents: buildJarDialogueBubble({
        spacing: 'md',
        bodyContents: [
          {
            type: 'text',
            text: LINE_BTN.redeem,
            weight: 'bold',
            size: 'lg',
          },
          {
            type: 'text',
            text: `目前有 ${balance} 點`,
            size: 'sm',
            wrap: true,
          },
        ],
        footerContents: [...pick, {
          type: 'button', style: 'link', color: '#52422D', height: 'sm',
          action: { type: 'postback', label: '我的優惠券', data: 'jd=cp_list' },
        }],
      }),
    },
  ];
}

export function parseLinePostbackData(data: string): URLSearchParams {
  return new URLSearchParams(data);
}

export { buildThreeWorldsMenuMessages, buildWorldHubMessages } from '@/lib/line/flex-hubs';
