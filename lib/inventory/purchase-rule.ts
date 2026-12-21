/** Minimum and increments are vendor order units, independent of the sales tier. */
export type PurchaseRule = {
  unit: string;
  minimum: number | null;
  step: number | null;
  packGrams: number | null;
  contents?: { unit: string; quantity: number };
};

export const purchaseUnits = ['g', '包', '袋', '箱', '盒', '瓶', '罐', '件', '個', '支', '隻', '片', '條', '組'];
const maxAmount = 2_147_483_647;
const validAmount = (n: number) => Number.isSafeInteger(n) && n > 0 && n <= maxAmount;

function validate(rule: PurchaseRule) {
  if (!purchaseUnits.includes(rule.unit)) throw new Error('請選擇進貨單位');
  for (const n of [rule.minimum, rule.step, rule.packGrams]) {
    if (n !== null && !validAmount(n)) throw new Error('進貨數量或重量須為正整數且不可超過 2,147,483,647');
  }
  if (rule.unit === 'g' && rule.packGrams !== null) throw new Error('按克進貨時不需填寫每單位克數');
  const { contents } = rule;
  if (contents && (rule.packGrams !== null || rule.unit === 'g' || !purchaseUnits.includes(contents.unit)
    || contents.unit === 'g' || contents.unit === rule.unit || !validAmount(contents.quantity))) {
    throw new Error('請確認每個進貨單位的內容數量與單位');
  }
  const conversion = rule.packGrams ?? contents?.quantity ?? 1;
  if (Math.max(rule.minimum ?? 1, rule.step ?? 1) * conversion > maxAmount) {
    throw new Error('換算後的進貨數量超出範圍');
  }
}

export function parsePurchaseRule(form: Pick<FormData, 'get'>): PurchaseRule | null {
  function field(key: string) {
    const value = form.get(key) ?? '';
    if (typeof value !== 'string') throw new Error('請確認進貨設定');
    return value.trim();
  }
  function amount(key: string, label: string) {
    const text = field(key);
    if (!text) return null;
    if (!/^\d+$/.test(text) || !validAmount(Number(text))) throw new Error(label + '須為 1 至 2,147,483,647 的整數');
    return Number(text);
  }
  const rule: PurchaseRule = {
    unit: field('purchaseUnit'),
    minimum: amount('purchaseMinimum', '最低叫貨量'),
    step: amount('purchaseStep', '加訂級距'),
    packGrams: amount('purchasePackGrams', '每單位克數'),
  };
  const inner = field('purchaseContentUnit');
  const count = amount('purchaseContentQuantity', '每單位數量');
  if (inner === 'g' && rule.packGrams === null) throw new Error('請填寫每單位克數');
  if ((inner && inner !== 'g') || count !== null) {
    if (!inner || !count) throw new Error('請填寫換算單位與每單位數量');
    rule.contents = { unit: inner, quantity: count };
  }
  if (rule.contents && !rule.unit) throw new Error('請選擇進貨單位');
  if (!rule.unit && !rule.minimum && !rule.step && !rule.packGrams) return null;
  validate(rule);
  return rule;
}

// One dedicated line, with "-" for an unknown amount. Never treat an old or
// conflicting format as a blank value during an edit.
const ruleLine = /^[ \t]*\[HQ進貨\].*$/gm;
function decode(line: string): PurchaseRule {
  // The optional pair extends the original four fields only for counted contents.
  const match = /^\[HQ進貨\] (\S+) (\d+|-) (\d+|-) (\d+|-)(?: (\S+) (\d+))?$/.exec(line.trim());
  if (!match) throw new Error('請核對原進貨設定');
  const number = (s: string) => s === '-' ? null : Number(s);
  const rule: PurchaseRule = { unit: match[1], minimum: number(match[2]), step: number(match[3]), packGrams: number(match[4]) };
  if (match[5]) rule.contents = { unit: match[5], quantity: Number(match[6]) };
  validate(rule);
  return rule;
}

export function readPurchaseRule(notes?: string | null): PurchaseRule | null {
  const lines = notes?.match(ruleLine);
  if (lines?.length !== 1) return null;
  try { return decode(lines[0]); } catch { return null; }
}

export function withPurchaseRule(notes: string | null, rule: PurchaseRule | null): string {
  const original = notes ?? '';
  const lines = original.match(ruleLine);
  if (lines && !readPurchaseRule(original)) throw new Error('原有進貨設定重複或格式異常，請先核對');
  if (!rule) return original.replace(/^[ \t]*\[HQ進貨\].*(?:\r\n|[\r\n])?/m, '');
  validate(rule);
  const fields = ['[HQ進貨]', rule.unit, rule.minimum ?? '-', rule.step ?? '-', rule.packGrams ?? '-'];
  if (rule.contents) fields.push(rule.contents.unit, rule.contents.quantity);
  const line = fields.join(' ');
  if (lines) return original.replace(ruleLine, line);
  return original ? line + (original.includes('\r\n') ? '\r\n' : '\n') + original : line;
}

const display = (amount: number, unit: string) => amount.toLocaleString('zh-TW') + ' ' + (unit === 'g' ? '克' : unit);

export function purchaseGapUnit(rule: PurchaseRule) {
  return rule.packGrams ? 'g' : rule.contents?.unit ?? rule.unit;
}

export function describePurchaseRule(rule: PurchaseRule): string {
  const { unit, minimum, step } = rule;
  const conversion = rule.packGrams ?? rule.contents?.quantity;
  return [
    conversion ? '每' + unit + ' ' + display(conversion, purchaseGapUnit(rule)) : '按' + (unit === 'g' ? '克' : unit) + '進貨',
    minimum && '最低 ' + display(minimum, unit),
    step && '每次加訂 ' + display(step, unit),
  ].filter(Boolean).join(' · ');
}

// The gap and the surplus share a unit. Minimum and step always count supplier units.
export function estimatePurchaseGap(rule: PurchaseRule, gap: number, gapUnit: string) {
  const unknown = (message: string) => ({ quantity: null, surplus: null, message });
  try { validate(rule); } catch { return unknown('請先確認進貨設定'); }
  if (gapUnit !== purchaseGapUnit(rule)) return unknown('請先確認缺口單位與進貨換算');
  if (gap === 0) return { quantity: 0, surplus: 0, message: '目前無缺口，無需叫貨' };
  if (!validAmount(gap)) return unknown('請輸入 0 至 2,147,483,647 的整數');
  const { unit, minimum, step } = rule;
  const conversion = rule.packGrams ?? rule.contents?.quantity ?? 1;
  const needed = Math.ceil(gap / conversion);
  const start = minimum ?? 0;
  if (needed > start && step === null) {
    return unknown(minimum ? '超過最低叫貨量，請先確認加訂級距' : '請先確認最低叫貨量及加訂級距');
  }
  // With no stated minimum, order in multiples of the configured step.
  const quantity = step ? start + Math.ceil(Math.max(0, needed - start) / step) * step : start;
  const total = quantity * conversion;
  if (!validAmount(total)) return unknown('進貨數量超出範圍，請人工核對');
  const surplus = total - gap;
  const converted = unit === gapUnit ? '' : '（共 ' + display(total, gapUnit) + '）';
  return { quantity, surplus,
    message: '最低可訂 ' + display(quantity, unit) + converted + '，預計剩餘 ' + display(surplus, gapUnit) };
}

// Existing callers supply grams. Never interpret these as units or cases.
export function purchaseEstimate(rule: PurchaseRule, shortageGrams: number) {
  const { quantity, surplus, message } = estimatePurchaseGap(rule, shortageGrams, 'g');
  return { quantity, surplusGrams: surplus, message };
}
