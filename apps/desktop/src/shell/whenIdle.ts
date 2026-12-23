/**
 * Runs `work` when the page has nothing else to do; given `within`, that many
 * milliseconds from now at the latest, idle or not.
 */
export function whenIdle(work: () => void, within?: number): void {
  if (typeof requestIdleCallback === "function")
    requestIdleCallback(
      () => work(),
      within === undefined ? undefined : { timeout: within },
    );
  else setTimeout(work, 50);
}
