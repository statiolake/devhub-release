/**
 * Whether a pane has the keys: the one answer every page's cursor is drawn
 * from (`docs/design-language.md`, "The focused pane": other panes are not
 * dimmed, their carets are hollow).
 *
 * A pane has the keys when the window's document has the focus and that
 * focus is inside the pane's element: where a key typed now would go, not
 * where main last said it should go (`keyboard.ts`) nor which window is
 * DevHub's current one. A terminal's cursor (`control.css`) and the
 * Editor's caret (`editor/page/editorWindows.ts`, `editor.css`) both read
 * this, so the two never disagree about the same pane: filled with the
 * keys, a hollow block in the cursor's colour without them.
 */

/** Whether `element` has the keys now. */
export function hasKeys(element: Element): boolean {
  const document = element.ownerDocument;
  return document.hasFocus() && element.contains(document.activeElement);
}

/** The attribute a pane's element carries while it has the keys (`markKeys`). */
export const KEYS_ATTRIBUTE = "data-keys";

/**
 * Hear every move of the keys in `document`: the focus moving in it (to
 * another pane, a command line, a picker) and its window gaining or losing
 * the focus. `heard` reads `hasKeys` for what it draws. Returns the
 * unsubscribing.
 */
export function watchFocus(document: Document, heard: () => void): () => void {
  const window = document.defaultView;
  // While `focusout` runs the focus has not reached where it goes: read
  // once it has.
  const later = () => {
    queueMicrotask(heard);
  };
  document.addEventListener("focusin", heard);
  document.addEventListener("focusout", later);
  window?.addEventListener("focus", heard);
  window?.addEventListener("blur", heard);
  return () => {
    document.removeEventListener("focusin", heard);
    document.removeEventListener("focusout", later);
    window?.removeEventListener("focus", heard);
    window?.removeEventListener("blur", heard);
  };
}

/**
 * Hear `element` gain and lose the keys (`watchFocus`): `changed` is told
 * the answer once now and on every change of it. Returns the unsubscribing.
 */
export function watchKeys(
  element: Element,
  changed: (has: boolean) => void,
): () => void {
  let had = hasKeys(element);
  changed(had);
  return watchFocus(element.ownerDocument, () => {
    const now = hasKeys(element);
    if (now === had) return;
    had = now;
    changed(now);
  });
}

/**
 * Mark `element` with `data-keys` while it has the keys (`watchKeys`), for
 * a stylesheet to draw its cursor from. Returns the unmarking.
 */
export function markKeys(element: Element): () => void {
  const stop = watchKeys(element, (has) => {
    element.toggleAttribute(KEYS_ATTRIBUTE, has);
  });
  return () => {
    stop();
    element.removeAttribute(KEYS_ATTRIBUTE);
  };
}
