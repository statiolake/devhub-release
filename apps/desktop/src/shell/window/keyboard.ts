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
 */

import type { ChildIdentity } from "../../model/windowLayout";
import { inCommandLine } from "../../editor/page/lineLayer";
import type {
  ContentFocusWire,
  FocusedRegionWire,
  KeyboardPlacementWire,
} from "../../ipc/contract";

/** The key a region is registered and marked by (`data-region-key`). */
export function regionKey(identity: ChildIdentity): string {
  switch (identity.kind) {
    case "workspaceTerminal":
      return `workspaceTerminal:${identity.editorKey}`;
    case "side":
    case "browserPage":
    case "editor":
      return `${identity.kind}:${identity.workspaceId}`;
    default:
      return identity.kind;
  }
}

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
/** The webview of each Workspace's browser page shown now (`webviewLayer.ts`). */
let browserPage: (workspaceId: string) => HTMLElement | undefined = () =>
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

/** The browser's page of a Workspace, for a placement on it. */
export function setBrowserPages(
  find: (workspaceId: string) => HTMLElement | undefined,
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
export function place(next: KeyboardPlacementWire): void {
  placing = true;
  try {
    land(next);
  } finally {
    placing = false;
  }
}

function land(next: KeyboardPlacementWire): void {
  const same =
    placement !== undefined &&
    regionKey(placement.identity) === regionKey(next.identity);
  placement = next;
  // The command line (`editor/page/lineLayer.ts`) is typed in for what
  // has the keys: it keeps them while the keyboard stays there. Placed
  // elsewhere, they go, and the line closes.
  if (same && inCommandLine(document.activeElement)) return;
  const identity = next.identity;
  if (identity.kind === "browserPage") {
    browserPage(identity.workspaceId)?.focus();
    return;
  }
  const region = regions.get(regionKey(identity));
  if (region === undefined) return;
  if (region.element.contains(document.activeElement)) return;
  focusWithin(region.element);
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
        onBoard: target.closest(".orchestrator-board") !== null,
        terminal: target.matches(".control-input"),
      };
    case "workspaceTerminal":
      return { kind: "workspaceTerminal" };
    case "side":
      return {
        kind: "side",
        workspaceId: identity.workspaceId,
        part:
          target.closest("[data-side-page]") !== null ||
          target.tagName === "WEBVIEW"
            ? "page"
            : "chrome",
      };
    case "browserPage":
      return { kind: "side", workspaceId: identity.workspaceId, part: "page" };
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
  // A browser's page: its webview is in the layer under the regions, not in
  // the right area's region (`webviewLayer.ts`).
  const workspace =
    target.tagName === "WEBVIEW"
      ? (target as HTMLElement).dataset["workspace"]
      : undefined;
  if (workspace !== undefined) {
    say({ kind: "side", workspaceId: workspace, part: "page" });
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
}): () => void {
  report = (focus) => {
    bridge.contentFocused(focus);
  };
  document.addEventListener("focusin", focused, true);
  document.addEventListener("pointerup", choseInSidebar, true);
  const off = bridge.onPlaceKeyboard(place);
  return () => {
    off();
    document.removeEventListener("focusin", focused, true);
    document.removeEventListener("pointerup", choseInSidebar, true);
  };
}

/** For tests: forget every region and placement. */
export function resetKeyboardForTests(): void {
  regions.clear();
  lastFocused.clear();
  placement = undefined;
  reported = undefined;
  report = () => undefined;
  browserPage = () => undefined;
}
