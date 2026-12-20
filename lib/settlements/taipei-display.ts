import { taipeiDateInput } from '@/lib/taipei-date';

/** 台北時區的時：分。固定 h23，午夜是 00:00 而不是 24:00。 */
const TAIPEI_CLOCK = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Taipei',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function toDisplayDate(value: Date | string | null | undefined): Date | null {
  if (value == null || value === '') return null;
  const date = typeof value === 'string' ? new Date(value) : value;
  return Number.isNaN(date.getTime()) ? null : date;
}

/** 會員核銷、POS 與後台結算共用台北日期，避免手機時區改變月份。 */
export function formatTaipeiDate(value: Date | string | null | undefined): string {
  const date = toDisplayDate(value);
  if (!date) return '—';
  return taipeiDateInput(date).replaceAll('-', '/');
}

/** 時間點的台北顯示格式（`YYYY/MM/DD HH:mm`）。時區理由同 `formatTaipeiDate`。 */
export function formatTaipeiDateTime(value: Date | string | null | undefined): string {
  const date = toDisplayDate(value);
  if (!date) return '—';
  return `${taipeiDateInput(date).replaceAll('-', '/')} ${TAIPEI_CLOCK.format(date)}`;
}
