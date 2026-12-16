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
 * (`main/shell/keySurface.ts`). A browser tab's page is a `<webview>`,
 * focused like any element: its keys then go to its guest, which main hears
 * directly.
 *
 * # One placement acts, the newest
 *
 * Placements come through the document's Model (`model/documentModel.ts`),
 * applied with the arrangement at the frame: two said within a frame (a
 * question closing, then the pane its answer made) are one move, to the
 * second. And a browser page's focus is not the document's to finish:
 * `webview.focus()` hands it to the guest, which takes it a moment later,
 * after whatever the document focused since. So the page asked for is held
 * (`askedPage`), and when it takes the focus after the keyboard was placed
 * elsewhere, the focus goes where the keyboard is (`pageTookFocus`): only
 * the newest placement ever holds the keys, in whatever order Chromium
 * finishes.
 *
 * # A landed placement is checked
 *
 * Landing says main's held keys may go (`keyboardLanded`): the focus was
 * where the placement put it at that moment. Something can take it after
 * (#288: a new pane drawn as placed, its cursor hollow, the keys going
 * elsewhere). So once the focus has settled (`SETTLE_MS`) the placement is
 * checked (`keysHeld`): the focus in the placed region's input, in a
 * document that has the focus. One that does not hold is placed again,
 * once; one that still does not is said to main (`keyboardChecked`), which
 * logs where the focus was and tells the person, with 「もう一度」. Every
 * miss is said, the first included, so none passes silently. While the
 * window is not focused no key reaches it anyway: the check waits for its
 * focus. A press of the pointer since the landing is the person putting
 * the focus somewhere: the check is theirs no more.
 */

import { regionKey, type ChildIdentity } from "../../model/windowLayout";
import { inCommandLine } from "../../editor/page/lineLayer";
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
/** Tell main how a landed placement held (`keyboardChecked`). */
let checked: (check: KeyboardCheckWire) => void = () => undefined;
/** How long after landing the focus has settled, and the check reads it. */
export const SETTLE_MS = 150;
/** The pending check, if any: only the newest placement's runs. */
let pendingCheck: (() => void) | undefined;
/** A check missed, and none has held since: main is told when one does. */
let missing = false;
/**
 * The browser page the document last asked to take the focus, until it has
 * (`pageTookFocus`).
 */
let askedPage: HTMLElement | undefined;
/** The webview of each browser tab (`webviewLayer.ts`). */
let browserPage: (
  workspaceId: string,
  tab: number,
) => HTMLElement | undefined = () => undefined;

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
    !element.contains(document.activeElement)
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
  find: (workspaceId: string, tab: number) => HTMLElement | undefined,
): void {
  browserPage = find;
}

function drawn(element: Element): boolean {
  return element.isConnected && element.checkVisibility();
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
  placeChecked(next, false);
}

/** Place, and check once settled that it held (`checkLater`). */
function placeChecked(next: KeyboardPlacementWire, retried: boolean): void {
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
  if (landed) checkLater(next, retried);
}

/**
 * Check `next` once the focus has settled: placed again on a first miss,
 * said to main on every miss. Replaces any check pending: only the newest
 * placement's runs. A pointer pressed meanwhile cancels it (the person put
 * the focus somewhere); a window without the focus defers it to when it
 * has it.
 */
function checkLater(next: KeyboardPlacementWire, retried: boolean): void {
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
      retried,
      region: regionKey(next.identity),
      sequence: next.sequence,
      active: described(document.activeElement),
      documentFocused: document.hasFocus(),
      home: home === undefined ? undefined : described(home),
      afterMs: Math.round(performance.now() - landedAtMs),
    });
    if (!retried) placeChecked(next, true);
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
  if (page !== undefined && (active === page || askedPage === page))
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
  // A browser tab's pane: the keys in its page, which is a webview in the
  // layer under the regions (`webviewLayer.ts`), unless its pane says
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
    if (page !== undefined && !page.hasAttribute("data-hidden")) {
      if (active !== page) {
        askedPage = page;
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
 * A browser tab's page came on screen (`webviewLayer.ts`): the keyboard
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
  if (element.contains(document.activeElement)) return;
  place(placement);
}

/** The region element the keyboard was last placed on, if it is mounted. */
export function placedRegion(): HTMLElement | undefined {
  if (placement === undefined) return undefined;
  return regions.get(regionKey(placement.identity))?.element;
}

/**
 * Whether an element may take the focus by itself — a terminal coming on
 * screen, a field mounting: when nothing holds the focus, only in the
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

function focused(event: FocusEvent): void {
  const target = event.target;
  if (!(target instanceof Element)) return;
  // A browser tab's page: its webview is in the layer under the regions,
  // not in its pane's region (`webviewLayer.ts`).
  if (target.tagName === "WEBVIEW") {
    say({ kind: "page", of: "browser", terminal: false });
    return;
  }
  const container = target.closest<HTMLElement>("[data-region-key]");
  const key = container?.dataset["regionKey"];
  const registered = key === undefined ? undefined : regions.get(key);
  if (registered === undefined || key === undefined) return;
  if (target instanceof HTMLElement && target !== registered.element)
    lastFocused.set(key, target);
  say(regionWire(registered, target));
}

/** The browser page `identity` places the keyboard on, if it is one. */
function placedPage(identity: ChildIdentity): HTMLElement | undefined {
  if (identity.kind !== "page" || identity.of !== "browser") return undefined;
  return browserPage(identity.workspaceId, Number(identity.page));
}

/**
 * The focus moved (`focus`, `focusout`, the window's `blur`): a page the document asked for may
 * have taken it only now, after the keyboard was placed elsewhere. Read once
 * the move has settled, in a microtask. A page the person clicked was never
 * asked for, and keeps it: main places the keyboard there.
 */
function pageTookFocus(): void {
  queueMicrotask(() => {
    const asked = askedPage;
    if (asked === undefined || document.activeElement !== asked) return;
    askedPage = undefined;
    if (placement === undefined || placedPage(placement.identity) === asked)
      return;
    place(placement);
  });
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
  contentFocused(focus: ContentFocusWire): void;
  keyboardLanded(sequence: number): void;
  keyboardChecked(check: KeyboardCheckWire): void;
}): () => void {
  report = (focus) => {
    bridge.contentFocused(focus);
  };
  landedAt = (sequence) => {
    bridge.keyboardLanded(sequence);
  };
  checked = (check) => {
    bridge.keyboardChecked(check);
  };
  document.addEventListener("focusin", focused, true);
  // A webview taking the focus fires `focus` on it (not always), and no
  // `focusin`; the element it took it from, `focusout`; the window, `blur`,
  // as the focus goes into another frame.
  document.addEventListener("focus", pageTookFocus, true);
  document.addEventListener("focusout", pageTookFocus, true);
  window.addEventListener("blur", pageTookFocus);
  document.addEventListener("pointerup", choseInSidebar, true);
  const off = bridge.onPlaceKeyboard(place);
  return () => {
    off();
    document.removeEventListener("focusin", focused, true);
    document.removeEventListener("focus", pageTookFocus, true);
    document.removeEventListener("focusout", pageTookFocus, true);
    window.removeEventListener("blur", pageTookFocus);
    document.removeEventListener("pointerup", choseInSidebar, true);
  };
}

/** For tests: forget every region and placement. */
export function resetKeyboardForTests(): void {
  regions.clear();
  lastFocused.clear();
  placement = undefined;
  askedPage = undefined;
  reported = undefined;
  report = () => undefined;
  landedAt = () => undefined;
  checked = () => undefined;
  pendingCheck?.();
  pendingCheck = undefined;
  missing = false;
  browserPage = () => undefined;
}
