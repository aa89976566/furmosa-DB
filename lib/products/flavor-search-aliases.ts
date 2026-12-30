/** 僅擴充已核實的匠寵口味簡稱；保留原字串供精確搜尋。 */
export function expandProductFlavorSearchAliases(value: string): string[] {
  const canonical = value.replace(/牛紫薯/g, '牛肉紫薯').replace(/羊蘋果/g, '羊肉蘋果');
  return canonical === value ? [value] : [value, canonical];
}
