/**
 * Runs `work` when the page has nothing else to do; given `withinMs`, that many
 * milliseconds from now at the latest, idle or not.
 */
export function whenIdle(work: () => void, withinMs?: number): void {
  if (typeof requestIdleCallback === "function")
    requestIdleCallback(
      () => work(),
      withinMs === undefined ? undefined : { timeout: withinMs },
    );
  else setTimeout(work, 50);
}
