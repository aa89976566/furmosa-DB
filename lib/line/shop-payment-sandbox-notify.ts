import { createHash } from 'node:crypto';
import { isLineShopEcpaySandbox } from '@/lib/payments/ecpay/config';

const LINE_API = 'https://api.line.me/v2/bot';
const PAYMENT_TEST_ACCOUNT = '@333huqke';

function receiptRetryKey(orderNumber: string): string {
  const bytes = createHash('sha256').update('furmosa-payment-sandbox:' + orderNumber).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

export async function pushSandboxPaymentReceipt(orderNumber: string, text: string): Promise<void> {
  const token = process.env.LINE_SANDBOX_CHANNEL_ACCESS_TOKEN?.trim();
  const recipient = process.env.LINE_SANDBOX_TEST_RECIPIENT_ID?.trim();
  if (!isLineShopEcpaySandbox() || !/^LINE-SANDBOX-[0-9A-F]{8}$/.test(orderNumber) ||
      !token || !recipient || !/^U[a-f0-9]{32}$/i.test(recipient)) {
    throw new Error('LINE 沙盒通知尚未設定');
  }

  const authorization = { Authorization: 'Bearer ' + token };
  const bot = await fetch(LINE_API + '/info', {
    headers: authorization, redirect: 'error', signal: AbortSignal.timeout(6000),
  });
  if (!bot.ok || (await bot.json()).basicId !== PAYMENT_TEST_ACCOUNT) {
    throw new Error('LINE 沙盒通知僅允許付款測試頻道');
  }

  const result = await fetch(LINE_API + '/message/push', {
    method: 'POST',
    headers: {
      ...authorization,
      'Content-Type': 'application/json',
      'X-Line-Retry-Key': receiptRetryKey(orderNumber),
    },
    body: JSON.stringify({ to: recipient, messages: [{ type: 'text', text: '【付款測試】' + text }] }),
    redirect: 'error',
    signal: AbortSignal.timeout(6000),
  });
  if (!result.ok && !(result.status === 409 && result.headers.has('x-line-accepted-request-id'))) {
    throw new Error('LINE 沙盒通知發送失敗 (' + result.status + ')');
  }
}
