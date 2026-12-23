/**
 * Where the browsers' pages are seen: the document's half of
 * `main/browser/tabViews.ts`.
 *
 * Each tab's page is a native view of main's over the window's document,
 * laid over the page slot of the pane that shows its tab (`BrowserPage.tsx`,
 * `PageSlot`). The document measures; main lays. Its rules:
 *
 * (a) **One message says every page on screen** (`browserPlaces`): its
 *     slot's rectangle, its card's radius and how it is shown, sent once per frame at most,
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
 *     (`--browser-canvas`) at once, or the page's last still if that was of
 *     this size, and its own still in it once it is drawn, so
 *     what floats is seen over it either way. Each page has its own cover
 *     and its own still, side by side or alone; a page that moves, or
 *     leaves the screen and comes back, has its still taken again. Heard
 *     in the task that drew the float, before its frame. The notices stand
 *     beside the pages instead (`pagePlacesNow`), so the pages stay live.
 *     Once nothing floats, the page is live again and its cover goes a
 *     moment later, under the view that came back.
 * (c) **The keys go to a page through main** (`page`, `focusBrowserPage`):
 *     the document cannot focus a view. Which page holds them is main's to
 *     say (`onBrowserPageFocus`, `window/keyboard.ts`). A page that has not
 *     come yet (`data-awaited` on its slot) is not on screen for them: they
 *     are its as it comes.
 *
 * The layer is the first child of `<body>`, before the document's root, so
 * everything the regions draw paints over a still. A tab's pane leaves its
 * page slot transparent (`data-page-host-page`).
 */

import { failureText } from "../../model/failure";
import { Listeners } from "../../model/listeners";
import { placedAt, sameRect, type LayoutRect } from "../../model/geometry";
import type { ShellBridge } from "../../ipc/contract";
import type {
  BrowserPlaceWire,
  BrowserPlacesWire,
  BrowserStillWire,
  BrowserTabRef,
  BrowserTargetUrlWire,
} from "../../ipc/browser";
import { setStatusHint } from "../statusBar/registry";
import { floatLayer, floatsShown, watchFloats } from "../window/floats";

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
let pagePlaces: readonly LayoutRect[] = [];
const pagePlacesHeard = new Listeners<() => void>();

/** The pages' places on screen now (`pagePlaces`). */
export function pagePlacesNow(): readonly LayoutRect[] {
  return pagePlaces;
}

/** Hear the pages' places move. */
export function onPagePlaces(listener: () => void): () => void {
  return pagePlacesHeard.add(listener);
}

function setPagePlaces(next: readonly LayoutRect[]): void {
  if (JSON.stringify(next) === JSON.stringify(pagePlaces)) return;
  pagePlaces = next;
  pagePlacesHeard.tell();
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

/** A covered page's place in the layer: a plain surface, its still in it once drawn. */
interface Cover {
  readonly element: HTMLElement;
  rect: LayoutRect;
  /** Its still, once drawn; none while it is the plain surface. */
  still?: HTMLImageElement;
  /** Its leaving, once its page is live again. */
  leaving?: ReturnType<typeof setTimeout>;
}

/** How far the card a page is in is rounded (`document.css`): the one place that says it. */
function radiusOf(card: Element): number {
  return Number.parseFloat(getComputedStyle(card).borderBottomRightRadius) || 0;
}

export class BrowserPlaces {
  private readonly slots = new Map<
    string,
    { readonly workspaceId: string; readonly tab: number; element: HTMLElement }
  >();
  private readonly covers = new Map<string, Cover>();
  /** Each page's last still, for its next cover of that size to begin with. */
  private readonly lastStills = new Map<
    string,
    { readonly image: HTMLImageElement; readonly rect: LayoutRect }
  >();
  /** The pages with a place on screen, and whether each is live there: come, and not covered. */
  private readonly live = new Map<string, boolean>();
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
        "data-awaited",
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
    } else {
      this.lastStills.delete(id);
      setStatusHint(hintSource(workspaceId, tab), undefined);
    }
    this.place();
  }

  /** A tab's page, for the keyboard (`keyboard.ts`). */
  page(workspaceId: string, tab: number): BrowserPageHandle {
    const id = key(workspaceId, tab);
    return {
      key: id,
      shown: () => this.live.get(id) === true,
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
      const card = slot.element.closest(".region");
      const rect: LayoutRect = {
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
      const live =
        show === "live" && !slot.element.hasAttribute("data-awaited");
      if (live && this.live.get(id) !== true)
        cameLive.push({ workspaceId: slot.workspaceId, tab: slot.tab });
      this.live.set(id, live);
      pages.push({
        workspaceId: slot.workspaceId,
        tab: slot.tab,
        rect,
        radius: card === null ? 0 : radiusOf(card),
        show,
      });
    }
    for (const id of [...this.live.keys()])
      if (!onScreen.has(id)) {
        this.live.delete(id);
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
   * has its last still until the one taken for its new place comes, and one
   * of another size is the plain surface again: a still is never scaled.
   */
  private cover(id: string, rect: LayoutRect): void {
    const was = this.covers.get(id);
    if (was !== undefined) {
      if (was.leaving !== undefined) {
        clearTimeout(was.leaving);
        delete was.leaving;
      }
      if (sameRect(was.rect, rect)) return;
      was.rect = rect;
      Object.assign(was.element.style, placedAt(rect));
      this.beginStill(id, was);
      return;
    }
    const element = document.createElement("div");
    element.className = "browser-still";
    Object.assign(element.style, placedAt(rect));
    const cover: Cover = { element, rect };
    this.covers.set(id, cover);
    this.beginStill(id, cover);
    this.layer.append(element);
  }

  /** What a cover shows until its own still comes: the page's last one, at its size. */
  private beginStill(id: string, cover: Cover): void {
    const last = this.lastStills.get(id);
    cover.still?.remove();
    delete cover.still;
    if (
      last === undefined ||
      last.rect.width !== cover.rect.width ||
      last.rect.height !== cover.rect.height
    )
      return;
    cover.still = last.image;
    cover.element.append(last.image);
  }

  /** A page's still came: drawn in its cover, if it is still covered at the place it was taken for. */
  private stillCame(wire: BrowserStillWire): void {
    const id = key(wire.workspaceId, wire.tab);
    const cover = this.covers.get(id);
    if (
      cover === undefined ||
      cover.leaving !== undefined ||
      this.live.get(id) !== false ||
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
        this.lastStills.set(id, { image, rect: wire.rect });
      },
      (error: unknown) => {
        // Said, not hidden: the page stays the plain surface while covered.
        console.error(
          `[devhub] browser: tab ${String(wire.tab)}'s still could not be drawn (${failureText(error)}); its place stays a plain surface until the page is live again.`,
        );
      },
    );
  }

  /** The page is live again: its cover goes once the view is over it, at once if it is elsewhere. */
  private leave(id: string, rect: LayoutRect): void {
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
