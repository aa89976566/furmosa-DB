import { prisma } from '@/lib/prisma';
import { refillRewardOption } from '@/lib/coupons/store-discount';

export type LineRewardOption = {
  index: number;
  id: string;
  rewardCode: string;
  rewardName: string;
  pointsRequired: number;
  rewardType: string;
  couponFaceValue: number;
  updatedAt: Date;
  partnerMerchantId: string | null;
  partnerMerchant: { name: string } | null;
};

/** 文字版兌換說明（無 Flex 時） */
export function formatLineRewardLabel(r: Pick<LineRewardOption, 'rewardName' | 'pointsRequired'>): string {
  return `${r.rewardName}（${r.pointsRequired} 點）`;
}

/** Flex 按鈕標籤：直接顯示品相＋點數（LINE 上限 40 字） */
export function formatRedeemButtonLabel(
  r: Pick<LineRewardOption, 'rewardName' | 'pointsRequired'>,
): string {
  const label = `${r.rewardName.trim()}（${r.pointsRequired}點）`;
  if (label.length <= 40) return label;
  return `${r.rewardName.trim().slice(0, 24)}…（${r.pointsRequired}點）`;
}

export async function listActiveRewardsForLine(): Promise<LineRewardOption[]> {
  const now = new Date();
  const rows = await prisma.rewardCatalog.findMany({
    where: {
      activeStatus: 'active',
      OR: [{ startAt: null }, { startAt: { lte: now } }],
      AND: [{ OR: [{ endAt: null }, { endAt: { gte: now } }] }],
    },
    orderBy: [{ sortOrder: 'asc' }, { rewardCode: 'asc' }],
    select: {
      id: true,
      rewardCode: true,
      rewardName: true,
      rewardType: true,
      couponFaceValue: true,
      updatedAt: true,
      partnerMerchantId: true,
      partnerMerchant: { select: { name: true } },
      pointsRequired: true,
    },
  });

  return rows.map((row, i) => ({
    index: i + 1,
    ...refillRewardOption(row),
  }));
}

export function formatRewardMenuText(
  rewards: LineRewardOption[],
  balance?: number,
): string {
  if (rewards.length === 0) {
    return '目前沒有可兌換的獎勵，請稍後再試或聯絡客服。';
  }

  const header =
    balance !== undefined
      ? `【可兌換獎勵】目前點數：${balance} 點\n`
      : '【可兌換獎勵】\n';

  const lines = rewards.map((r) => `${r.index}. ${formatLineRewardLabel(r)}`);

  const redeemHint =
    rewards.length === 1
      ? '傳「兌換 1」查看內容，確認後才扣點。'
      : `依編號傳「兌換 1」或「兌換 2」查看內容，確認後才扣點。`;

  return `${header}${lines.join('\n')}\n\n${redeemHint}`;
}

export async function resolveRewardFromLineInput(
  input: string,
  rewards?: LineRewardOption[],
): Promise<LineRewardOption | null> {
  const list = rewards ?? (await listActiveRewardsForLine());
  const trimmed = input.trim();

  const index = parseInt(trimmed, 10);
  if (/^\d+$/.test(trimmed)) {
    return list.find((r) => r.index === index) ?? null;
  }

  const byCode = list.find(
    (r) => r.rewardCode.toLowerCase() === trimmed.toLowerCase(),
  );
  return byCode ?? null;
}
