import type { OrderSetup } from './vendor-order-guide';

type QuestionItem = OrderSetup & { id: string; name: string };
type Terms = Pick<OrderSetup, 'rule' | 'mode'>;
export function termGaps(p: Terms, includeMinimum = true) {
  if (p.mode === 'make') return [];
  return [
    !p.rule && '進貨單位',
    includeMinimum && !p.rule?.minimum && '最低叫貨量',
    !p.rule?.step && '每次加訂量',
  ].filter((field): field is string => Boolean(field));
}

export function needsReview(p: Terms) {
  return p.mode === 'unknown' || termGaps(p).length > 0;
}

// An unset internal minimum is editable, but asking about it requires an explicit choice.
export function inquiryFields(p: Terms, askMinimum: boolean) {
  const fields = termGaps(p, askMinimum);
  if (p.mode === 'unknown') fields.push('寄給匠寵或可直接寄給客人');
  return fields;
}

// Only use this vendor's current, unchecked products. No costs, stock levels, order
// quantities, customer details, links or internal SKUs are copied to the supplier.
export function termsInquiry(products: QuestionItem[], selected: string[], askMinimum = false) {
  if (!selected.length) return { text: '', error: '' };
  const ids = new Set(selected);
  const rows = products.filter(p => ids.has(p.id));
  const reject = (error: string) => ({ text: '', error });
  if (rows.length !== ids.size || rows.some(p => !needsReview(p))) return reject('商品設定已更新，請重新勾選。');
  if (rows.length > 20) return reject('一次最多詢問 20 項，請分批選擇。');
  const questions = rows.map(p => inquiryFields(p, askMinimum));
  if (questions.some(fields => !fields.length)) return reject('有品項只缺最低叫貨量，可直接設定或勾選「一併詢問最低叫貨量」。');
  if (new Set(rows.map(p => p.channel.kind)).size > 1 ||
      new Set(rows.filter(p => p.channel.kind === 'line').map(p => p.channel.url)).size > 1) {
    return reject('叫貨管道或 LINE 窗口不同，請分開詢問。');
  }
  const names = rows.map(p => p.name.replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim());
  if (names.some(n => !n || /https?:\/\/|www\./i.test(n))) return reject('請先核對商品名稱。');
  if (new Set(names.map(n => n.normalize('NFKC').toLowerCase())).size !== rows.length) return reject('有同名商品，請確認品項並分開詢問。');
  const text = [
    '您好，我們是匠寵，想跟您核對以下商品的供貨規格，本次只詢問，不下單。',
    ...questions.map((fields, index) => (index + 1) + '. ' + names[index] + '（' + fields.join('、') + '）'),
    ...(rows.some(p => termGaps(p, askMinimum).length) ? ['麻煩逐款註明數量和單位。'] : []),
    ...(rows.some(p => !p.rule) ? ['若按包或箱供貨，也請告訴我們每包重量或每箱入數。'] : []),
    ...(askMinimum && rows.some(p => !p.rule?.minimum) ? ['需確認最低叫貨量的品項，若可混品達到最低量也請註明。'] : []),
    '若有固定訂貨表或每批寄貨明細，也請提供連結，謝謝！',
  ].join('\n');
  return { text, error: '' };
}
