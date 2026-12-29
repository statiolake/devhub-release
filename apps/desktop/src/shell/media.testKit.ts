/** What a page is told of the screen and the person's wishes (`matchMedia`), as a test says them. */

/** `matchMedia` where those of the queries `holds` says hold do, and none changes. */
export function mediaWhere(
  holds: (query: string) => boolean,
): typeof window.matchMedia {
  return (query) =>
    Object.assign(new EventTarget(), {
      matches: holds(query),
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
    });
}
