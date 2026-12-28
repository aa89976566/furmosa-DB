const CUTOVER_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/;

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    return leap ? 29 : 28;
  }
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

export function parseFinancialLedgerCutover(value: string | undefined): Date {
  const match = value?.match(CUTOVER_RE);
  if (!match) {
    throw new Error('FINANCIAL_LEDGER_CUTOVER_AT 必須是含時區的 ISO 8601 時間');
  }

  const [, yearRaw, monthRaw, dayRaw, hourRaw, minuteRaw, secondRaw, zone] = match;
  if (zone === '-00:00') {
    throw new Error('FINANCIAL_LEDGER_CUTOVER_AT 不可使用未知時區 -00:00');
  }
  const year = Number(yearRaw);
  const month = Number(monthRaw);
  const day = Number(dayRaw);
  const hour = Number(hourRaw);
  const minute = Number(minuteRaw);
  const second = Number(secondRaw);
  const offsetHour = zone === 'Z' ? 0 : Number(zone.slice(1, 3));
  const offsetMinute = zone === 'Z' ? 0 : Number(zone.slice(4, 6));

  if (
    month < 1 || month > 12
    || day < 1 || day > daysInMonth(year, month)
    || hour > 23
    || minute > 59
    || second > 59
    || offsetHour > 23
    || offsetMinute > 59
  ) {
    throw new Error('FINANCIAL_LEDGER_CUTOVER_AT 不是有效的日期時間');
  }

  const timestamp = Date.parse(match[0]);
  if (!Number.isFinite(timestamp)) {
    throw new Error('FINANCIAL_LEDGER_CUTOVER_AT 不是有效的日期時間');
  }
  return new Date(timestamp);
}
