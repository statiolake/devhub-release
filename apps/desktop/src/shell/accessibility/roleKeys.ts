/**
 * The keys of a role, once for a whole document and for every document
 * DevHub draws: what a person expects of a set of choices, a row of tabs or
 * of controls, a menu, a list of options and a tree, said by the elements'
 * ARIA roles and by nothing else. Whoever draws one writes the roles and what
 * a press does (`click`); this moves the focus and presses.
 *
 * | Role | Keys |
 * | --- | --- |
 * | `radiogroup` of `radio` | the arrows choose |
 * | `tablist` of `tab` | ← → choose |
 * | `toolbar` of its controls | ← → move |
 * | `menu` of `menuitem*` | ↑ ↓ move |
 * | `listbox` of `option` | ↑ ↓ move; Return chooses |
 * | `tree` of `treeitem` | ↑ ↓ move over what is shown; → opens, then goes in; ← closes, then goes out; Return presses |
 * | a button with `aria-haspopup="menu"` | ↓ opens it, and goes into the one it names (`aria-controls`) when that left it the focus |
 * | a field with `role="combobox"` and `aria-controls` | ↑ ↓ (Ctrl+N, Ctrl+P) move the list's highlight, Return takes it; the caret stays |
 *
 * Home and End are the ends of each, and each goes round: past the last is
 * the first (`stepTo`). A row of tabs or controls that says
 * `aria-orientation="vertical"` is walked with ↑ ↓. A radio group in a
 * toolbar is its controls: the arrows pass over it, and a press chooses.
 *
 * **Tab stops once.** From outside it lands on the member that is chosen
 * (else the first), and from inside it leaves the set, whatever the
 * members' own `tabindex`. A set that keeps one stop itself (every other
 * member's `tabindex` is -1) is entered there.
 *
 * It holds no state of what it finds: members come and go, and are read when
 * a key is pressed. A set that has keys of its own handles them first
 * (`preventDefault`), and this keeps out; so it does of one that holds the
 * focus itself (`aria-activedescendant`), whose component asks `stepTo`,
 * `treeStep` what a key does. What the person types in a
 * field inside a member is the field's.
 */

import { mayHaveKeys, staysIn } from "../window/focusAt";
import { typesText } from "../typesText";
import {
  chordKey,
  isAlone,
  isChord,
  pressesControl,
} from "../../model/keyPress";
import { isImeComposing } from "../../model/ime";

import { movedTo } from "../../model/picker";

/** Which arrows walk a row: ↑ ↓, ← →, or either. */
type Axis = "vertical" | "horizontal" | "both";

const ARROWS: Readonly<Record<string, readonly [Axis, 1 | -1]>> = {
  ArrowDown: ["vertical", 1],
  ArrowUp: ["vertical", -1],
  ArrowRight: ["horizontal", 1],
  ArrowLeft: ["horizontal", -1],
};

/** What of a pressed key its reader reads: a page's event, or React's. */
export type Pressed = Pick<
  KeyboardEvent,
  "key" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey"
>;

/**
 * Where a key leads from `at` (-1: none is current) among `count` in a row,
 * round and round, Home and End its ends; nothing: not one of its keys, which
 * are pressed alone (⌘← is the browser's, ⌃↑ the system's).
 */
export function stepTo(
  event: Pressed,
  at: number,
  count: number,
  axis: Axis = "vertical",
): number | undefined {
  if (count === 0 || !isAlone(event)) return undefined;
  const { key } = event;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  const [along, by] = ARROWS[key] ?? [];
  if (by === undefined || (axis !== "both" && axis !== along)) return undefined;
  return movedTo(at, count, by);
}

/** The letters that walk a list with Control, as a shell's line does. */
const LETTERS: Readonly<Record<string, string>> = {
  n: "ArrowDown",
  p: "ArrowUp",
};

/**
 * Where a key leads in the list under an extension's field that keeps the
 * caret: ↑ ↓, and Ctrl+N and Ctrl+P. Home, End and an arrow with Shift are
 * the field's. These are the keys a frame is promised
 * (`docs/extensions.md`): it is the extension's, and holds nothing of the
 * person's bindings, so a list of DevHub's own reads its keys from them
 * instead (`rowKey`, `components/OptionList.tsx`).
 */
function fieldStep(
  event: Pressed & Pick<KeyboardEvent, "code">,
  at: number,
  count: number,
): number | undefined {
  if (event.metaKey || event.altKey || event.shiftKey) return undefined;
  const key = event.ctrlKey ? LETTERS[chordKey(event)] : event.key;
  const [along, by] = ARROWS[key ?? ""] ?? [];
  return along === "vertical" && by !== undefined && count > 0
    ? movedTo(at, count, by)
    : undefined;
}

/** A row of a tree as it is shown, for `treeStep`. */
export interface ShownTreeRow {
  readonly depth: number;
  /** Whether its children are shown; nothing: it has none, or they always are. */
  readonly open: boolean | undefined;
}

/**
 * What a key does in a tree whose shown rows are `rows`, at row `at`: leads
 * to a row, or opens or closes the one it is at. Nothing: not its key.
 */
export function treeStep(
  event: Pressed,
  at: number,
  rows: readonly ShownTreeRow[],
): number | "toggle" | undefined {
  const to = stepTo(event, at, rows.length);
  if (to !== undefined) return to;
  const row = rows[at];
  if (row === undefined || !isAlone(event)) return undefined;
  const { key } = event;
  if (key === "ArrowRight") {
    if (row.open === false) return "toggle";
    return (rows[at + 1]?.depth ?? 0) > row.depth ? at + 1 : at;
  }
  if (key === "ArrowLeft") {
    if (row.open === true) return "toggle";
    let parent = at;
    while (parent >= 0 && rows[parent]!.depth >= row.depth) parent -= 1;
    return parent < 0 ? at : parent;
  }
  return undefined;
}

/** Each set's role, and what its members are. */
export const MEMBERS = {
  radiogroup: '[role="radio"]',
  tablist: '[role="tab"]',
  menu: '[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]',
  listbox: '[role="option"]',
  tree: '[role="treeitem"]',
  toolbar: "button, select, a[href], input",
} as const;

type SetRole = keyof typeof MEMBERS;

const SETS = Object.keys(MEMBERS)
  .map((role) => `[role="${role}"]`)
  .join(", ");

const CHOSEN =
  '[aria-checked="true"], [aria-selected="true"], [data-current], [aria-current]:not([aria-current="false"])';

/** What stands between an element and the set round it: a dialog opened from a set is none of it. */
const EDGES = `${SETS}, [role="dialog"], [role="alertdialog"]`;

/** The set an element is a member of, or is in one of. */
function setOf(element: Element): Element | null {
  const edge = element.closest(EDGES);
  if (edge === null || !edge.matches(SETS)) return null;
  const round =
    edge.getAttribute("role") === "radiogroup"
      ? edge.parentElement?.closest(EDGES)
      : undefined;
  return round?.getAttribute("role") === "toolbar" ? round : edge;
}

function roleOf(set: Element): SetRole {
  return set.getAttribute("role") as SetRole;
}

/** The set's own members that can be reached now, in the document's order. */
function membersOf(set: Element): HTMLElement[] {
  return [...set.querySelectorAll<HTMLElement>(MEMBERS[roleOf(set)])].filter(
    (one) =>
      setOf(one) === set &&
      mayHaveKeys(focusOf(one)) &&
      // A closed branch's children are not shown.
      one.parentElement?.closest('[role="treeitem"][aria-expanded="false"]') ===
        null &&
      // A document with no layout (a test's) draws all it holds.
      (typeof one.checkVisibility !== "function" || one.checkVisibility()),
  );
}

/** The member `element` is, or is in: a tree's row is in its item. */
function memberAt(set: Element, element: Element): HTMLElement | null {
  return element.closest<HTMLElement>(MEMBERS[roleOf(set)]);
}

/**
 * What takes the focus, and a press, for a member: itself. A tree's item holds
 * its branch, so there it is the item's row: the first control of it, or,
 * between its marks, the one that says so (`tabindex`). A control in any
 * other member (a tab's ×) is not the member.
 */
function focusOf(member: HTMLElement): HTMLElement {
  if (
    !member.matches(MEMBERS.tree) ||
    member.tabIndex >= 0 ||
    member.hasAttribute("tabindex")
  )
    return member;
  return (
    member.querySelector<HTMLElement>(
      ":scope > :is(button, a[href], [tabindex])",
    ) ??
    member.querySelector<HTMLElement>(
      ':scope > :not([role="group"]) [tabindex]',
    ) ??
    member
  );
}

function focus(member: HTMLElement): void {
  const target = focusOf(member);
  // A plain element takes the focus only when it says it may.
  if (target.tabIndex < 0 && !target.hasAttribute("tabindex"))
    target.tabIndex = -1;
  target.focus();
}

/** The row of a member: what a press on it presses. */
function press(member: HTMLElement): void {
  const row = focusOf(member);
  if (row !== member) row.click();
  else if (member.getAttribute("role") === "treeitem")
    ((member.firstElementChild as HTMLElement | null) ?? member).click();
  else member.click();
}

function axisOf(set: Element, role: SetRole): Axis {
  if (role === "radiogroup") return "both";
  if (role !== "tablist" && role !== "toolbar") return "vertical";
  return set.getAttribute("aria-orientation") === "vertical"
    ? "vertical"
    : "horizontal";
}

/** A tree's shown members as `treeStep` reads them. */
function treeRows(
  tree: Element,
  members: readonly HTMLElement[],
): ShownTreeRow[] {
  // One whose branches never close says so: → and ← only walk it.
  const closes = !tree.hasAttribute("data-always-open");
  return members.map((one) => {
    let depth = 0;
    for (
      let round = one.parentElement?.closest(MEMBERS.tree);
      round != null && tree.contains(round);
      round = round.parentElement?.closest(MEMBERS.tree)
    )
      depth += 1;
    const open = closes ? one.getAttribute("aria-expanded") : null;
    return { depth, open: open === null ? undefined : open === "true" };
  });
}

/** Moves in `set` from `member` by the key pressed; false: not one of its keys. */
function moved(
  set: Element,
  member: HTMLElement | null,
  event: Pressed,
): boolean {
  const role = roleOf(set);
  const members = membersOf(set);
  const at = member === null ? -1 : members.indexOf(member);
  const to =
    role === "tree"
      ? treeStep(event, at, treeRows(set, members))
      : stepTo(event, at, members.length, axisOf(set, role));
  if (to === undefined) return false;
  if (to === "toggle") {
    press(members[at]!);
    return true;
  }
  const target = members[to]!;
  focus(target);
  if ((role === "radiogroup" || role === "tablist") && target !== member)
    press(target);
  return true;
}

/** The list of a combobox highlights the option `next`; the caret stays in the field. */
function highlight(
  field: HTMLElement,
  members: readonly HTMLElement[],
  next: HTMLElement,
): void {
  for (const one of members) {
    one.setAttribute("aria-selected", String(one === next));
    one.toggleAttribute("data-current", one === next);
  }
  if (next.id !== "") field.setAttribute("aria-activedescendant", next.id);
  next.scrollIntoView({ block: "nearest" });
}

/**
 * Whether the keys that move in a set are `target`'s own. Wider than where
 * text is typed (`typesText`): an arrow moves along a slider, and a field an
 * extension's page draws itself says that it is one by its role alone.
 */
const keepsItsKeys = (target: Element): boolean =>
  typesText(target) ||
  target.matches('input[type="range"], [role="slider"], [role="textbox"]');

const tools = (set: Element): boolean => roleOf(set) === "toolbar";

/** What an element says it opens or fills (`aria-controls`). */
function namedBy(element: Element): Element | null {
  const id = element.getAttribute("aria-controls");
  return id === null ? null : element.ownerDocument.getElementById(id);
}

/** The list a field names, when the field is a combobox. */
function listOf(field: Element): Element | null {
  return field.getAttribute("role") === "combobox" ? namedBy(field) : null;
}

export function installRoleKeys(document: Document): () => void {
  /** The key being handled is Tab: a focus that comes now came by it. */
  let tabbing = false;

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || isImeComposing(event)) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    const plain = !isChord(event);

    const list = listOf(target);
    if (list !== null) {
      const members = membersOf(list);
      const now = members.findIndex((one) => one.matches(CHOSEN));
      const to = fieldStep(event, now, members.length);
      if (to !== undefined) {
        event.preventDefault();
        highlight(target as HTMLElement, members, members[to]!);
      } else if (plain && event.key === "Enter" && !event.repeat) {
        const chosen = members[now];
        if (chosen === undefined) return;
        event.preventDefault();
        press(chosen);
      }
      return;
    }

    const closest = setOf(target);
    // One that holds the focus itself and names the current member
    // (`aria-activedescendant`) moves in it by its own keys.
    const set = closest === target ? null : closest;
    if (event.key === "Tab" && plain) {
      tabbing = true;
      setTimeout(() => {
        tabbing = false;
      }, 0);
      if (set !== null) leaveBy(set);
      return;
    }
    if (!isAlone(event)) return;
    if (set !== null) {
      // Typing in a field inside a member (a rename) is the field's, and a
      // slider's arrows are the slider's; a toolbar's popup gives up ← and →,
      // as its buttons do.
      if (keepsItsKeys(target) || (target.matches("select") && !tools(set)))
        return;
      // So are the keys of a control beside the members (a tab's ×).
      const member = memberAt(set, target);
      if (member !== null && moved(set, member, event)) {
        event.preventDefault();
        return;
      }
    }
    const opener = target.closest<HTMLElement>('button[aria-haspopup="menu"]');
    if (opener !== null && event.key === "ArrowDown") {
      const menu = namedBy(opener);
      if (opener.getAttribute("aria-expanded") !== "true") {
        event.preventDefault();
        if (!event.repeat) opener.click();
      } else if (menu !== null && moved(menu, null, event))
        event.preventDefault();
      return;
    }
    if (set === null) return;
    const member = memberAt(set, target);
    // A member that is no control of its own is pressed as one is.
    if (
      pressesControl(event.key) &&
      member !== null &&
      target === member &&
      !target.matches("button, a[href], summary")
    ) {
      event.preventDefault();
      if (!event.repeat) press(member);
    }
  };

  /**
   * Tab from inside a set: the browser looks for the next stop with every
   * member out of its way, then they are as they were.
   */
  const leaveBy = (set: Element): void => {
    const held: [HTMLElement, string | null][] = [];
    for (const member of membersOf(set)) {
      const stop = focusOf(member);
      if (stop === document.activeElement || stop.tabIndex < 0) continue;
      held.push([stop, stop.getAttribute("tabindex")]);
      stop.tabIndex = -1;
    }
    setTimeout(() => {
      for (const [stop, was] of held)
        if (was === null) stop.removeAttribute("tabindex");
        else stop.setAttribute("tabindex", was);
    }, 0);
  };

  /** Tab into a set lands on the member that is chosen. */
  const onFocusIn = (event: FocusEvent): void => {
    if (!tabbing || !(event.target instanceof Element)) return;
    const set = setOf(event.target);
    if (set === null) return;
    if (staysIn(set, event)) return;
    tabbing = false;
    const members = membersOf(set);
    const member = memberAt(set, event.target);
    if (member === null || !members.includes(member)) return;
    if (members.every((one) => one === member || focusOf(one).tabIndex < 0))
      return;
    const chosen = tools(set)
      ? undefined
      : members.find((one) => one.matches(CHOSEN));
    const home = chosen ?? members[0]!;
    if (home !== member) focus(home);
  };

  document.addEventListener("keydown", onKeyDown);
  document.addEventListener("focusin", onFocusIn);
  return () => {
    document.removeEventListener("keydown", onKeyDown);
    document.removeEventListener("focusin", onFocusIn);
  };
}
