/** Dashboard action entries only disappear when the source reports an exact zero. */
export type DashboardAction = readonly [tag: string, title: string, count: number | undefined, unit: string, href: string];

export function visibleDashboardActions(primary: readonly DashboardAction[], extra: readonly DashboardAction[], hasStockError: boolean) {
  const relevant = ([, , count]: DashboardAction) => count !== 0;
  const visiblePrimary = primary.filter(relevant);
  const visibleExtra = extra.filter(relevant);
  return {
    primary: visiblePrimary,
    extra: visibleExtra,
    showPanel: visiblePrimary.length > 0 || visibleExtra.length > 0 || hasStockError,
  };
}
