/** Most recently touched first. New background panes count as touches too. */
export function planPhonePaneBudget({ recent, openPanes, focused, evictable }: {
  recent: readonly string[];
  openPanes: readonly string[];
  focused: string | null;
  evictable: (id: string) => boolean;
}): { recent: string[]; close: string[] } {
  const arrivals = openPanes.filter(id => !recent.includes(id) && id !== focused).reverse();
  const order = [
    ...(focused && openPanes.includes(focused) ? [focused] : []),
    ...arrivals,
    ...recent.filter(id => openPanes.includes(id) && id !== focused),
  ];
  const close = [...order].reverse()
    .filter(id => id !== focused && evictable(id))
    .slice(0, Math.max(0, openPanes.length - 6));
  return { recent: order, close };
}
