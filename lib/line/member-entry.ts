import { unavailableBoundStore } from '@/lib/line/bound-preorder';
import { buildJarLiffCtaMessages } from '@/lib/line/comic-menu';
import {
  buildEnterCodePromptMessages, buildJarStartMessages, buildMemberHubMessages,
  buildPointsCouponsMessages, buildRegisterGateMessages,
} from '@/lib/line/flex-hubs';
import { getLiffUrlIfConfigured } from '@/lib/line/liff-config';
import type { RegisterResumeAfter } from '@/lib/line/chat-session';
import { readLinePointsCard, type LineMemberContext } from '@/lib/line/member-context';
import { memberLinkPrompt } from '@/lib/line/member-link';
import type { LineReplyMessage } from '@/lib/line/reply';

const RETRY_TEXT: Record<RegisterResumeAfter, string> = {
  profile: '會員中心', enter_code: '輸入序號', refill: '我要換罐', savings: '點數折價券',
};

/** 舊按鈕只有 next=enter。只保留四個目的地，絕不續送上次的序號或兌換指令。 */
export function registerDestination(next?: string | null): RegisterResumeAfter {
  if (next === 'enter' || next === 'enter_code') return 'enter_code';
  return next === 'refill' || next === 'savings' ? next : 'profile';
}

export function memberReadRetry(intent: RegisterResumeAfter): LineReplyMessage[] {
  const text = RETRY_TEXT[intent];
  return [{
    type: 'text', text: `暫時無法查詢會員資料，請稍後再點「${text}」。`,
    quickReply: { items: [{ type: 'action', action: { type: 'message', label: '重新查詢', text } }] },
  }];
}

function storeHelp(text: string): LineReplyMessage[] {
  return [{ type: 'text', text, quickReply: { items: [
    { type: 'action', action: { type: 'postback', data: 'jd=shop_support', label: '聯繫客服' } },
  ] } }];
}

export function storeReferenceHelp() {
  return storeHelp('原店資料需要核對，請聯絡匠寵協助確認。原有點數和紀錄都會保留。');
}

/** 讀取顧客原店，不以新註冊名單決定舊訂單、點數或折價券的權利。 */
export async function refillStoreNotice(customer: NonNullable<LineMemberContext['customer']>) {
  if (await unavailableBoundStore(customer)) {
    return storeHelp('原綁定店家目前無法提供換罐預購，請聯絡匠寵協助更換合作店家。');
  }
  return null;
}

export function registrationGate(member: LineMemberContext, intent: RegisterResumeAfter) {
  if (!member.customer || member.state === 'member_missing_store') {
    return buildRegisterGateMessages(undefined, {
      mode: member.customer ? 'complete_store' : 'register',
      returnIntent: intent, reason: intent,
    });
  }
  if (member.state === 'member_store_reference' && intent === 'enter_code') return storeReferenceHelp();
  return null;
}

/** 客服在原流程核對會員。本入口只重查當前 LINE，不能用聊天內容代為綁定。 */
export async function membershipHelpMessages(
  lineUserId: string,
  action: 'fm_bind' | 'fm_bind_check' | 'fm_pickup',
  intent: RegisterResumeAfter,
): Promise<LineReplyMessage[]> {
  const snapshot = await readLinePointsCard(lineUserId).catch(() => null);
  if (!snapshot) {
    if (action !== 'fm_pickup') return memberLinkPrompt(intent, action, true);
    return [{
      type: 'text', text: '暫時無法查詢取貨店家，請稍後再試。',
      quickReply: { items: [{ type: 'action', action: {
        type: 'postback', label: '重新查詢', data: 'jd=fm_pickup&next=' + intent,
      } }] },
    }];
  }
  const { member } = snapshot;
  if (action === 'fm_pickup') {
    if (member.state === 'member_store_reference') return storeReferenceHelp();
    if (member.state === 'member_ready') {
      return [{ type: 'text', text: '已有取貨店家' + (member.storeName ? '「' + member.storeName + '」' : '') +
        '。如需更換，請聯絡原店或匠寵協助。可以直接在這裡留言。' }];
    }
    return memberEntryMessages(member, intent, { points: snapshot });
  }
  if (member.state === 'guest') return memberLinkPrompt(intent, action);
  return [
    { type: 'text', text: '這個 LINE 已連結既有會員。會員資料沒有變更。' },
    ...await memberEntryMessages(member, intent, { points: snapshot }),
  ];
}

/** 簽章驗證後的訊息、舊按鈕與聊天註冊成功後都回到同一份唯讀內容。 */
export async function memberEntryMessages(
  member: LineMemberContext,
  intent: RegisterResumeAfter,
  options: { compactRefill?: boolean; points?: Awaited<ReturnType<typeof readLinePointsCard>> } = {},
): Promise<LineReplyMessage[]> {
  const gate = registrationGate(member, intent);
  if (gate) {
    if (intent === 'profile' && !member.customer) {
      gate[gate.length - 1].quickReply = { items: [
        { type: 'action', action: { type: 'message', label: '我的訂單', text: '我的訂單' } },
        { type: 'action', action: { type: 'message', label: '申請合作', text: '申請合作' } },
      ] };
    }
    return gate;
  }
  const customer = member.customer;
  if (!customer) return memberReadRetry(intent);
  if (intent === 'enter_code') return buildEnterCodePromptMessages();
  try {
    if (intent === 'refill') {
      const notice = await refillStoreNotice(customer);
      if (notice) return notice;
      if (member.state === 'member_store_reference') return storeReferenceHelp();
      if (options.compactRefill) return buildJarLiffCtaMessages();
      return buildJarStartMessages({
        registered: true, customerName: customer.name, refillLiffUrl: getLiffUrlIfConfigured('refill'),
      });
    }
    const stats = options.points ?? await readLinePointsCard(member.lineUserId);
    const current = stats.member;
    if (!current.customer || current.customer.id !== customer.id || current.lineUserId !== member.lineUserId) {
      return memberReadRetry(intent);
    }
    const refreshedGate = registrationGate(current, intent);
    if (refreshedGate) return refreshedGate;
    const snapshot = {
      customerName: current.customer.name, customerCode: current.customer.customerId,
      storeId: current.storeId, storeName: current.storeName, petName: current.customer.petName,
      pointsBalance: stats.storePointsBalance, totalPointsBalance: stats.pointsBalance,
      jarsDeposited: stats.jarsDeposited,
      availableCouponCount: stats.availableCouponCount, pendingPreorderCount: stats.pendingPreorderCount,
    };
    if (intent === 'savings') return buildPointsCouponsMessages(snapshot);
    const messages = buildMemberHubMessages(snapshot, {
      refillLiffUrl: current.state === 'member_store_reference' ? null : getLiffUrlIfConfigured('refill'),
    });
    messages[messages.length - 1].quickReply = { items: [
      { type: 'action', action: { type: 'message', label: '我的訂單', text: '我的訂單' } },
      { type: 'action', action: { type: 'message', label: '申請合作', text: '申請合作' } },
    ] };
    return messages;
  } catch {
    return memberReadRetry(intent);
  }
}
