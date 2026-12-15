/**
 * How many rows a scrolling list shows: its height over a row's, as the
 * row is drawn (the one row height, `--row-height`, which this never
 * names a second time). With no row drawn yet there is nothing to page.
 */
export function rowsInSight(list: HTMLElement): number {
  const row = list.querySelector<HTMLElement>("[data-index]");
  const height = row?.getBoundingClientRect().height ?? 0;
  return height > 0 ? list.clientHeight / height : 0;
}
