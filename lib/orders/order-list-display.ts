const pad2 = (value: number) => String(value).padStart(2, '0');

export function formatTaipeiOrderTime(value: Date) {
  const taipei = new Date(value.getTime() + 8 * 60 * 60 * 1000);
  return `${taipei.getUTCFullYear()}/${pad2(taipei.getUTCMonth() + 1)}/${pad2(taipei.getUTCDate())} ${pad2(taipei.getUTCHours())}:${pad2(taipei.getUTCMinutes())}`;
}
