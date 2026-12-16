import { prisma } from '@/lib/prisma';
import { REFILL_REWARD_POINTS, REFILL_STORE_COUPON_DISCOUNT } from '@/lib/coupons/constants';

export type LineRewardOption = {
  index: number;
  id: string;
  rewardCode: string;
  rewardName: string;
  isStoreCoupon?: boolean;
  pointsRequired: number;
};

type RewardLabel = Pick<LineRewardOption, 'rewardName' | 'pointsRequired' | 'isStoreCoupon'>;

export function rewardDisplayName(r: RewardLabel): string {
  const name = r.rewardName.trim();
  return !r.isStoreCoupon && /^免費\s*50\s*g$/iu.test(name) ? '50g 贈品' : name;
}

/** 窄螢幕先顯示點數，店家限制另列。 */
export function formatLineRewardLabel(r: RewardLabel): string {
  const name = rewardDisplayName(r);
  return r.isStoreCoupon ? `${r.pointsRequired} 點換 ${name}` : `${r.pointsRequired} 點｜${name}`;
}

export function formatRedeemButtonLabel(r: RewardLabel): string {
  const label = formatLineRewardLabel(r);
  if (label.length <= 40) return label;
  return `${label.slice(0, 39)}…`;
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
      pointsRequired: true,
    },
  });

  return rows.map((row, i) => {
    const isStoreCoupon = row.rewardType === 'grooming_coupon' && row.pointsRequired === REFILL_REWARD_POINTS;
    return {
      index: i + 1,
      id: row.id,
      rewardCode: row.rewardCode,
      isStoreCoupon,
      rewardName: isStoreCoupon ? `NT$${REFILL_STORE_COUPON_DISCOUNT} 店家折價券` : row.rewardName,
      pointsRequired: row.pointsRequired,
    };
  });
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

  const lines = rewards.map((r) => `${r.index}. ${formatLineRewardLabel(r)}${r.isStoreCoupon ? '（限綁定店家）' : ''}`);

  const redeemHint =
    rewards.length === 1
      ? '兌換請傳：兌換 1'
      : `兌換請傳：對照上方編號，例如「兌換 1」「兌換 2」（共 ${rewards.length} 項）`;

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
