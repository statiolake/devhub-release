/**
 * Where the document's focus goes, and what main is told of it.
 *
 * Main decides which region the keyboard belongs to (`keyboardChild`, in
 * `model/windowLayout.ts`) and says it (`onPlaceKeyboard`); this module puts
 * the focus there. Where in the region: the element the person last had
 * there, while it is still there and drawn — what Chromium did for each page
 * when every region was a page of its own — else the region's home, the
 * first drawn element marked `data-focus-home` that is not disabled (a
 * terminal's input, the Agent's composer), else the region itself. A surface that shows a failure
 * or nothing yet in place of its content (`SurfaceState`) has its answer as
 * its home (`data-focus-home="answer"`), ahead of both: what was typed into
 * there takes no key while it stands. So has an extension's page whose
 * current region is a web frame (`data-focus-home="frame"`): the keys the
 * page is given are the frame's.
 *
 * Every move of the focus from one region to another is told to main
 * (`contentFocused`), which reads the keys' surface from it
 * (`main/shell/keySurface.ts`). A browser tab's page is a view of main's
 * over the document (`main/browser/tabViews.ts`): the document asks main to
 * put the keys in it (`BrowserPageHandle.focus`), and main says which page
 * holds them (`browserPageFocused`). Main only follows the document: what
 * the document focuses has the keys (`documentFocused`), read from each
 * `focus()` it makes, since a document without the window's keys gets no
 * `focus` event for it.
 *
 * # One placement acts, the newest
 *
 * Placements come through the document's Model (`model/documentModel.ts`),
 * applied with the arrangement at the frame: two said within a frame (a
 * question closing, then the pane its answer made) are one move, to the
 * second. And a browser page's focus is not the document's to finish: main
 * puts it in the page a moment later, after whatever the document focused
 * since. So the page asked for is held (`askedPage`), and when it takes the
 * focus after the keyboard was placed elsewhere, the focus goes where the
 * keyboard is (`browserPageFocused`): only the newest placement ever holds
 * the keys, in whatever order they land. Nor does a page asked for take them
 * from what the document focused of its own since (its address pressed, the
 * command line opened): the document takes them back (`askOvertaken`).
 *
 * # The bare region holds nothing
 *
 * A region element takes the focus only when nothing of it can (`land`):
 * its home not drawn yet — a pane laid out before its page is, a page
 * whose surface mounts a frame later. The keys typed there reach nothing,
 * so it never counts as the region holding them (`reached`): a region
 * registered or shown, and a home drawn in it (`homeShown`), complete the
 * placement. The home's own surface never decides that it takes the keys
 * (a pane focused in the tree is not where the keyboard is placed): it
 * says it is drawn, and this module, which holds the placement, decides.
 *
 * # A landed placement is checked
 *
 * Landing says main's held keys may go (`keyboardLanded`): the focus was
 * where the placement put it at that moment. Something can take it after
 * (a new pane drawn as placed, its cursor hollow, the keys going
 * elsewhere). So once the focus has settled (`FOCUS_SETTLE_MS`) the placement is
 * checked (`keysHeld`): the focus in the placed region's input, in a
 * document that has the focus. One that does not hold is not placed again
 * behind the person's back: it is said to main (`keyboardChecked`), which
 * logs where the focus was and tells the person, with 「もう一度」. While
 * the window is not focused no key reaches it anyway: the check waits for
 * its focus. A press of the pointer since the landing is the person putting
 * the focus somewhere: the check is theirs no more.
 *
 * # What is opened over a pane has its keys
 *
 * A picker, a dialog, a menu or the command line takes the focus into the
 * float layer (`floats.ts`), and no pane is expected to have the keys while
 * they are there (`inFloat`): a placement checked then has missed nothing.
 * One that keeps the keys until it is answered (`keepsKeys`) keeps them from
 * a placement on the same region too, such as the one main makes each time
 * the window comes to the front; it gives them back itself as it closes.
 *
 * # A modal's keys are on its home
 *
 * Main's sheets and questions are a region too, the modal layer
 * (`ShellDocument.tsx`), and answer to the same rules: what is pressed in one
 * (its title, its ground, a button that is done with) leaves the keys on its
 * home (`pressReleased`), which every modal has (`picker/initialFocus.ts`).
 * Of several, it is the newest one's that is open (`homesOf`): one that is
 * leaving is `inert` and takes no key, and as it goes the one under it has
 * them (`regionShown`).
 */

import { coarsePointer, byFinger } from "../coarsePointer";
import { wordsSelected } from "../selection";
import {
  isInert,
  mayHaveKeys,
  isNowhere,
  keyOfRegion,
  regionOf,
  isLaidOut,
} from "./focusAt";
import { typesText } from "../typesText";
import { Listeners } from "../../model/listeners";
import {
  regionKey,
  browserTabNumber,
  type ChildIdentity,
  showsBrowserTab,
} from "../../model/windowLayout";
import { inCommandLine } from "../../editor/page/lineLayer";
import type { BrowserPageHandle } from "../pageHost/browserPlaces";
import { floatLayer } from "./floats";
import type {
  ContentFocusWire,
  FocusedRegionWire,
  HistoryAskWire,
  KeyboardCheckWire,
  KeyboardPlacementWire,
} from "../../ipc/window";
import type { BrowserTabRef } from "../../ipc/browser";
import type { ShellBridge } from "../../ipc/contract";

interface Registered {
  readonly element: HTMLElement;
  readonly identity: ChildIdentity;
}

/** The modal layer's key. */
const PICKER = regionKey({ kind: "picker" });
const SIDEBAR = regionKey({ kind: "sidebar" });
/** What stands under every region: the window's own chrome. */
const SHELL = regionKey({ kind: "shell" });

const regions = new Map<string, Registered>();
const lastFocused = new Map<string, HTMLElement>();
let placement: KeyboardPlacementWire | undefined;
/** The page the keyboard was last placed on, by key: what a sheet of main's that has the keys now is over. */
let pageKey: string | undefined;
let reported: string | undefined;
/** The region the person was in last, by key: where the focus was on something of it. */
let been: string | undefined;
/** While `land` gives the focus to a region the person comes to from another. */
let arriving = false;
/** While the document itself moves the focus, placing the keyboard. */
let placing = false;
let report: (focus: ContentFocusWire) => void = () => undefined;
/** Tell main the focus is where its placement put it (`keyboardLanded`). */
let landedAt: (sequence: number) => void = () => undefined;
/** Tells main the document took the keys back from a browser page or a frame. */
let tookKeys: () => void = () => undefined;
/** Tell main how a landed placement held (`keyboardChecked`). */
let checked: (check: KeyboardCheckWire) => void = () => undefined;
/** How long after landing the focus has settled, and the check reads it. */
export const FOCUS_SETTLE_MS = 150;
/** The pending check, if any: only the newest placement's runs. */
let pendingCheck: (() => void) | undefined;
/** A check missed, and none has held since: main is told when one does. */
let missing = false;
/**
 * The browser page the document last asked to take the focus, by key, until
 * it has (`browserPageFocused`).
 */
let askedPage: string | undefined;
/** The document put its focus on something of its own since it asked `askedPage`. */
let askOvertaken = false;
/** The browser page that holds the keys, by key, as main last said. */
let focusedPage: string | undefined;
/** The element the document's focus was last put on, as it was heard or done here. */
let holder: Element | undefined;
/** Each browser tab's page (`browserPlaces.ts`). */
let browserPage: (page: BrowserTabRef) => BrowserPageHandle | undefined = () =>
  undefined;

/**
 * Make a region known: its element takes the focus when the keyboard is
 * placed on it. Returns the unregistering.
 */
export function registerRegion(
  identity: ChildIdentity,
  element: HTMLElement,
): () => void {
  const key = regionKey(identity);
  regions.set(key, { element, identity });
  element.dataset["regionKey"] = key;
  if (!element.hasAttribute("tabindex")) element.tabIndex = -1;
  if (key === pageKey) keyboardPageMoved();
  // A placement that came before its region did lands now.
  if (placedOn(key) && !reached(element))
    queueMicrotask(() => {
      if (placement !== undefined) place(placement);
    });
  return () => {
    if (regions.get(key)?.element !== element) return;
    regions.delete(key);
    if (key === pageKey) keyboardPageMoved();
  };
}

/**
 * What a registered region shows now. A browser's region is its pane's
 * (`regionPage`): it stays as the pane goes to another of its tabs, and the
 * page that holds the keys is found by the tab it shows (`pageRegion`).
 */
export function regionShows(identity: ChildIdentity): void {
  const key = regionKey(identity);
  const registered = regions.get(key);
  if (registered !== undefined)
    regions.set(key, { element: registered.element, identity });
}

/** A browser tab's page, for a placement on its pane. */
export function setBrowserPages(
  find: (page: BrowserTabRef) => BrowserPageHandle | undefined,
): void {
  browserPage = find;
}

/**
 * Whether `element` is in something opened over the panes: in the float
 * layer, and not in a region drawn there (main's own questions), which has the
 * keys by being placed.
 */
function inFloat(element: Element | null): boolean {
  return (
    element !== null &&
    floatLayer().contains(element) &&
    regionOf(element) === null
  );
}

/**
 * Whether what is opened keeps the keys at `element` until it is answered:
 * the command line, and a picker or a dialog (`aria-modal`). A menu or a status
 * item's card closes as they go.
 */
function keepsKeys(element: Element | null): boolean {
  return (
    inFloat(element) &&
    (inCommandLine(element) || element?.closest('[aria-modal="true"]') != null)
  );
}

/** Whether a key typed at `element` reaches it: not one that is disabled, or in what is `inert`. */
function takesKeys(element: Element): boolean {
  return isLaidOut(element) && mayHaveKeys(element);
}

/**
 * Whether a key typed now reaches something of `region`: the focus on an
 * element of it that takes one. The region element itself is not one — it
 * took the focus only because nothing of it could — nor is an element of
 * it no longer drawn (a surface hidden while it had the focus).
 */
function reached(region: HTMLElement): boolean {
  const active = document.activeElement;
  return (
    active !== null &&
    active !== region &&
    region.contains(active) &&
    takesKeys(active)
  );
}

/**
 * The homes of `region` that can take the keys now, in its order, or only
 * those marked `which`. One not drawn cannot, nor can one that is disabled
 * (the composer of an Agent whose CLI did not start): a region with no other
 * has nothing to type in, and holds the focus itself. The modal layer's are
 * the newest's first: it is drawn after the others, over them.
 */
function homesOf(region: HTMLElement, which?: string): HTMLElement[] {
  const homes = [
    ...region.querySelectorAll<HTMLElement>(
      which === undefined
        ? "[data-focus-home]"
        : `[data-focus-home="${which}"]`,
    ),
  ].filter(takesKeys);
  return region === regions.get(PICKER)?.element ? homes.reverse() : homes;
}

function focusWithin(container: HTMLElement): void {
  for (const first of ["answer", "frame"])
    for (const home of homesOf(container, first)) {
      home.focus({ preventScroll: true });
      if (home === document.activeElement) return;
    }
  const key = keyOfRegion(container);
  const remembered = key === undefined ? undefined : lastFocused.get(key);
  if (
    remembered !== undefined &&
    container.contains(remembered) &&
    takesKeys(remembered)
  ) {
    remembered.focus({ preventScroll: true });
    if (reached(container)) return;
  }
  for (const home of homesOf(container)) {
    home.focus({ preventScroll: true });
    // A home may hand the focus on (the Editor's page, to the editor window
    // that has it; a composer, to the card that waits).
    if (reached(container)) return;
  }
  container.focus({ preventScroll: true });
}

/**
 * Whether the focus is moving because main placed the keyboard (`place`),
 * not because the person or a page put it somewhere.
 */
export function placingKeyboard(): boolean {
  return placing;
}

/**
 * Whether the keyboard is being placed on a region the person comes to from
 * another one: what waits for them there may have it. A picker or a dialog
 * between is no other place they were, and nor is a press in the Sidebar,
 * which chooses where to go.
 */
export function arrivingKeyboard(): boolean {
  return arriving;
}

/** Put the focus where main placed the keyboard. */
export function place(next: KeyboardPlacementWire): void {
  placing = true;
  let landed = false;
  try {
    // The keys typed since main placed the keyboard wait there for this
    // (`main/shell/heldKeys.ts`). A region not drawn yet says it as it
    // comes (`registerRegion`).
    landed = land(next);
    if (landed) landedAt(next.sequence);
  } finally {
    placing = false;
  }
  if (landed) checkLater(next);
}

/**
 * Check `next` once the focus has settled, and say every miss to main.
 * Replaces any check pending: only the newest placement's runs. A pointer
 * pressed meanwhile cancels it (the person put the focus somewhere); a
 * window without the focus defers it to when it has it.
 */
function checkLater(next: KeyboardPlacementWire): void {
  pendingCheck?.();
  const landedAtMs = performance.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pressed = () => {
    cancel();
  };
  const focused = () => {
    window.removeEventListener("focus", focused);
    timer = setTimeout(run, FOCUS_SETTLE_MS);
  };
  const cancel = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    document.removeEventListener("pointerdown", pressed, true);
    window.removeEventListener("focus", focused);
    if (pendingCheck === cancel) pendingCheck = undefined;
  };
  const run = () => {
    timer = undefined;
    if (placement !== next) {
      cancel();
      return;
    }
    if (!document.hasFocus()) {
      window.addEventListener("focus", focused);
      return;
    }
    cancel();
    const region = regions.get(regionKey(next.identity))?.element;
    if (keysHeld(next, region)) {
      if (missing) {
        missing = false;
        checked({ kind: "held" });
      }
      return;
    }
    missing = true;
    const home = region === undefined ? undefined : homesOf(region)[0];
    checked({
      kind: "missed",
      region: regionKey(next.identity),
      sequence: next.sequence,
      active: described(document.activeElement),
      documentFocused: document.hasFocus(),
      home: home === undefined ? undefined : described(home),
      afterMs: Math.round(performance.now() - landedAtMs),
    });
  };
  pendingCheck = cancel;
  document.addEventListener("pointerdown", pressed, true);
  timer = setTimeout(run, FOCUS_SETTLE_MS);
}

/**
 * Whether the keys reach what `next` placed them on: the focus in its
 * region, on its input when it has one drawn (the region element itself is
 * not one then), or in the browser page it placed them in, or in what was
 * opened over it since (`inFloat`). A region not drawn (hidden, gone) is not
 * checked: it lands as it comes (`regionShown`, `registerRegion`).
 */
function keysHeld(
  next: KeyboardPlacementWire,
  region: HTMLElement | undefined,
): boolean {
  const active = document.activeElement;
  if (inFloat(active)) return true;
  const page = placedPage(next.identity);
  if (page !== undefined && givenKeys(page)) return true;
  if (region === undefined || !isLaidOut(region)) return true;
  if (active === null || !region.contains(active)) return false;
  if (active !== region) return true;
  return homesOf(region).length === 0;
}

/** An element as the log says it: its tag, classes and region. */
function described(element: Element | null): string {
  if (element === null) return "nothing";
  const classes = [...element.classList]
    .slice(0, 3)
    .map((name) => `.${name}`)
    .join("");
  const key = keyOfRegion(regionOf(element));
  return `${element.tagName.toLowerCase()}${classes}${key === undefined ? "" : ` in ${key}`}`;
}

function land(next: KeyboardPlacementWire): boolean {
  const key = regionKey(next.identity);
  const same = placedOn(key);
  placement = next;
  if (key !== PICKER && key !== pageKey) {
    pageKey = key;
    keyboardPageMoved();
  }
  // What is opened over a region and keeps its keys (the command line, a
  // picker, a dialog) has them while the keyboard stays there. Placed
  // elsewhere, they go.
  if (same && keepsKeys(document.activeElement)) return true;
  const identity = next.identity;
  const region = regions.get(regionKey(identity));
  if (region === undefined) return false;
  // A browser tab's pane: the keys in its page, which is a view of main's
  // over the document (`browserPlaces.ts`), unless its pane says
  // otherwise (its address being typed in, a page that shows nothing).
  // Wherever else in the pane they were (a tab of its strip just pressed,
  // its toolbar's Back): a key there would not be the page's, and Back
  // would be the window's (`main/shell/historyKeys.ts`). A page not on
  // screen yet takes them as it comes (`browserPageShown`).
  if (browserTabNumber(identity) !== undefined) {
    const active = document.activeElement;
    if (typesText(active) && region.element.contains(active)) return true;
    // A blank tab's pane names its address the keys' home.
    const home = homesOf(region.element)[0];
    if (home !== undefined) {
      home.focus({ preventScroll: true });
      return true;
    }
    const page = placedPage(identity);
    if (page?.shown() === true) {
      if (focusedPage !== page.key) {
        askedPage = page.key;
        askOvertaken = false;
        page.focus();
      }
      return true;
    }
  }
  // Within the region already, on something in it: it stays there. On the
  // region element itself, on a field just disabled or in a modal that is
  // leaving, the keys reach nothing of it: to its input.
  if (reached(region.element)) return true;
  arriving = been !== regionKey(identity);
  try {
    focusWithin(region.element);
  } finally {
    arriving = false;
  }
  return true;
}

/**
 * A browser tab's page came on screen (`browserPlaces.ts`): the keyboard
 * placed on its pane before it was there (a link opened in a new tab, a
 * pane gone to another of its tabs) lands in it now. Only while the keys
 * are still that pane's, or nowhere: never taken from another region.
 */
export function browserPageShown(page: BrowserTabRef): void {
  if (placement === undefined || !showsBrowserTab(placement.identity, page))
    return;
  const active = document.activeElement;
  if (!isNowhere(active) && placedRegion()?.contains(active) !== true) return;
  place(placement);
}

/**
 * The focus back where main placed the keyboard, from a status item's card
 * that closes: what is in it gives the keys up.
 */
export function placeAgain(): void {
  if (placement === undefined) return;
  const active = document.activeElement;
  if (active instanceof HTMLElement && inFloat(active)) active.blur();
  place(placement);
}

/**
 * A region coming on screen: the keyboard placed on it while it was hidden
 * could not land (a hidden element takes no focus), so it lands now.
 */
export function regionShown(element: HTMLElement): void {
  if (placement === undefined || placedRegion() !== element) return;
  if (reached(element)) return;
  place(placement);
}

/**
 * A region's home is drawn now (`data-focus-home`): mounted, or its
 * surface shown — a terminal's input in a pane laid out before its page
 * was drawn, an Agent's terminal brought forward in its pane — or takes keys
 * from now on, or none any more: a field disabled with the focus in it
 * leaves the keys nowhere, and its region has them then. A placement
 * on its region that reaches nothing of it yet (the focus nowhere, on the
 * bare region, on what of it is hidden) lands in it now. A home in a
 * region the keyboard is not placed on takes nothing, and nor does one
 * while the focus is somewhere else the person put it (the status bar, the
 * command line): where the keys go is the placement's, never a surface's.
 *
 * A home that takes no more keys, once the placement had settled, was maybe
 * being typed in: the bare region has them, and not the answer that is drawn
 * in its place, whose button the next Space or Return would press. That one
 * takes them itself, after a moment without a key (`SurfaceState.tsx`).
 */
export function homeShown(home: HTMLElement): void {
  if (placement === undefined) return;
  const region = placedRegion();
  if (region === undefined || !region.contains(home) || !isLaidOut(home))
    return;
  const active = document.activeElement;
  if (!isNowhere(active) && !region.contains(active)) return;
  if (reached(region)) return;
  if (!takesKeys(home) && pendingCheck === undefined) {
    region.focus({ preventScroll: true });
    return;
  }
  place(placement);
}

/**
 * `home` is drawn while the keyboard is still landing on its region, which
 * had nothing to give it to (a Workspace just opened, before what is in it is
 * known): it is where the placement lands, and has the keyboard now. False:
 * the region had settled, and what comes in it comes by itself.
 */
export function homeOfLanding(home: HTMLElement): boolean {
  const region = placedRegion();
  if (
    placement === undefined ||
    pendingCheck === undefined ||
    region?.contains(home) !== true ||
    document.activeElement !== region
  )
    return false;
  place(placement);
  return true;
}

/** The keyboard goes to `element`'s home, if it has one. */
function goHome(element: HTMLElement): void {
  homesOf(element)[0]?.focus({ preventScroll: true });
}

/**
 * A field opened in place (a name being changed) is done with: the keyboard
 * goes on in its region's home, before the field goes and leaves it nowhere.
 */
export function fieldDone(field: Element): void {
  const region = regionOf(field);
  if (region !== null) goHome(region);
}

/** Who hears `keyboardPage` become another (`onKeyboardPage`). */
const pageListeners = new Listeners<() => void>();
function keyboardPageMoved(): void {
  pageListeners.tell();
}

/**
 * Hear `keyboardPage` become another: the keyboard is placed elsewhere, or
 * the region it was placed on is drawn, or gone. Answers how to stop.
 */
export function onKeyboardPage(heard: () => void): () => void {
  return pageListeners.add(heard);
}

/**
 * The region element of the page the keyboard is on, or comes back to as
 * the sheet or question over it closes: what a command chosen there (the
 * key help's rows) acts on.
 */
export function keyboardPage(): HTMLElement | undefined {
  return pageKey === undefined ? undefined : regions.get(pageKey)?.element;
}

/** Whether the keyboard was last placed on the region `key` names. */
function placedOn(key: string): boolean {
  return placement !== undefined && regionKey(placement.identity) === key;
}

/** The region element the keyboard was last placed on, if it is mounted. */
export function placedRegion(): HTMLElement | undefined {
  if (placement === undefined) return undefined;
  return regions.get(regionKey(placement.identity))?.element;
}

/**
 * Whether an element may take the focus by itself, by appearing or by
 * becoming able to — words coming back to a composer, an Editor window's
 * frame arriving, a failure's button: when nothing holds the focus, only in
 * the region the keyboard was placed on; else only from inside its own
 * region, or from what it is drawn in (a status item's card, which is in no
 * region). A region never takes the focus from another, and nobody who is
 * typing in a field loses it, in the same region either (a tab's address,
 * while the page under it fails). The region's own input gives way: what
 * appears in its region is in its place, or is it. On a touch screen a field
 * waits for the finger (`raisesKeyboard`).
 */
export function mayTakeFocus(element: Element): boolean {
  const active = document.activeElement;
  if (active !== element && raisesKeyboard(element)) return false;
  if (
    active !== null &&
    active !== element &&
    typesText(active) &&
    !active.matches("[data-focus-home]")
  )
    return false;
  const mine = regionOf(element);
  const nowhere = isNowhere(active);
  if (!nowhere && active.contains(element)) return true;
  // Drawn alone (a test, a harness, the phone's page): there is no window
  // to place it in.
  if (mine === null) return regions.size === 0;
  if (nowhere) return placedRegion() === mine;
  return regionOf(active) === mine;
}

function regionWire(
  registered: Registered,
  target: Element,
): FocusedRegionWire {
  const identity = registered.identity;
  return identity.kind === "page"
    ? {
        kind: "page",
        of: identity.of,
        terminal: target.matches(".control-input"),
      }
    : { kind: identity.kind };
}

/** What `element` is in, for main: its region, and the tab a browser pane shows. In none, the window's ground. */
export function regionUnder(
  element: Element,
): Pick<HistoryAskWire, "region" | "tab"> {
  const key = keyOfRegion(regionOf(element));
  const registered = key === undefined ? undefined : regions.get(key);
  if (registered === undefined)
    return { region: { kind: "shell" }, tab: undefined };
  const { identity } = registered;
  return {
    region: regionWire(registered, element),
    tab: browserTabOf(identity),
  };
}

function say(region: FocusedRegionWire): void {
  const focus: ContentFocusWire = { region, placed: placing };
  const said = JSON.stringify(focus);
  if (said === reported) return;
  reported = said;
  report(focus);
}

/**
 * The document put its focus on `target`: the keys are where the
 * document's focus is (the one rule), so main follows. On one of its
 * elements, they are the document's: a page that held them gives them up
 * (`documentTookKeys`), since a native view keeps the window's keys
 * whatever the document focuses. A frame that held them has lost them by
 * itself, and main is told the same, since it may hold the keys typed until
 * then (`ShellWindow.documentToTakeKeys`). On a browser pane's bare region, which
 * holds nothing, they are its page's: the placement on that pane lands
 * again, in the page (what had the keys before a line or a popover opened
 * over a page is that region, and it is given them back as it closes).
 */
function documentFocused(target: Element): void {
  const fromFrame =
    holder instanceof HTMLIFrameElement &&
    !(target instanceof HTMLIFrameElement);
  // The focus coming back to what had it, as the window does, is no move.
  const moved = target !== holder;
  holder = target;
  const key = keyOfRegion(target);
  const registered = key === undefined ? undefined : regions.get(key);
  if (
    registered !== undefined &&
    registered.element === target &&
    browserTabNumber(registered.identity) !== undefined
  ) {
    const page = placedPage(registered.identity);
    if (placing || page === undefined || !page.shown()) return;
    if (givenKeys(page)) return;
    if (key !== undefined && placement !== undefined && placedOn(key))
      place(placement);
    return;
  }
  if (moved) askOvertaken = true;
  if (focusedPage === undefined && !fromFrame) return;
  focusedPage = undefined;
  tookKeys();
}

/**
 * Every focus the document gives itself (`element.focus()`), as it is
 * given. The DOM's `focus` events are not enough: while a page's view has
 * the window's keys, the document is not focused, and an element it
 * focuses (the command line opened from a page, the status bar) gets no
 * `focusin` until the document has the keys again, which it then never
 * asks for. Installed once per window; what it calls is this module's
 * state, reset with it.
 */
function followFocusCalls(view: Window & typeof globalThis): void {
  const proto = view.HTMLElement.prototype as HTMLElement & {
    devhubFollowed?: true;
  };
  if (proto.devhubFollowed === true) return;
  const focus = proto.focus;
  proto.focus = function (this: HTMLElement, options?: FocusOptions) {
    focus.call(this, options);
    if (this.ownerDocument.activeElement === this) documentFocused(this);
  };
  proto.devhubFollowed = true;
}

/** The person is in `identity`'s region: a pane, or the Sidebar once the keyboard is placed there. */
function wasIn(identity: ChildIdentity): void {
  const key = regionKey(identity);
  if (identity.kind === "picker") return;
  if (identity.kind !== "page" && !placedOn(key)) return;
  been = key;
}

function focused(event: FocusEvent): void {
  const target = event.target;
  if (!(target instanceof Element)) return;
  documentFocused(target);
  const container = regionOf(target);
  const key = keyOfRegion(container);
  const registered = key === undefined ? undefined : regions.get(key);
  if (registered === undefined || key === undefined) return;
  // A frame is entered by a press in it, or as its page's home: never
  // because it was pressed in the last time the person was here.
  if (
    target instanceof HTMLElement &&
    !(target instanceof HTMLIFrameElement) &&
    target !== registered.element
  )
    lastFocused.set(key, target);
  if (target !== registered.element) wasIn(registered.identity);
  say(regionWire(registered, target));
}

/**
 * A button that has the focus may go with what it was on: a row withdrawn,
 * a card answered, after the press that did it or by another's hand. The
 * engine leaves the focus on nothing then, and the placement lands again on
 * its region, where the button was the last the person had. Once the draw that
 * took it is done, since what is drawn in its place may take the focus itself.
 * A field that goes is not one: what is typed in it is not for what is under it.
 */
function unfocused(event: FocusEvent): void {
  const target = event.target;
  if (!(target instanceof Element) || typesText(target)) return;
  queueMicrotask(() => {
    const active = document.activeElement;
    if (
      placement === undefined ||
      target.isConnected ||
      !isNowhere(active) ||
      lastFocused.get(regionKey(placement.identity)) !== target
    )
      return;
    place(placement);
  });
}

/**
 * The focus may have gone into a frame's own document: any frame's this
 * document draws, an extension's (`Frame.tsx`) or an HTML preview
 * (`HtmlPreview.tsx`). A press in one is not this document's: it hears no
 * `mousedown` and no `focusin`. So the frame that has the focus now is said
 * here as its element's `focusin`, and whatever follows the focus (this
 * module, the pane the person is in, `PageApp.tsx`) follows it into a frame
 * as anywhere. Nothing where no frame has it, or the frame is known to
 * have it already (the document put it there itself, and so heard it).
 *
 * Called by each document that can tell the focus moved: this one, as its
 * window loses it (`installPageKeyboard`), and an extension's frame, as its own
 * gains or loses it, since a move from one frame to another is not heard
 * here at all. An HTML preview runs no script, so a press that goes
 * straight from one preview into another is said by nobody.
 *
 * A frame off screen that took it is not where the person is: `keysBack`.
 */
export function frameFocused(): void {
  const frame = document.activeElement;
  if (!(frame instanceof HTMLIFrameElement)) return;
  if (holder === frame || isInert(frame)) return;
  frame.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
}

/**
 * The keys go back from `frame` to what had them, if it is off screen: a
 * frame lives on there, and being inert does not stop its script from taking
 * the focus (`window.focus()`). Asked as the frame says that it has it
 * (`Frame.tsx`), not as this window loses it: the engine is still moving the
 * focus then, and a focus given in the middle of that is undone by it.
 * Answers whether it was off screen.
 */
export function keysBack(frame: HTMLIFrameElement): boolean {
  if (!isInert(frame)) return false;
  frame.blur();
  if (
    holder instanceof HTMLElement &&
    holder !== frame &&
    holder.isConnected &&
    !isInert(holder)
  )
    holder.focus();
  else if (placement !== undefined) place(placement);
  return true;
}

/** The browser tab `identity` shows, if it is a browser pane. */
function browserTabOf(identity: ChildIdentity): BrowserTabRef | undefined {
  const tab = browserTabNumber(identity);
  return identity.kind === "page" && tab !== undefined
    ? { workspaceId: identity.workspaceId, tab }
    : undefined;
}

/** The browser page `identity` places the keyboard on, if it is one. */
function placedPage(identity: ChildIdentity): BrowserPageHandle | undefined {
  const at = browserTabOf(identity);
  return at && browserPage(at);
}

/** Whether `page` has the keyboard, or main was asked to give it. */
const givenKeys = (page: BrowserPageHandle): boolean =>
  focusedPage === page.key || askedPage === page.key;

/** The region of the browser pane showing `page`. */
function pageRegion(page: BrowserTabRef): HTMLElement | undefined {
  for (const { element, identity } of regions.values())
    if (showsBrowserTab(identity, page)) return element;
  return undefined;
}

/** Whether `element` is a region itself, which holds nothing. */
function bareRegion(element: Element | null): element is HTMLElement {
  const key = keyOfRegion(element);
  return key !== undefined && regions.get(key)?.element === element;
}

/**
 * Main says which browser page holds the keys now (`onBrowserPageFocus`),
 * or that none does. The document's focus goes to its pane's bare region,
 * which holds nothing: the keys are where the document's focus is (the one
 * rule), so nothing of the document's is left looking as if it had them —
 * a press in the page leaves the element the person was in before (the
 * Sidebar's row) focused, and the command line opened from the page would
 * give the keys back to that, not to the page. Nor is its pane's address,
 * typed in before, what the person last had there (`lastFocused`): a sheet
 * over the page closing, or its tab coming back, places the keyboard while the
 * page is not on screen yet, and it waits for the page then. A page the
 * document asked for may have taken them only now, after the keyboard was
 * placed elsewhere: they go where the keyboard is. A page the person clicked
 * was never asked for, and keeps them: main places the keyboard there. One
 * asked for before the document focused something of its own gives them back:
 * main says a page let go of the keys before the press that took them reaches
 * the document, whose focus is on the bare pane still, so the page is asked
 * for again just before its address is pressed. A page that let go of them
 * for the document, whose focus is on that page's bare pane (a press on a
 * divider beside it, which moves no keys), has them again: where the focus is
 * came before main said the page had let go, so it is read again now.
 */
export function browserPageFocused(page: BrowserTabRef | undefined): void {
  if (page === undefined) {
    focusedPage = undefined;
    const active = document.activeElement;
    if (document.hasFocus() && bareRegion(active)) documentFocused(active);
    return;
  }
  const key = browserPage(page)?.key;
  if (key === undefined) return;
  const asked = askedPage === key;
  if (asked) askedPage = undefined;
  const active = document.activeElement;
  if (asked && askOvertaken && !isNowhere(active) && !bareRegion(active)) {
    tookKeys();
    return;
  }
  focusedPage = key;
  const region = pageRegion(page);
  const own = keyOfRegion(region);
  if (own !== undefined) {
    lastFocused.delete(own);
    been = own;
  }
  placing = asked;
  try {
    if (document.activeElement !== region)
      region?.focus({ preventScroll: true });
    say({ kind: "page", of: "browser", terminal: false });
  } finally {
    placing = false;
  }
  if (!asked || placement === undefined) return;
  if (placedPage(placement.identity)?.key === key) return;
  place(placement);
}

/**
 * Whether the focus on `element` puts the on-screen keyboard over half the
 * page: a field, on a touch screen. Nobody who opened a conversation to read
 * it asked for that.
 */
export function raisesKeyboard(element: Element): boolean {
  return typesText(element) && coarsePointer();
}

/** The trigger of something open that takes the keys: `aria-haspopup`, which a `<select>` has by being one. */
const OPENED = '[aria-haspopup][aria-expanded="true"], select';

/**
 * A press that ended on nothing that takes keys gives them back to where
 * main placed them: a press on a conversation's empty ground, on the title
 * bar, on a button there or on a notice's × is no move of the keyboard, and
 * neither is a click in the Sidebar, which is choosing where to go, not going
 * there. It is asked once the press is released and its click has run, so
 * that what the click did is known. A press that became a drag is released by
 * the drag's end: it has no `pointerup`.
 *
 * - words the press selected stay selected, and the keys where they are;
 * - what the click opened has the keys (a menu, a card, a dialog: its
 *   trigger says so, `OPENED`), and what is pressed in one of those is its
 *   own (`inFloat`), but for a picker over a pane, whose home has them again
 *   as a modal's has, and for a dialog in a pane (a task's details over the
 *   diagram), whose field has them; a disclosure, which opens words in place,
 *   has none;
 * - a field pressed keeps them, the Sidebar's too (a rename, the filter);
 * - a press in another pane is that pane's: main places the keyboard there.
 *
 * They go to the pane's field (`toField`), not to a button that had them
 * last there.
 *
 * Not at the first key typed instead: with no field focused the system's
 * input method is off, so the key that would start a composition arrives as
 * a bare letter, and nothing in the page can tell or undo that.
 */
function pressReleased(event: PointerEvent | DragEvent): void {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const touch = byFinger(event);
  const region = regionOf(target);
  const inSidebar = region !== null && region === regions.get(SIDEBAR)?.element;
  // Opened over a region (the Editor's pickers), and not main's: those are
  // the modal layer's, which is a region.
  const floats = inFloat(target);
  const modal = target.closest<HTMLElement>(
    floats ? '[aria-modal="true"]' : '[role="dialog"]',
  );
  if (!inSidebar) {
    if (event.button !== 0 || touch) return;
    if (floats && modal === null) return;
    if (
      !floats &&
      region !== null &&
      region !== placedRegion() &&
      region !== regions.get(SHELL)?.element
    )
      return;
  }
  setTimeout(() => {
    if (placement === undefined) return;
    if (inSidebar && placement.identity.kind === "sidebar") return;
    const active = document.activeElement;
    if (typesText(active)) return;
    if (!inSidebar) {
      if (wordsSelected()) return;
      if (target.closest(OPENED) !== null) return;
      const nowhere = isNowhere(active) || bareRegion(active);
      if (!nowhere && !active.contains(target)) return;
    }
    if (modal !== null && (floats || modal.isConnected)) {
      if (modal.isConnected) goHome(modal);
      return;
    }
    if (!touch) toField(active);
    place(placement);
  }, 0);
}

/** What a press runs and is done with: no key but Return and Space is its. */
const BUTTON = 'button:not([role]), [role="button"], summary, a[href]';

/**
 * After a press, the placement lands on the region's home, not on what the
 * person last had there, unless that is a field: a button pressed there
 * before, or just now (`active`), takes no word. Only a press forgets it: a
 * walk by the keyboard that left a pane on a button comes back to it. A
 * region with no home keeps it.
 */
function toField(active: Element | null): void {
  const region = placedRegion();
  if (placement === undefined || region === undefined) return;
  if (homesOf(region).length === 0) return;
  const key = regionKey(placement.identity);
  if (!typesText(lastFocused.get(key) ?? null)) lastFocused.delete(key);
  if (
    active instanceof HTMLElement &&
    region.contains(active) &&
    active.matches(BUTTON)
  )
    active.blur();
}

/**
 * Follow main's placements, and tell main where the focus goes. Once, for
 * the document.
 */
export function installPageKeyboard(
  bridge: Pick<
    ShellBridge,
    | "onBrowserPageFocus"
    | "documentTookKeys"
    | "contentFocused"
    | "keyboardLanded"
    | "keyboardChecked"
  > & {
    /** The Model's placement, not the push it came by (`documentModel.ts`). */
    onPlaceKeyboard(
      listener: (placement: KeyboardPlacementWire) => void,
    ): () => void;
  },
): () => void {
  report = (focus) => {
    bridge.contentFocused(focus);
  };
  tookKeys = () => {
    bridge.documentTookKeys();
  };
  landedAt = (sequence) => {
    bridge.keyboardLanded(sequence);
  };
  checked = (check) => {
    bridge.keyboardChecked(check);
  };
  followFocusCalls(window);
  document.addEventListener("focusin", focused, true);
  document.addEventListener("focusout", unfocused, true);
  document.addEventListener("pointerup", pressReleased, true);
  document.addEventListener("dragend", pressReleased, true);
  window.addEventListener("blur", frameFocused);
  const off = bridge.onPlaceKeyboard(place);
  const offPage = bridge.onBrowserPageFocus(browserPageFocused);
  return () => {
    off();
    offPage();
    document.removeEventListener("focusin", focused, true);
    document.removeEventListener("focusout", unfocused, true);
    document.removeEventListener("pointerup", pressReleased, true);
    document.removeEventListener("dragend", pressReleased, true);
    window.removeEventListener("blur", frameFocused);
  };
}

/** For tests: forget every region and placement. */
export function resetKeyboardForTests(): void {
  regions.clear();
  lastFocused.clear();
  placement = undefined;
  pageKey = undefined;
  askedPage = undefined;
  askOvertaken = false;
  focusedPage = undefined;
  holder = undefined;
  been = undefined;
  reported = undefined;
  report = () => undefined;
  tookKeys = () => undefined;
  landedAt = () => undefined;
  checked = () => undefined;
  pendingCheck?.();
  pendingCheck = undefined;
  missing = false;
  browserPage = () => undefined;
}

/** For a press (`onMouseDown`) that leaves the keys where they are. */
export function keepFocus(event: Pick<Event, "preventDefault">): void {
  event.preventDefault();
}
