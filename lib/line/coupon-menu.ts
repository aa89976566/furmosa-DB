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

const COUPONS_PER_PAGE = 8;

// Bound unusually long display names, keeping the branch suffix and the full coupon code.
function couponStoreLabel(value: string) {
  const chars = Array.from(value);
  return chars.length <= 48 ? value : chars.slice(0, 31).join('') + '…' + chars.slice(-16).join('');
}

function couponRow(c: CouponView) {
  const used = c.status === 'redeemed';
  return {
    type: 'text', size: 'sm', color: WORLD_THEME.jar.ink, wrap: true,
    text: [
      `優惠券編號：${c.couponCode}`,
      `折抵金額：${c.discountAmount} 元`,
      `限用店家：${couponStoreLabel(c.storeName)}（不可跨店）`,
      `有效期限：${fmtDate(c.expiresAt)}`,
      `狀態：${formatCouponStatus(c.status)}`,
      used && c.redeemedAt && `使用時間：${format(c.redeemedAt, 'yyyy/MM/dd HH:mm')}`,
      used && c.redeemedStore && `使用店家：${couponStoreLabel(c.redeemedStore)}`,
    ].filter(Boolean).join('\n'),
  };
}

function couponPageButton(label: string, page: number) {
  return {
    type: 'button', height: 'sm', style: 'link', color: WORLD_THEME.jar.accent,
    action: { type: 'postback', label, data: `jd=cp_list&page=${page}` },
  };
}

export function buildCouponListMessages(groups: {
  available: CouponView[];
  redeemed: CouponView[];
  expired: CouponView[];
}, requestedPage = 1): LineReplyMessage[] {
  const all = [...groups.available, ...groups.redeemed, ...groups.expired];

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

  const pages = Math.ceil(all.length / COUPONS_PER_PAGE);
  const page = Number.isSafeInteger(requestedPage) ? Math.min(pages, Math.max(1, requestedPage)) : 1;
  const start = (page - 1) * COUPONS_PER_PAGE;
  const visible = all.slice(start, start + COUPONS_PER_PAGE);
  const title = pages > 1 ? `我的折價券｜第 ${page} / ${pages} 頁` : '我的折價券';
  const navigation = [
    ...(page > 1 ? [couponPageButton('上一頁', page - 1)] : []),
    ...(page < pages ? [couponPageButton('下一頁', page + 1)] : []),
  ];
  return [{
    type: 'flex',
    altText: title,
    contents: {
      type: 'bubble',
      body: {
        type: 'box', layout: 'vertical', spacing: 'md',
        contents: [
          { type: 'text', text: title, weight: 'bold', size: 'md', color: WORLD_THEME.jar.ink, wrap: true },
          ...visible.flatMap((coupon, index) => [
            ...(index ? [{ type: 'separator', color: WORLD_THEME.jar.rule }] : []),
            couponRow(coupon),
          ]),
          ...(visible.some(c => c.status === 'available') ? [{
            type: 'text', text: '結帳時請出示未使用的券，店員確認後即可折抵。每張券限用一次。',
            size: 'xs', color: WORLD_THEME.jar.muted, wrap: true,
          }] : []),
        ],
      },
      ...(navigation.length ? { footer: { type: 'box', layout: 'horizontal', contents: navigation } } : {}),
    },
  }];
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
