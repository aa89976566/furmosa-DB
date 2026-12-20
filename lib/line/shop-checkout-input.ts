export function normalizeCheckoutText(text: string) {
  return text.normalize('NFKC').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
}

export function checkoutConversationIntent(raw: string) {
  const text = normalizeCheckoutText(raw).replace(/[。！!？?～~]+$/, '');
  if (/^(?:回到?|返回|查看|我的)?購物車$/.test(text)) return 'cart';
  if (/^取消(?:本次)?結帳$/.test(text)) return 'cancel';
  if (/^(?:修改收件資料|改姓名|改手機|改取貨資料|返回訂單確認|確認下單|取消訂單)$/.test(text)) return 'order_action';
  if (/^(?:結帳|我要結帳|我想結帳|繼續結帳|恢復結帳|查看付款資訊|重試轉帳)$/.test(text)) return 'resume';
  if (/^(?:先暫停|暫停(?:結帳)?|(?:好的?[，, ]*)?(?:我)?(?:想)?(?:先|再|去)?(?:逛逛|逛官網|逛一下|去官網|看看|看官網|繼續逛|晚點再買|先不買))$/.test(text)) return 'pause';
  if (/^(?:人工客服|真人客服|找客服|轉人工|客服|請客服協助)$/.test(text)) return 'support';
  if (/(?:什[麼麽]時候|幾天|多久|幾點|哪天|何時|時間).{0,8}(?:到貨|送到|會到|出貨|寄出|可以(?:拿到|取貨|收到))|(?:到貨|出貨|寄出|取貨).{0,6}(?:時間|多久|幾天|何時)/.test(text)) return 'delivery';
  if (/^(?:好|好的|收到|了解|沒問題|謝謝|ok)$/i.test(text)) return 'ack';
  return null;
}

export function readCheckoutName(raw: string) {
  const text = normalizeCheckoutText(raw).replace(/^(?:收件人(?:姓名)?|姓名|名字)[：: ]+/, '').trim();
  if (checkoutConversationIntent(text) || /請問|想問|什[麼麽]|怎麼|可以嗎|想知道|不用了|先不要|^(?:我|那我|我們|你們|請幫|想了解|問一下|不好意思|哈囉|你好|您好)/.test(text)) return null;
  if (text.length < 2 || text.length > 40 || !/^[\p{L}\p{M}]+(?:[ .·・'’\-][\p{L}\p{M}]+)*$/u.test(text)) return null;
  return text;
}

export function readCheckoutPhone(raw: string) {
  const text = normalizeCheckoutText(raw)
    .replace(/^(?:收件人手機|手機(?:號碼)?|電話)[：: ]+/, '')
    .replace(/[\s()-]/g, '')
    .replace(/^\+886(?=9)/, '0');
  return /^09\d{8}$/.test(text) ? text : null;
}

export function readCheckoutContact(raw: string) {
  const parts = normalizeCheckoutText(raw).split(/\s*\n\s*|\s*[,，、]\s*|\s+(?=(?:手機|電話|09|\+886))/);
  if (parts.length !== 2) return null;
  const [first, second] = parts;
  const name = readCheckoutName(first) ?? readCheckoutName(second);
  const phone = readCheckoutPhone(first) ?? readCheckoutPhone(second);
  return name && phone ? { name, phone } : null;
}

export function readCheckoutStore(raw: string) {
  const text = normalizeCheckoutText(raw);
  const match = /^(?:7(?:-ELEVEN|-11|11)\s*)?([\p{L}\p{N}·・ ]{2,24}?門市)\s*[-+，,：: ]*\s*(?:[(（]\s*)?(?:店號\s*[:：]?\s*)?(\d{6})(?:\s*[)）])?$/iu.exec(text);
  return match ? { name: match[1].trim(), id: match[2] } : null;
}

export function readCheckout711Details(raw: string) {
  const lines = normalizeCheckoutText(raw).split(/\n+/).map(line => line.trim()).filter(Boolean);
  if (lines.length !== 4) return null;
  const nameLine = lines.find(line => /^收件人(?:姓名)?\s*:/.test(line));
  const phoneLine = lines.find(line => /^(?:手機(?:號碼)?|收件人手機|電話)\s*:/.test(line));
  const storeName = lines.map(line => /^(?:7(?:-ELEVEN|-11|11)\s*)?門市名稱\s*:\s*(.+)$/i.exec(line)?.[1]).find(Boolean);
  const storeId = lines.map(line => /^(?:7(?:-ELEVEN|-11|11)\s*)?(?:門市)?店號\s*:\s*(\d{6})$/i.exec(line)?.[1]).find(Boolean);
  const name = nameLine && readCheckoutName(nameLine);
  const phone = phoneLine && readCheckoutPhone(phoneLine);
  const store = storeName && storeId
    ? readCheckoutStore(`${storeName.endsWith('門市') ? storeName : storeName + '門市'} ${storeId}`)
    : null;
  return name && phone && store ? { recipientName: name, phone, addressOrStore: store.name, storeId: store.id } : null;
}

export function looksLikeCheckoutField(step: string, text: string) {
  switch (step) {
    case 'ASK_NAME':
      return /^(?:收件人(?:姓名)?|姓名|名字)[：: ]/.test(text);
    case 'ASK_PHONE':
      return /^(?:收件人手機|手機|電話)|^[+\d][\d\s()+-]+$/.test(text);
    case 'ASK_DESTINATION':
      return /門市|店號|超商|7-?(?:11|ELEVEN)|[縣市].*(?:[路街]|\d+號)/i.test(text);
    case 'ASK_LAST5':
      return /^\d+$|^(?:帳號)?末[\s5五]/.test(text);
    default:
      return false;
  }
}
