import { createHash } from 'node:crypto';
import type { CouponView } from '@/lib/coupons/service';
import { formatCouponStatus } from '@/lib/coupons/labels';
import { GROOMING_COUPON_POINTS, GROOMING_COUPON_VALIDITY_DAYS } from '@/lib/coupons/constants';
import { buildJarDialogueBubble } from '@/lib/line/jar-dialogue-shell';
import { LINE_BTN, LINE_COUPON_VERIFY_HINT } from '@/lib/line/line-copy';
import type { LineReplyMessage } from '@/lib/line/reply';
import { rewardDisplayName, type LineRewardOption } from './reward-menu';
import type { LineRewardReview } from '@/lib/jar-exchange/line-reward-review';

const taipei = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function fmtDate(d: Date) {
  return taipei.format(d).replace(/\s+/gu, ' ');
}

function couponBubble(c: CouponView, title: string) {
  const statusLine = formatCouponStatus(c.status);
  const redeemedLine =
    c.status === 'redeemed' && c.redeemedAt
      ? `\n核銷時間：${fmtDate(c.redeemedAt)}${
          c.redeemedStore ? `\n核銷店家：${c.redeemedStore}` : ''
        }`
      : '';

  return {
    type: 'bubble',
    size: 'kilo',
    body: {
      type: 'box',
      layout: 'vertical',
      spacing: 'sm',
      contents: [
        { type: 'text', text: title, weight: 'bold', size: 'sm', color: '#1a1a1a' },
        {
          type: 'text',
          text: [
            `優惠券編號：${c.couponCode}`,
            `折抵金額：${c.discountAmount} 元`,
            `限用店家：${c.storeName}（不可跨店）`,
            `有效期限：${fmtDate(c.expiresAt)}`,
            `狀態：${statusLine}`,
            redeemedLine,
          ]
            .filter(Boolean)
            .join('\n'),
          size: 'xs',
          color: '#444444',
          wrap: true,
        },
        ...(c.status === 'available'
          ? [
              {
                type: 'text',
                text: LINE_COUPON_VERIFY_HINT,
                size: 'xxs',
                color: '#b45309',
                wrap: true,
                margin: 'md',
              },
            ]
          : []),
      ],
    },
  };
}

export function buildCouponListMessages(groups: {
  available: CouponView[];
  redeemed: CouponView[];
  expired: CouponView[];
}): LineReplyMessage[] {
  const all = [
    ...groups.available.map((c) => ({ c, title: '未使用' })),
    ...groups.redeemed.map((c) => ({ c, title: '已使用' })),
    ...groups.expired.map((c) => ({ c, title: '已過期' })),
  ];

  if (all.length === 0) {
    return [
      {
        type: 'text',
        text: '這裡會收好你換到的店家折價券。集滿 10 點後，就能到「兌換獎勵」換一張 NT$200 的券囉！',
        quickReply: { items: [{ type: 'action', action: { type: 'postback', label: '兌換獎勵', data: 'jd=jar_rewards' } }] },
      },
    ];
  }

  // 垂直堆疊（不用 carousel 左右滑）
  const rows = all.slice(0, 8).flatMap(({ c, title }, idx) => {
    const bubble = couponBubble(c, title);
    const body = bubble.body as { contents: unknown[] };
    const block = {
      type: 'box',
      layout: 'vertical',
      spacing: 'sm',
      margin: idx === 0 ? undefined : 'lg',
      contents: body.contents,
    };
    if (idx === 0) return [block];
    return [
      { type: 'separator', margin: 'lg', color: '#E5E5E5' },
      block,
    ];
  });
  if (all.length > 8) {
    rows.push(
      { type: 'separator', margin: 'lg', color: '#E5E5E5' },
      {
        type: 'box',
        layout: 'vertical',
        spacing: 'sm',
        margin: 'lg',
        contents: [
          {
            type: 'text',
            text: `還有 ${all.length - 8} 張券，找不到想用的那張嗎？直接留言，小編幫你查。`,
            size: 'xs',
            wrap: true,
            color: '#666666',
          },
        ],
      },
    );
  }

  return [
    {
      type: 'flex',
      altText: '我的優惠券',
      contents: buildJarDialogueBubble({
        bodyContents: [
          {
            type: 'text',
            text: '我的優惠券',
            weight: 'bold',
            size: 'md',
            color: '#1a1a1a',
          },
          ...rows,
        ],
        footerContents: [{ type: 'button', style: 'link', height: 'sm', color: '#52422D',
          action: { type: 'postback', label: '回到兌換好康', data: 'jd=jar_rewards' } }],
      }),
    },
  ];
}

type ConfirmStore = {
  storeId: string;
  storeName: string;
  pointsBalance: number;
  discountAmount: number;
  rewardId?: string;
};

// Stale-card check only. Identity, points and the discount still come from the server.
export function couponReviewTag(opts: ConfirmStore) {
  return createHash('sha256').update(JSON.stringify([
    opts.storeId, opts.storeName, opts.pointsBalance, opts.discountAmount,
    opts.rewardId ?? null, GROOMING_COUPON_POINTS, GROOMING_COUPON_VALIDITY_DAYS,
  ])).digest('hex').slice(0, 20);
}

type ReviewKey = Pick<LineRewardReview, 'tag' | 'nonce'>;

function buildReviewCard(opts: {
  action: 'cp_groom_ok' | 'cp_gift_ok';
  key: ReviewKey;
  title: string;
  detail: string;
  balance: number;
  cost: number;
  rewardId?: string;
  note?: string;
}): LineReplyMessage[] {
  const data = new URLSearchParams({ jd: opts.action, review: opts.key.tag });
  if (opts.rewardId) data.set('rid', opts.rewardId);
  data.set('n', opts.key.nonce);
  const amount = (label: string, value: number) => ({
    type: 'box', layout: 'vertical', flex: 1, contents: [
      { type: 'text', text: label, align: 'center', size: 'xs', color: '#655C4C' },
      { type: 'text', text: `${value} 點`, align: 'center', size: 'lg', weight: 'bold', wrap: true, color: '#272318' },
    ],
  });
  const sign = (text: string) => ({ type: 'text', text, flex: 0, size: 'md', color: '#655C4C' });
  return [{
    type: 'flex',
    altText: opts.action === 'cp_groom_ok' ? '先確認使用門市，還沒扣點喔' : '先確認贈品與點數，還沒扣點喔',
    contents: buildJarDialogueBubble({
      spacing: 'md',
      bodyContents: [
        { type: 'text', text: '確認兌換', weight: 'bold', size: 'lg', color: '#272318' },
        { type: 'box', layout: 'vertical', backgroundColor: '#FFFFFF', cornerRadius: '14px', paddingAll: '14px', spacing: 'md', contents: [
          { type: 'text', text: opts.title, size: 'md', weight: 'bold', color: '#272318', wrap: true },
          { type: 'text', text: opts.detail, size: 'sm', color: '#504839', wrap: true },
          { type: 'separator', color: '#E8E2D7' },
          { type: 'box', layout: 'horizontal', alignItems: 'center', contents: [
            amount('目前', opts.balance), sign('−'), amount('使用', opts.cost), sign('='), amount('剩下', opts.balance - opts.cost),
          ] },
          ...(opts.note ? [{ type: 'box', layout: 'vertical', backgroundColor: '#FFF3BE', cornerRadius: '8px', paddingAll: '9px', contents: [
            { type: 'text', text: opts.note, size: 'sm', wrap: true, color: '#664D0C' },
          ] }] : []),
        ] },
      ],
      footerContents: [
        { type: 'button', style: 'primary', color: '#25231F', height: 'sm',
          action: { type: 'postback', label: `確認用 ${opts.cost} 點兌換`, data: data.toString() } },
        { type: 'button', style: 'link', color: '#52422D', height: 'sm',
          action: { type: 'postback', label: '先不換', data: `jd=cp_wait&review=${opts.key.tag}` } },
      ],
    }),
  }];
}

export function buildGroomingRedeemConfirmMessages(opts: ConfirmStore, key: ReviewKey): LineReplyMessage[] {
  return buildReviewCard({
    action: 'cp_groom_ok', key, rewardId: opts.rewardId,
    title: `${GROOMING_COUPON_POINTS} 點換 NT$${opts.discountAmount} 店家折價券`,
    detail: `僅限 ${opts.storeName} 使用`,
    balance: opts.pointsBalance, cost: GROOMING_COUPON_POINTS,
    note: `換好後 ${GROOMING_COUPON_VALIDITY_DAYS} 天內要用完，每張限用一次。`,
  });
}

export function buildGiftConfirmMessages(
  reward: LineRewardOption, balance: number, couponThreshold: number | undefined, key: ReviewKey,
): LineReplyMessage[] {
  const after = balance - reward.pointsRequired;
  return buildReviewCard({
    action: 'cp_gift_ok', key, rewardId: reward.id,
    title: rewardDisplayName(reward), detail: '領取時，請向店員出示兌換訊息。',
    balance, cost: reward.pointsRequired,
    note: couponThreshold && balance >= couponThreshold && after < couponThreshold
      ? `換完要再集 ${couponThreshold - after} 點，才能換店家折價券。` : undefined,
  });
}

type StoreReceipt = {
  couponCode: string;
  storeName: string;
  discountAmount: number;
  expiresAt: Date;
  balanceAfter: number;
  pointsSpent?: number;
};

export function formatGroomingRedeemSuccessMessage(opts: StoreReceipt) {
  return [
    `限「${opts.storeName}」折抵 ${opts.discountAmount} 元`,
    `請在 ${fmtDate(opts.expiresAt)} 前使用`,
    `剩餘點數：${opts.balanceAfter} 點`,
    `券碼：${opts.couponCode}`,
  ].join('\n');
}

export function buildStoreReceiptMessages(opts: StoreReceipt): LineReplyMessage[] {
  const spent = opts.pointsSpent ?? GROOMING_COUPON_POINTS;
  return [{
    type: 'flex', altText: `謝謝你帶回空罐 💛 NT$${opts.discountAmount} 店家折價券已存進「我的優惠券」`,
    contents: buildJarDialogueBubble({
      spacing: 'md',
      bodyContents: [
        { type: 'text', text: `這 ${spent} 點存得不容易 💛`, weight: 'bold', size: 'lg', wrap: true },
        { type: 'text', text: '牠最期待的，大概是你打開罐子的那一刻。小編最想謝謝你的，是罐子空了以後。', size: 'sm', wrap: true, color: '#403B33' },
        { type: 'text', text: '「啊，空罐也要帶！」\n因為你出門前多惦記了這件事，罐子才有機會再裝滿，我們也能少用一份新包裝。', size: 'sm', wrap: true, color: '#403B33' },
        { type: 'text', text: '你疼牠，也疼牠腳下的這片土地。', size: 'sm', weight: 'bold', wrap: true, color: '#403B33' },
        { type: 'box', layout: 'vertical', backgroundColor: '#FFFFFF', cornerRadius: '12px', paddingAll: '14px', contents: [
          { type: 'text', text: `NT$${opts.discountAmount} 店家折價券｜已用 ${spent} 點`, weight: 'bold', size: 'sm', wrap: true },
          { type: 'text', text: formatGroomingRedeemSuccessMessage(opts), size: 'sm', wrap: true, margin: 'sm', color: '#403B33' },
        ] },
        { type: 'text', text: '幫你收在「換罐與服務」裡的「我的優惠券」囉！結帳前出示給店員驗證，每張限用一次。', size: 'sm', wrap: true, color: '#403B33' },
      ],
      footerContents: [{
        type: 'button', style: 'primary', color: '#25231F', height: 'sm',
        action: { type: 'postback', label: LINE_BTN.myCoupons, data: 'jd=cp_list' },
      }, {
        type: 'button', style: 'link', color: '#52422D', height: 'sm',
        action: { type: 'postback', label: '回到兌換好康', data: 'jd=jar_rewards' },
      }],
    }),
  }];
}

export function buildRewardReceiptMessages(name: string, result: {
  pointsSpent: number; balanceAfter: number; couponCode: string;
}): LineReplyMessage[] {
  return [{
    type: 'text',
    text: `幫你換好「${name}」囉！謝謝你帶著空罐回來 💛\n本次使用 ${result.pointsSpent} 點，還有 ${result.balanceAfter} 點。\n券碼：${result.couponCode}\n請留好這則訊息，領取時出示給店員。`,
    quickReply: { items: [
      { type: 'action', action: { type: 'postback', label: '回到兌換好康', data: 'jd=jar_rewards' } },
      { type: 'action', action: { type: 'postback', label: '聯繫客服', data: 'jd=shop_support' } },
    ] },
  }];
}

export function formatUsedCouponError(c: CouponView) {
  const lines = ['❌ 此優惠券已使用'];
  if (c.redeemedStore) lines.push(`核銷店家：${c.redeemedStore}`);
  if (c.redeemedAt) lines.push(`核銷時間：${fmtDate(c.redeemedAt)}`);
  return lines.join('\n');
}
