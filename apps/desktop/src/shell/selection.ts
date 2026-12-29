/**
 * Keep the shell from behaving like a document.
 *
 * `user-select: none` alone is not enough: a drag that begins in it can still
 * raise a selection, and the Sidebar's rows and the Activity switcher's labels
 * then highlight as though they were body text. Cancelling
 * `selectstart` leaves focus, clicks, and keyboard navigation untouched —
 * unlike suppressing the pointer events that precede it.
 */

import { platformChord } from "../model/keyPress";
import { typesText } from "./typesText";

/**
 * Everything a person has a reason to copy out of DevHub: what the style
 * sheets of the pages this guards give `user-select: text`, which a drag
 * raises nothing over unless it is here too (`selection.test.ts`).
 */
export const SELECTABLE: readonly string[] = [
  '.mac-empty[data-tone="failure"] p',
  ".toast-summary",
  ".toast-detail",
  ".terminal-surface",
  ".conversation-selectable",
  ".browser-question-url",
  ".browser-question-message",
  ".status-bar-card",
  ".sf-fact",
  ".devhub-editor-float .conversation-markdown",
  ".devhub-editor-float-code",
  ".devhub-extension-page-markdown",
  ".devhub-editor-preview-body",
  ".lsp-trace-bubble",
  ".lsp-trace-system",
  "input",
  "textarea",
  "[contenteditable]",
];

/** True when a selection starting at `target` is one the shell allows. */
export function isSelectable(target: EventTarget | null): boolean {
  const element =
    target instanceof Element
      ? target
      : target instanceof Node
        ? target.parentElement
        : null;
  return element?.closest(SELECTABLE.join()) != null;
}

/**
 * Refuse selections outside the copyable regions. Returns a function that
 * removes the listener again.
 */
export function installSelectionGuard(target: Document): () => void {
  const onSelectStart = (event: Event) => {
    if (isSelectable(event.target)) return;
    event.preventDefault();
  };
  target.addEventListener("selectstart", onSelectStart);
  return () => target.removeEventListener("selectstart", onSelectStart);
}

/**
 * Whether `event` copies the words selected on the page: the platform's own
 * chord for it, or the copy that makes. A field's copy is the field's.
 */
export function copiesWords(event: Event): boolean {
  if (typesText(event.target) || !wordsSelected()) return false;
  return (
    event.type === "copy" ||
    (event instanceof KeyboardEvent &&
      event.type === "keydown" &&
      platformChord(event, "c"))
  );
}

/** Whether words are selected: anywhere, or with an end of them in `element`. */
export function wordsSelected(element?: Element): boolean {
  const selection = document.getSelection();
  return (
    selection !== null &&
    !selection.isCollapsed &&
    (element === undefined ||
      element.contains(selection.anchorNode) ||
      element.contains(selection.focusNode))
  );
}
