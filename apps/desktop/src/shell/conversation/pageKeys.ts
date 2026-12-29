/**
 * The keys that page a conversation, pressed in a field of it.
 *
 * The keyboard of a conversation is nearly always in a field, so a key the
 * field has no use for is its page's: Page Up and Page Down turn a page of what
 * is read, Ctrl+Home and Ctrl+End (Command's on the Mac) go to its two ends.
 * What has a use for one keeps it: a draft taller than its field scrolls under
 * its caret until the caret is at that end, and Ctrl+Home and Ctrl+End take the
 * caret to the end of the draft first.
 *
 * Asked by every field a message is written in (`messageKeys.ts`), after the
 * field's own keys.
 */

import { overflows } from "../scrollRoom";
import { regionOf } from "../window/focusAt";
import type { KeyInput } from "../../model/vimKeys";
import { markScrollIntent } from "./followScroll";

/** What is read over a field: a conversation's transcript, a task's page. */
const READ = ".conversation-scroll, .orchestrator-thread";

/** How much of the view a page is: the rest stays in sight, to read on from. */
const PAGE = 0.875;

/** How far an arrow key scrolls: as the browser's own. */
const LINE = 40;

type Key = Pick<
  KeyInput,
  "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey"
>;

type Turn = { readonly up: boolean; readonly whole: boolean };

function turnOf(event: Key): Turn | undefined {
  if (event.altKey || event.shiftKey) return undefined;
  const chord = event.ctrlKey !== event.metaKey;
  const plain = !event.ctrlKey && !event.metaKey;
  switch (event.key) {
    case "PageUp":
    case "PageDown":
      return plain ? { up: event.key === "PageUp", whole: false } : undefined;
    case "Home":
    case "End":
      return chord ? { up: event.key === "Home", whole: true } : undefined;
    default:
      return undefined;
  }
}

/** Whether the field's caret still has somewhere to go that way. */
export function caretKeeps(
  field: Pick<
    HTMLTextAreaElement,
    | "value"
    | "selectionStart"
    | "selectionEnd"
    | "scrollHeight"
    | "clientHeight"
  >,
  { up, whole }: Turn,
): boolean {
  const end = up ? 0 : field.value.length;
  if (field.selectionStart === end && field.selectionEnd === end) return false;
  return whole || overflows(field);
}

/** What is read where `field` is: the scroller it is in, else the one it stands beside in its pane. */
function readFrom(field: Element): HTMLElement | undefined {
  for (let at = field.parentElement; at !== null; at = at.parentElement) {
    if (at.matches(READ)) return at;
    const beside = [...at.querySelectorAll<HTMLElement>(READ)].find(
      (one) => one.clientHeight > 0,
    );
    if (beside !== undefined) return beside;
    if (regionOf(at) === at) return undefined;
  }
  return undefined;
}

/** One line of what is read where `at` is, as an arrow scrolls it. */
export function scrollLine(at: Element, up: boolean): void {
  const read = readFrom(at);
  if (read === undefined) return;
  markScrollIntent(read);
  read.scrollTop += up ? -LINE : LINE;
}

/** Turn the page `event` asks for, pressed in `field`: whether it was that. */
export function turnPage(event: Key, field: HTMLElement): boolean {
  const turn = turnOf(event);
  if (turn === undefined) return false;
  if (field instanceof HTMLTextAreaElement && caretKeeps(field, turn))
    return false;
  const read = readFrom(field);
  if (read === undefined) return false;
  markScrollIntent(read);
  const { scrollTop, scrollHeight, clientHeight } = read;
  const by = Math.round(clientHeight * PAGE);
  read.scrollTop = turn.whole
    ? turn.up
      ? 0
      : scrollHeight
    : scrollTop + (turn.up ? -by : by);
  return true;
}
