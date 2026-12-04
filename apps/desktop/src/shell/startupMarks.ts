/**
 * A page's stages on the way to its first frame, as `performance` marks
 * (`devhub:<name>`), each once per page, read with `performance.timeOrigin`
 * on the clock main's `startupTrace` lines are on: through a page's DevTools
 * (`performance.getEntriesByType("mark")`), or over CDP when DevHub runs
 * under `test/harness/app.mjs`, which opens a debugging port.
 * A mark is a few microseconds and there are a handful per page.
 */

const marked = new Set<string>();

export function startupMark(name: string): void {
  if (marked.has(name)) return;
  marked.add(name);
  performance.mark(`devhub:${name}`);
}
