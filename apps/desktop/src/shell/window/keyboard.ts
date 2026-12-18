/**
 * Where the document's focus goes, and what main is told of it.
 *
 * Main decides which region the keyboard belongs to (`keyboardChild`, in
 * `model/windowLayout.ts`) and says it (`onPlaceKeyboard`); this module puts
 * the focus there. Where in the region: the element the person last had
 * there, while it is still there and drawn — what Chromium did for each page
 * when every region was a page of its own — else the region's home, the
 * first drawn element marked `data-focus-home` (a terminal's input, the
 * Agent's composer), else the region itself.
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
 * the keys, in whatever order they land.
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
 * (#288: a new pane drawn as placed, its cursor hollow, the keys going
 * elsewhere). So once the focus has settled (`SETTLE_MS`) the placement is
 * checked (`keysHeld`): the focus in the placed region's input, in a
 * document that has the focus. One that does not hold is not placed again
 * behind the person's back: it is said to main (`keyboardChecked`), which
 * logs where the focus was and tells the person, with 「もう一度」. While
 * the window is not focused no key reaches it anyway: the check waits for
 * its focus. A press of the pointer since the landing is the person putting
 * the focus somewhere: the check is theirs no more.
 */

import { regionKey, type ChildIdentity } from "../../model/windowLayout";
import { inCommandLine } from "../../editor/page/lineLayer";
import type { BrowserPageHandle } from "../pageHost/browserPlaces";
import type {
  ContentFocusWire,
  FocusedRegionWire,
  KeyboardCheckWire,
  KeyboardPlacementWire,
} from "../../ipc/contract";

interface Registered {
  readonly element: HTMLElement;
  readonly identity: ChildIdentity;
}

const regions = new Map<string, Registered>();
const lastFocused = new Map<string, HTMLElement>();
let placement: KeyboardPlacementWire | undefined;
let reported: string | undefined;
/** While the document itself moves the focus, placing the keyboard. */
let placing = false;
let report: (focus: ContentFocusWire) => void = () => undefined;
/** Tell main the focus is where its placement put it (`keyboardLanded`). */
let landedAt: (sequence: number) => void = () => undefined;
/** Tells main the document took the keys back from a browser page. */
let tookKeys: () => void = () => undefined;
/** Tell main how a landed placement held (`keyboardChecked`). */
let checked: (check: KeyboardCheckWire) => void = () => undefined;
/** How long after landing the focus has settled, and the check reads it. */
export const SETTLE_MS = 150;
/** The pending check, if any: only the newest placement's runs. */
let pendingCheck: (() => void) | undefined;
/** A check missed, and none has held since: main is told when one does. */
let missing = false;
/**
 * The browser page the document last asked to take the focus, by key, until
 * it has (`browserPageFocused`).
 */
let askedPage: string | undefined;
/** The browser page that holds the keys, by key, as main last said. */
let focusedPage: string | undefined;
/** Each browser tab's page (`browserPlaces.ts`). */
let browserPage: (
  workspaceId: string,
  tab: number,
) => BrowserPageHandle | undefined = () => undefined;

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
  // A placement that came before its region did lands now.
  if (
    placement !== undefined &&
    key === regionKey(placement.identity) &&
    !reached(element)
  )
    queueMicrotask(() => {
      if (placement !== undefined) place(placement);
    });
  return () => {
    if (regions.get(key)?.element === element) regions.delete(key);
  };
}

/** A browser tab's page, for a placement on its pane. */
export function setBrowserPages(
  find: (workspaceId: string, tab: number) => BrowserPageHandle | undefined,
): void {
  browserPage = find;
}

function drawn(element: Element): boolean {
  return element.isConnected && element.checkVisibility();
}

/**
 * Whether a key typed now reaches something of `region`: the focus on an
 * element of it that is drawn. The region element itself is not one — it
 * took the focus only because nothing of it could — nor is an element of
 * it no longer drawn (a surface hidden while it had the focus).
 */
function reached(region: HTMLElement): boolean {
  const active = document.activeElement;
  return (
    active !== null &&
    active !== region &&
    region.contains(active) &&
    drawn(active)
  );
}

function focusWithin(container: HTMLElement): void {
  const key = container.dataset["regionKey"];
  const remembered = key === undefined ? undefined : lastFocused.get(key);
  if (
    remembered !== undefined &&
    container.contains(remembered) &&
    drawn(remembered)
  ) {
    remembered.focus({ preventScroll: true });
    if (remembered.contains(document.activeElement)) return;
  }
  for (const home of container.querySelectorAll<HTMLElement>(
    "[data-focus-home]",
  )) {
    if (!drawn(home)) continue;
    home.focus({ preventScroll: true });
    // A home may hand the focus on within itself (the Editor's page, to the
    // editor window that has it).
    if (home.contains(document.activeElement)) return;
  }
  container.focus({ preventScroll: true });
}

/** Put the focus where main placed the keyboard. */
/**
 * Whether the focus is moving because main placed the keyboard (`place`),
 * not because the person or a page put it somewhere.
 */
export function placingKeyboard(): boolean {
  return placing;
}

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
    timer = setTimeout(run, SETTLE_MS);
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
    const home =
      region === undefined
        ? undefined
        : [...region.querySelectorAll<HTMLElement>("[data-focus-home]")].find(
            drawn,
          );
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
  timer = setTimeout(run, SETTLE_MS);
}

/**
 * Whether the keys reach what `next` placed them on: the focus in its
 * region, on its input when it has one drawn (the region element itself is
 * not one then), or in the browser page it placed them in, or in the
 * command line typed for it. A region not drawn (hidden, gone) is not
 * checked: it lands as it comes (`regionShown`, `registerRegion`).
 */
function keysHeld(
  next: KeyboardPlacementWire,
  region: HTMLElement | undefined,
): boolean {
  const active = document.activeElement;
  if (inCommandLine(active)) return true;
  const page = placedPage(next.identity);
  if (
    page !== undefined &&
    (focusedPage === page.key || askedPage === page.key)
  )
    return true;
  if (region === undefined || !drawn(region)) return true;
  if (active === null || !region.contains(active)) return false;
  if (active !== region) return true;
  return ![...region.querySelectorAll("[data-focus-home]")].some(drawn);
}

/** An element as the log says it: its tag, classes and region. */
function described(element: Element | null): string {
  if (element === null) return "nothing";
  const classes = [...element.classList]
    .slice(0, 3)
    .map((name) => `.${name}`)
    .join("");
  const key =
    element.closest<HTMLElement>("[data-region-key]")?.dataset["regionKey"];
  return `${element.tagName.toLowerCase()}${classes}${key === undefined ? "" : ` in ${key}`}`;
}

function land(next: KeyboardPlacementWire): boolean {
  const same =
    placement !== undefined &&
    regionKey(placement.identity) === regionKey(next.identity);
  placement = next;
  // The command line (`editor/page/lineLayer.ts`) is typed in for what
  // has the keys: it keeps them while the keyboard stays there. Placed
  // elsewhere, they go, and the line closes.
  if (same && inCommandLine(document.activeElement)) return true;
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
  if (identity.kind === "page" && identity.of === "browser") {
    const active = document.activeElement;
    if (typing(active) && region.element.contains(active)) return true;
    // A blank tab's pane names its address the keys' home.
    const home = [
      ...region.element.querySelectorAll<HTMLElement>("[data-focus-home]"),
    ].find(drawn);
    if (home !== undefined) {
      home.focus({ preventScroll: true });
      return true;
    }
    const page = browserPage(identity.workspaceId, Number(identity.page));
    if (page?.shown() === true) {
      if (focusedPage !== page.key) {
        askedPage = page.key;
        page.focus();
      }
      return true;
    }
  }
  // Within the region already, on something in it: it stays there. On the
  // region element itself, the keys reach nothing of it: to its input.
  const active = document.activeElement;
  if (active !== region.element && region.element.contains(active)) return true;
  focusWithin(region.element);
  return true;
}

/**
 * A browser tab's page came on screen (`browserPlaces.ts`): the keyboard
 * placed on its pane before it was there (a link opened in a new tab, a
 * pane gone to another of its tabs) lands in it now. Only while the keys
 * are still that pane's, or nowhere: never taken from another region.
 */
export function browserPageShown(workspaceId: string, tab: number): void {
  if (placement === undefined) return;
  const identity = placement.identity;
  if (
    identity.kind !== "page" ||
    identity.of !== "browser" ||
    identity.workspaceId !== workspaceId ||
    Number(identity.page) !== tab
  )
    return;
  const active = document.activeElement;
  if (
    active !== null &&
    active !== document.body &&
    placedRegion()?.contains(active) !== true
  )
    return;
  place(placement);
}

/** The focus back where main placed the keyboard (from the status bar). */
export function placeAgain(): void {
  if (placement !== undefined) place(placement);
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
 * was drawn, an Agent's terminal brought forward in its pane. A placement
 * on its region that reaches nothing of it yet (the focus nowhere, on the
 * bare region, on what of it is hidden) lands in it now. A home in a
 * region the keyboard is not placed on takes nothing, and nor does one
 * while the focus is somewhere else the person put it (the status bar, the
 * command line): where the keys go is the placement's, never a surface's.
 */
export function homeShown(home: HTMLElement): void {
  if (placement === undefined) return;
  const region = placedRegion();
  if (region === undefined || !region.contains(home) || !drawn(home)) return;
  const active = document.activeElement;
  const nowhere = active === null || active === document.body;
  if (!nowhere && !region.contains(active)) return;
  if (reached(region)) return;
  place(placement);
}

/** The region element the keyboard was last placed on, if it is mounted. */
export function placedRegion(): HTMLElement | undefined {
  if (placement === undefined) return undefined;
  return regions.get(regionKey(placement.identity))?.element;
}

/**
 * Whether an element may take the focus by itself — words coming back to a
 * composer, an Editor window's frame arriving: when nothing holds the focus, only in the
 * region the keyboard was placed on; else only from inside its own region.
 * A region never takes the focus from another.
 */
export function mayTakeFocus(element: Element): boolean {
  const active = document.activeElement;
  const mine = element.closest<HTMLElement>("[data-region-key]");
  // Drawn alone (a test, a harness): there is no window to place it in.
  if (mine === null) return regions.size === 0;
  if (active === null || active === document.body)
    return placedRegion() === mine;
  return active.closest("[data-region-key]") === mine;
}

function regionWire(
  registered: Registered,
  target: Element,
): FocusedRegionWire {
  const identity = registered.identity;
  switch (identity.kind) {
    case "agents":
      return {
        kind: "agents",
        terminal: target.matches(".control-input"),
      };
    case "tree":
      return { kind: "tree" };
    case "page":
      return {
        kind: "page",
        of: identity.of,
        terminal: target.matches(".control-input"),
      };
    case "editor":
      return { kind: "editor", workspaceId: identity.workspaceId };
    case "sidebar":
    case "conversations":
    case "shell":
      return { kind: identity.kind };
    case "picker":
      return { kind: "modal" };
  }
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
 * whatever the document focuses. On a browser pane's bare region, which
 * holds nothing, they are its page's: the placement on that pane lands
 * again, in the page (what had the keys before a line or a popover opened
 * over a page is that region, and it is given them back as it closes).
 */
function documentFocused(target: Element): void {
  const key =
    target instanceof HTMLElement ? target.dataset["regionKey"] : undefined;
  const registered = key === undefined ? undefined : regions.get(key);
  if (
    registered !== undefined &&
    registered.element === target &&
    registered.identity.kind === "page" &&
    registered.identity.of === "browser"
  ) {
    const page = placedPage(registered.identity);
    if (placing || page === undefined || !page.shown()) return;
    if (focusedPage === page.key || askedPage === page.key) return;
    if (placement !== undefined && regionKey(placement.identity) === key)
      place(placement);
    return;
  }
  if (focusedPage === undefined) return;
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

function focused(event: FocusEvent): void {
  const target = event.target;
  if (!(target instanceof Element)) return;
  documentFocused(target);
  const container = target.closest<HTMLElement>("[data-region-key]");
  const key = container?.dataset["regionKey"];
  const registered = key === undefined ? undefined : regions.get(key);
  if (registered === undefined || key === undefined) return;
  if (target instanceof HTMLElement && target !== registered.element)
    lastFocused.set(key, target);
  say(regionWire(registered, target));
}

/** The browser page `identity` places the keyboard on, if it is one. */
function placedPage(identity: ChildIdentity): BrowserPageHandle | undefined {
  if (identity.kind !== "page" || identity.of !== "browser") return undefined;
  return browserPage(identity.workspaceId, Number(identity.page));
}

/**
 * The bare region of the browser pane showing `page`, unless the
 * document's focus is on it already. Not anything in it either: its
 * address typed in a moment ago is not what has the keys now.
 */
function pageRegion(page: {
  readonly workspaceId: string;
  readonly tab: number;
}): HTMLElement | undefined {
  for (const { element, identity } of regions.values())
    if (
      identity.kind === "page" &&
      identity.of === "browser" &&
      identity.workspaceId === page.workspaceId &&
      Number(identity.page) === page.tab
    )
      return document.activeElement === element ? undefined : element;
  return undefined;
}

/**
 * Main says which browser page holds the keys now (`onBrowserPageFocus`),
 * or that none does. The document's focus goes to its pane's bare region,
 * which holds nothing: the keys are where the document's focus is (the one
 * rule), so nothing of the document's is left looking as if it had them —
 * a press in the page leaves the element the person was in before (the
 * Sidebar's row) focused, and the command line opened from the page would
 * give the keys back to that, not to the page. A page the document asked for may have taken them
 * only now, after the keyboard was placed elsewhere: they go where the
 * keyboard is. A page the person clicked was never asked for, and keeps
 * them: main places the keyboard there.
 */
export function browserPageFocused(
  page: { readonly workspaceId: string; readonly tab: number } | undefined,
): void {
  if (page === undefined) {
    focusedPage = undefined;
    return;
  }
  const key = browserPage(page.workspaceId, page.tab)?.key;
  if (key === undefined) return;
  focusedPage = key;
  const asked = askedPage === key;
  if (asked) askedPage = undefined;
  placing = asked;
  try {
    pageRegion(page)?.focus({ preventScroll: true });
    say({ kind: "page", of: "browser", terminal: false });
  } finally {
    placing = false;
  }
  if (!asked || placement === undefined) return;
  if (placedPage(placement.identity)?.key === key) return;
  place(placement);
}

/** Whether the focus is somewhere the person types text. */
function typing(element: Element | null): boolean {
  if (element === null) return false;
  if (element instanceof HTMLTextAreaElement) return true;
  if (element instanceof HTMLInputElement)
    return !["button", "checkbox", "radio", "range"].includes(element.type);
  return element instanceof HTMLElement && element.isContentEditable;
}

/**
 * A click in the Sidebar is choosing where to go, not going there: the
 * keyboard stays where main placed it (the Agent, the Editor the row
 * shows), and a click that took the focus into a row gives it back. A
 * field of the Sidebar's (a rename, the filter) keeps it.
 */
function choseInSidebar(event: PointerEvent): void {
  const target = event.target;
  if (!(target instanceof Element)) return;
  if (target.closest("[data-region-key]") !== regions.get("sidebar")?.element)
    return;
  setTimeout(() => {
    if (placement === undefined || placement.identity.kind === "sidebar")
      return;
    if (typing(document.activeElement)) return;
    place(placement);
  }, 0);
}

/**
 * Follow main's placements, and tell main where the focus goes. Once, for
 * the document.
 */
export function installKeyboard(bridge: {
  onPlaceKeyboard(
    listener: (placement: KeyboardPlacementWire) => void,
  ): () => void;
  onBrowserPageFocus(
    listener: (
      page: { readonly workspaceId: string; readonly tab: number } | undefined,
    ) => void,
  ): () => void;
  documentTookKeys(): void;
  contentFocused(focus: ContentFocusWire): void;
  keyboardLanded(sequence: number): void;
  keyboardChecked(check: KeyboardCheckWire): void;
}): () => void {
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
  document.addEventListener("pointerup", choseInSidebar, true);
  const off = bridge.onPlaceKeyboard(place);
  const offPage = bridge.onBrowserPageFocus(browserPageFocused);
  return () => {
    off();
    offPage();
    document.removeEventListener("focusin", focused, true);
    document.removeEventListener("pointerup", choseInSidebar, true);
  };
}

/** For tests: forget every region and placement. */
export function resetKeyboardForTests(): void {
  regions.clear();
  lastFocused.clear();
  placement = undefined;
  askedPage = undefined;
  focusedPage = undefined;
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
