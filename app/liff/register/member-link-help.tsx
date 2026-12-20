'use client';

import { MEMBER_LINK_PHRASES } from '@/lib/line/member-link';
import type { MemberEntry } from './member-return';

export function MemberLinkHelp({ intent, retry, disabled }: {
  intent: MemberEntry; retry: () => void; disabled?: boolean;
}) {
  return (
    <details className="rounded-2xl bg-[#eef5ff] px-4 text-[#173f78]">
      <summary className="cursor-pointer py-3 font-bold">連結既有會員</summary>
      <p className="text-sm leading-6">
        已有會員不用重新註冊。請回原本的匠寵 LINE 私訊傳送「{MEMBER_LINK_PHRASES[intent]}」，
        等客服核對後，再從這裡或對話中繼續。請勿提供密碼或驗證碼。
      </p>
      <button type="button" className="min-h-12 w-full font-bold underline" disabled={disabled} onClick={retry}>
        客服確認後重新查詢
      </button>
    </details>
  );
}
