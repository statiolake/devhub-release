/**
 * Where the focus is, or a key was pressed, asked one way: nowhere, still in
 * the same thing, in which region; and given back to what had it. Which
 * region it goes to is `keyboard.ts`'s.
 */

/** Nothing has the keys: `at` (the active element, a key's target) is the page's ground. */
export function isNowhere(
  at: EventTarget | null,
): at is null | HTMLBodyElement | HTMLHtmlElement {
  return at === null || at === document.body || at === document.documentElement;
}

/** Whether `target`, an event's, is in `container`, itself included. */
export function isWithin(
  container: Element | null | undefined,
  target: EventTarget | null,
): target is Node {
  return target instanceof Node && container?.contains(target) === true;
}

/** Whether the focus is where `pane` may move it: inside it, or nowhere. */
export function focusIsOurs(pane: HTMLElement | null): boolean {
  const active = document.activeElement;
  return pane !== null && (isNowhere(active) || pane.contains(active));
}

/** The focus an event says moves is in `container` on its other side too: it did not leave, or come. */
export function staysIn(
  container: Element | null,
  event: { readonly relatedTarget: EventTarget | null },
): boolean {
  return isWithin(container, event.relatedTarget);
}

/** The region of the window `element` is in, itself included (`registerRegion`). */
export function regionOf(element: Element): HTMLElement | null {
  return element.closest<HTMLElement>("[data-region-key]");
}

/** The key of the region `element` itself is (`regionKey`), if it is one. */
export function keyOfRegion(
  element: EventTarget | null | undefined,
): string | undefined {
  return element instanceof HTMLElement
    ? element.dataset["regionKey"]
    : undefined;
}

/** Gives the keys back to what has them now, if that is still there (else `otherwise`): for what takes them for a while. */
export function keysBack(otherwise?: () => void): () => void {
  const before = document.activeElement;
  return () => {
    if (before instanceof HTMLElement && before.isConnected) before.focus();
    else otherwise?.();
  };
}

/** Whether `element` is off screen, or on its way out: in what is `inert`. */
export function isInert(element: Element): boolean {
  return element.closest("[inert]") !== null;
}

/** Whether `element` may have the keys, where it is drawn: not a disabled one, nor in what is `inert`. */
export function mayHaveKeys(element: Element): boolean {
  return !element.matches(":disabled") && !isInert(element);
}

/** Whether `element` is drawn where it can be seen: not in a place kept behind another. */
export function isSeen(element: Element): boolean {
  return element.checkVisibility({ visibilityProperty: true });
}

/** Whether `element` is in its document and has a box there. */
export function isLaidOut(element: Element): boolean {
  return element.isConnected && element.checkVisibility();
}
