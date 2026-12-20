import { format } from 'date-fns';
import { zhTW } from 'date-fns/locale';
import type { CouponView } from '@/lib/coupons/service';
import { formatCouponStatus } from '@/lib/coupons/labels';
import { GROOMING_COUPON_POINTS } from '@/lib/coupons/constants';
import { buildButtonMenuFlex } from '@/lib/line/flex-hubs';
import { WORLD_THEME } from '@/lib/line/card-theme';
import { LINE_BTN, LINE_COUPON_VERIFY_HINT } from '@/lib/line/line-copy';
import type { LineRewardOption } from '@/lib/line/reward-menu';
import type { LineReplyMessage } from '@/lib/line/reply';

function fmtDate(d: Date) {
  return format(d, 'yyyy/MM/dd', { locale: zhTW });
}

function couponBubble(c: CouponView, title: string) {
  const statusLine = formatCouponStatus(c.status);
  const redeemedLine =
    c.status === 'redeemed' && c.redeemedAt
      ? `\n核銷時間：${format(c.redeemedAt, 'yyyy/MM/dd HH:mm')}${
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
    return [buildButtonMenuFlex({
      altText: '目前沒有折價券',
      title: '目前沒有折價券',
      subtitle: '每 10 點可換一張 NT$200 店家折價券。',
      theme: WORLD_THEME.jar,
      items: [{
        label: '查看我的點數', style: 'primary', height: 'md',
        action: { type: 'postback', data: 'jd=cp_points' },
      }],
    })];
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
            text: `另有 ${all.length - 8} 張優惠券未顯示，請至後台或聯絡客服查詢。`,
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
      altText: '我的折價券',
      contents: {
        type: 'bubble',
        body: {
          type: 'box', layout: 'vertical', spacing: 'md',
          contents: [
            { type: 'text', text: '我的折價券', weight: 'bold', size: 'md', color: WORLD_THEME.jar.ink },
            ...rows,
          ],
        },
      },
    },
  ];
}

function buildRewardConfirmation(opts: {
  title: string;
  terms: string;
  pointsBalance: number;
  pointsRequired: number;
  data: string;
  refreshed?: boolean;
}): LineReplyMessage[] {
  return [buildButtonMenuFlex({
    altText: opts.title,
    theme: WORLD_THEME.jar,
    title: opts.title,
    subtitle: [
      opts.refreshed && '上次確認已失效，請重新核對。',
      `目前有 ${opts.pointsBalance} 點，確認後扣 ${opts.pointsRequired} 點，剩 ${opts.pointsBalance - opts.pointsRequired} 點。`,
      opts.terms,
    ].filter(Boolean).join('\n'),
    items: [{
      label: LINE_BTN.confirmGroomingRedeem, style: 'primary', height: 'md',
      action: { type: 'postback', data: opts.data },
    }],
  })];
}

export function buildGroomingRedeemConfirmMessages(opts: {
  revision: string;
  storeId: string;
  storeName: string;
  pointsBalance: number;
  discountAmount: number;
  rewardId?: string;
  refreshed?: boolean;
}): LineReplyMessage[] {
  return buildRewardConfirmation({
    refreshed: opts.refreshed,
    title: `兌換 NT$${opts.discountAmount} 店家折價券`,
    terms: `僅限 ${opts.storeName} 使用，兌換後 30 天內有效。`,
    pointsBalance: opts.pointsBalance,
    pointsRequired: GROOMING_COUPON_POINTS,
    data: opts.rewardId
      ? rewardConfirmationData(opts.rewardId, opts.revision)
      : `jd=cp_groom_ok&rev=${encodeURIComponent(opts.revision)}`,
  });
}

function rewardConfirmationData(id: string, revision: string) {
  return new URLSearchParams({ jd: 'cp_reward_ok', id, rev: revision }).toString();
}

export function buildCatalogueRedeemConfirmMessages(
  reward: LineRewardOption,
  storeName: string | null,
  pointsBalance: number,
  revision: string,
  refreshed: boolean,
): LineReplyMessage[] {
  return buildRewardConfirmation({
    refreshed,
    title: `兌換 ${reward.rewardName}`,
    terms: [
      reward.couponFaceValue > 0 && `面額 NT$${reward.couponFaceValue}`,
      storeName && `綁定店家：${storeName}`,
      reward.partnerMerchant && `合作店家：${reward.partnerMerchant.name}`,
    ].filter(Boolean).join('\n'),
    pointsBalance,
    pointsRequired: reward.pointsRequired,
    data: rewardConfirmationData(reward.id, revision),
  });
}

export function formatGroomingRedeemSuccessMessage(opts: {
  couponCode: string;
  storeName: string;
  discountAmount: number;
  expiresAt: Date;
  balanceAfter: number;
}) {
  return [
    '🎁 兌換成功',
    '',
    `優惠券編號：${opts.couponCode}`,
    `折抵金額：${opts.discountAmount} 元`,
    `適用店家：${opts.storeName}`,
    `有效期限：${fmtDate(opts.expiresAt)}`,
    `剩餘點數：${opts.balanceAfter} 點`,
    '',
    LINE_COUPON_VERIFY_HINT,
  ].join('\n');
}

export function formatUsedCouponError(c: CouponView) {
  const lines = ['❌ 此優惠券已使用'];
  if (c.redeemedStore) lines.push(`核銷店家：${c.redeemedStore}`);
  if (c.redeemedAt) lines.push(`核銷時間：${format(c.redeemedAt, 'yyyy/MM/dd HH:mm')}`);
  return lines.join('\n');
}
