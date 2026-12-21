/**
 * Where the browsers' pages are seen: the document's half of
 * `main/browser/tabViews.ts`.
 *
 * Each tab's page is a native view of main's over the window's document,
 * laid over the page slot of the pane that shows its tab (`BrowserPage.tsx`,
 * `PageSlot`). The document measures; main lays. Its rules:
 *
 * (a) **One message says every page on screen** (`browserPlaces`): its
 *     slot's rectangle and how it is shown, sent once per frame at most,
 *     and only when any of it changed. A page whose slot is gone, or whose
 *     region is hidden, is not in it: main hides it (or keeps it drawing
 *     where no one sees it, while an Agent works on it).
 * (b) **Nothing of the document can be seen over a live page, so a
 *     covered page is never live.** While anything floats
 *     (`window/floats.ts`: something shown in the float layer, or the
 *     Sidebar lifted over the content), every page on screen is `covered`:
 *     main hides its view at once, whether or not a still of it exists,
 *     and takes the still and sends it (`onBrowserStill`,
 *     `main/browser/tabViews.ts` rule f). Its place in this layer, under
 *     every region, is its cover: a plain surface of the page's canvas
 *     (`--browser-canvas`) at once, the still in it once it is drawn, so
 *     what floats is seen over it either way. Each page has its own cover
 *     and its own still, side by side or alone; a page that moves, or
 *     leaves the screen and comes back, has its still taken again. Heard
 *     in the task that drew the float, before its frame. The notices stand
 *     beside the pages instead (`pagePlacesNow`), so the pages stay live.
 *     Once nothing floats, the page is live again and its cover goes a
 *     moment later, under the view that came back.
 * (c) **The keys go to a page through main** (`page`, `focusBrowserPage`):
 *     the document cannot focus a view. Which page holds them is main's to
 *     say (`onBrowserPageFocus`, `window/keyboard.ts`).
 *
 * The layer is the first child of `<body>`, before the document's root, so
 * everything the regions draw paints over a still. A tab's pane leaves its
 * page slot transparent (`data-page-host-page`).
 */

import type {
  BrowserPlaceWire,
  BrowserPlacesWire,
  BrowserStillWire,
  BrowserTabRef,
  BrowserTargetUrlWire,
  ShellBridge,
} from "../../ipc/contract";
import { setStatusHint } from "../statusBar/registry";
import { floatLayer, floatsShown, watchFloats } from "../window/floats";

/** A page's place: its slot's rectangle, in the document's CSS pixels. */
export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface BrowserPlacesPorts {
  readonly bridge: Pick<
    ShellBridge,
    | "browserPlaces"
    | "onBrowserStill"
    | "focusBrowserPage"
    | "onBrowserTargetUrl"
  >;
  /** A tab's page came on screen live: the keys placed on its pane are its (`keyboard.ts`). */
  readonly shown?: (workspaceId: string, tab: number) => void;
  /** Whether anything floats now (`floats.ts`): the float layer shows something. */
  readonly floating?: () => boolean;
  /** Whether the Sidebar is lifted over the content now: a region, never in the layer. */
  readonly lifted?: () => boolean;
}

/** A browser page, as the keyboard places the keys in it. */
export interface BrowserPageHandle {
  readonly key: string;
  /** Whether it is on screen, live: the keys can be in it. */
  shown(): boolean;
  /** Ask main to put the keys in it. */
  focus(): void;
}

/**
 * Where the browsers' pages are on screen now, as last measured: what the
 * notices read to stand beside them rather than over one
 * (`toasts/besidePages.ts`).
 */
let pagePlaces: readonly Rect[] = [];
const pagePlacesHeard = new Set<() => void>();

/** The pages' places on screen now (`pagePlaces`). */
export function pagePlacesNow(): readonly Rect[] {
  return pagePlaces;
}

/** Hear the pages' places move. */
export function onPagePlaces(listener: () => void): () => void {
  pagePlacesHeard.add(listener);
  return () => {
    pagePlacesHeard.delete(listener);
  };
}

function setPagePlaces(next: readonly Rect[]): void {
  if (JSON.stringify(next) === JSON.stringify(pagePlaces)) return;
  pagePlaces = next;
  for (const listener of [...pagePlacesHeard]) listener();
}

/** How long a page's cover stays under it once it is live again: its view's first frame. */
export const STILL_LINGER_MS = 150;

function key(workspaceId: string, tab: number): string {
  return `${workspaceId}\n${String(tab)}`;
}

/** The status bar's source for the link under the pointer in a tab's page. */
function hintSource(workspaceId: string, tab: number): string {
  return `browser:${key(workspaceId, tab)}`;
}

/** The tab whose page a status bar source is (`hintSource`); none for another source. */
export function tabOfHintSource(
  source: string,
): { readonly workspaceId: string; readonly tab: number } | undefined {
  if (!source.startsWith("browser:")) return undefined;
  const [workspaceId, tab] = source.slice("browser:".length).split("\n");
  if (workspaceId === undefined || tab === undefined) return undefined;
  return { workspaceId, tab: Number(tab) };
}

function sameRect(a: Rect | undefined, b: Rect): boolean {
  return (
    a !== undefined &&
    a.x === b.x &&
    a.y === b.y &&
    a.width === b.width &&
    a.height === b.height
  );
}

/** A covered page's place in the layer: a plain surface, its still in it once drawn. */
interface Cover {
  readonly element: HTMLElement;
  rect: Rect;
  /** Its still, once drawn; none while it is the plain surface. */
  still?: HTMLImageElement;
  /** Its leaving, once its page is live again. */
  leaving?: ReturnType<typeof setTimeout>;
}

function placeAt(element: HTMLElement, rect: Rect): void {
  element.style.left = `${String(rect.x)}px`;
  element.style.top = `${String(rect.y)}px`;
  element.style.width = `${String(rect.width)}px`;
  element.style.height = `${String(rect.height)}px`;
}

export class BrowserPlaces {
  private readonly slots = new Map<
    string,
    { readonly workspaceId: string; readonly tab: number; element: HTMLElement }
  >();
  private readonly covers = new Map<string, Cover>();
  /** How each page on screen was last said to be shown. */
  private readonly shows = new Map<string, BrowserPlaceWire["show"]>();
  private said: string | undefined;
  private frame: number | undefined;
  private readonly resized = new ResizeObserver(() => {
    this.place();
  });
  private readonly mutated = new MutationObserver(() => {
    // Something was drawn or went: a page's place may have moved.
    if (this.slots.size > 0) this.place();
  });
  /** Whether anything floated when the pages were last laid. */
  private floated = false;
  private readonly stops: (() => void)[] = [];

  constructor(
    readonly layer: HTMLElement,
    private readonly ports: BrowserPlacesPorts,
  ) {
    this.stops.push(
      ports.bridge.onBrowserStill((still) => {
        this.stillCame(still);
      }),
      ports.bridge.onBrowserTargetUrl((target: BrowserTargetUrlWire) => {
        setStatusHint(
          hintSource(target.workspaceId, target.tab),
          target.url === "" ? undefined : target.url,
        );
      }),
    );
    // A float shown or gone: every page laid again at once, in the task
    // that drew it, so a still is asked for before the float's frame.
    this.stops.push(
      watchFloats(floatLayer(document), () => {
        if (this.slots.size > 0 && this.floating() !== this.floated)
          this.measure();
      }),
    );
    this.mutated.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: [
        "class",
        "style",
        "hidden",
        "data-hidden",
        "data-lifted",
      ],
    });
    const onResize = () => {
      this.place();
    };
    window.addEventListener("resize", onResize);
    this.stops.push(() => {
      window.removeEventListener("resize", onResize);
    });
  }

  /**
   * A tab's page slot, in the pane that shows it: where its page is seen.
   * `undefined` when the slot went (its pane closed, or shows it no more).
   */
  slot(
    workspaceId: string,
    tab: number,
    element: HTMLElement | undefined,
  ): void {
    const id = key(workspaceId, tab);
    const was = this.slots.get(id);
    if (was?.element === element) return;
    if (was !== undefined) this.resized.unobserve(was.element);
    this.slots.delete(id);
    if (element !== undefined) {
      this.slots.set(id, { workspaceId, tab, element });
      this.resized.observe(element);
    } else setStatusHint(hintSource(workspaceId, tab), undefined);
    this.place();
  }

  /** A tab's page, for the keyboard (`keyboard.ts`). */
  page(workspaceId: string, tab: number): BrowserPageHandle {
    const id = key(workspaceId, tab);
    return {
      key: id,
      shown: () => this.shows.get(id) === "live",
      focus: () => {
        const page: BrowserTabRef = { workspaceId, tab };
        this.ports.bridge.focusBrowserPage(page);
      },
    };
  }

  /** Lay the pages again at the next frame: something of the layout moved. */
  place(): void {
    if (this.frame !== undefined) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = undefined;
      this.measure();
    });
  }

  /** Rule (b): whether anything floats now. */
  private floating(): boolean {
    if (this.ports.lifted?.() === true) return true;
    return (this.ports.floating ?? (() => floatsShown(floatLayer(document))))();
  }

  /** Rules (a) and (b): every page on screen, where and how it is seen. */
  private measure(): void {
    if (this.frame !== undefined) {
      cancelAnimationFrame(this.frame);
      this.frame = undefined;
    }
    const floats = this.slots.size > 0 && this.floating();
    this.floated = floats;
    const pages: BrowserPlaceWire[] = [];
    const cameLive: { workspaceId: string; tab: number }[] = [];
    const onScreen = new Set<string>();
    for (const [id, slot] of this.slots) {
      if (slot.element.closest(".region[data-hidden]") !== null) continue;
      const box = slot.element.getBoundingClientRect();
      if (box.width <= 0 || box.height <= 0) continue;
      const rect: Rect = {
        x: Math.round(box.left),
        y: Math.round(box.top),
        width: Math.round(box.width),
        height: Math.round(box.height),
      };
      onScreen.add(id);
      let show: BrowserPlaceWire["show"] = "live";
      if (floats) {
        this.cover(id, rect);
        show = "covered";
      } else this.leave(id, rect);
      if (show === "live" && this.shows.get(id) !== "live")
        cameLive.push({ workspaceId: slot.workspaceId, tab: slot.tab });
      this.shows.set(id, show);
      pages.push({ workspaceId: slot.workspaceId, tab: slot.tab, rect, show });
    }
    for (const id of [...this.shows.keys()])
      if (!onScreen.has(id)) {
        this.shows.delete(id);
        this.drop(id);
      }
    setPagePlaces(pages.map((one) => one.rect));
    const wire: BrowserPlacesWire = { pages };
    const said = JSON.stringify(wire);
    if (said !== this.said) {
      this.said = said;
      this.ports.bridge.browserPlaces(wire);
    }
    for (const one of cameLive) this.ports.shown?.(one.workspaceId, one.tab);
  }

  /**
   * Rule (b): a covered page's cover at its place, at once. One that moved
   * is the plain surface again until the still taken for its new place
   * comes: a still is of one place only.
   */
  private cover(id: string, rect: Rect): void {
    const was = this.covers.get(id);
    if (was !== undefined) {
      if (was.leaving !== undefined) {
        clearTimeout(was.leaving);
        delete was.leaving;
      }
      if (sameRect(was.rect, rect)) return;
      was.rect = rect;
      placeAt(was.element, rect);
      was.still?.remove();
      delete was.still;
      return;
    }
    const element = document.createElement("div");
    element.className = "browser-still";
    placeAt(element, rect);
    this.covers.set(id, { element, rect });
    this.layer.append(element);
  }

  /** A page's still came: drawn in its cover, if it is still covered at the place it was taken for. */
  private stillCame(wire: BrowserStillWire): void {
    const id = key(wire.workspaceId, wire.tab);
    const cover = this.covers.get(id);
    if (
      cover === undefined ||
      cover.leaving !== undefined ||
      this.shows.get(id) !== "covered" ||
      !sameRect(cover.rect, wire.rect)
    )
      return;
    const image = document.createElement("img");
    image.alt = "";
    image.src = wire.url;
    image.decode().then(
      () => {
        // Moved, gone or live again meanwhile: not this place's.
        if (this.covers.get(id) !== cover || !sameRect(cover.rect, wire.rect))
          return;
        cover.still?.remove();
        cover.still = image;
        cover.element.append(image);
      },
      (error: unknown) => {
        // Said, not hidden: the page stays the plain surface while covered.
        console.error(
          `[devhub] browser: tab ${String(wire.tab)}'s still could not be drawn (${String(error)}); its place stays a plain surface until the page is live again.`,
        );
      },
    );
  }

  /** The page is live again: its cover goes once the view is over it, at once if it is elsewhere. */
  private leave(id: string, rect: Rect): void {
    const cover = this.covers.get(id);
    if (cover === undefined) return;
    if (!sameRect(cover.rect, rect)) {
      this.drop(id);
      return;
    }
    if (cover.leaving !== undefined) return;
    cover.leaving = setTimeout(() => {
      if (this.covers.get(id) === cover) this.drop(id);
    }, STILL_LINGER_MS);
  }

  private drop(id: string): void {
    const cover = this.covers.get(id);
    if (cover === undefined) return;
    if (cover.leaving !== undefined) clearTimeout(cover.leaving);
    cover.element.remove();
    this.covers.delete(id);
  }

  dispose(): void {
    for (const stop of this.stops) stop();
    this.resized.disconnect();
    this.mutated.disconnect();
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    for (const id of [...this.covers.keys()]) this.drop(id);
    for (const slot of this.slots.values())
      setStatusHint(hintSource(slot.workspaceId, slot.tab), undefined);
    this.slots.clear();
    setPagePlaces([]);
    this.ports.bridge.browserPlaces({ pages: [] });
  }
}
