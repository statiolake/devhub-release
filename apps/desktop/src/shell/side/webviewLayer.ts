/**
 * The browsers' pages: one `<webview>` per tab of every Workspace's
 * browser, in a layer of their own under every region of the window's
 * document, placed by CSS over the right area's page slot.
 *
 * Main decides the tabs and the partition each is in (`BrowserGuestsWire`,
 * `main/browser/webviews.ts`); this layer holds an element for each, and
 * says when its guest is there (`browserGuestAttached`), which is when main
 * takes it as the tab's page. Two rules are this module's:
 *
 * (a) **A webview is never moved in the document.** Chromium destroys the
 *     guest when its element leaves the document, so an element is
 *     appended to the layer once and removed once, when its tab closes, and
 *     nothing else here touches the layer's children. Not React's: React
 *     reorders children by moving them.
 * (b) **A webview is never `display: none`, nor transparent.** A guest
 *     that is not laid out stops painting, and a screenshot of it never
 *     comes back; one that is laid out but not drawn (`opacity: 0`) runs its
 *     frames at a few a second (measured). A tab not on screen is laid out
 *     at its slot's size under the shell region's ground, drawn there
 *     unseen, and takes no input.
 *
 * A page's zoom is its element's CSS `zoom` (`main/browser/zoom.ts`):
 * Chromium hands it to the guest as its device scale, so the page is laid
 * out and drawn at it from its first frame (measured: the renderer's own
 * `webFrame.setZoomFactor` left a new guest's first document at 1 until
 * something else changed its size). A zoomed element's own lengths are
 * zoomed too, so its rectangle is given in its zoom's pixels.
 *
 * The layer is the first child of `<body>`, before the document's root, so
 * everything the regions draw paints over a page: a menu, a sheet, a toast,
 * a divider's line and its grab. The right area leaves its page slot
 * transparent (`data-side-page`), and that is where the page is seen.
 */

import type { BrowserGuestsWire, ShellBridge } from "../../ipc/contract";
import { toAppError } from "../failure";

interface Guest {
  readonly workspaceId: string;
  readonly tab: number;
  readonly element: HTMLElement & { getWebContentsId?: () => number };
  zoom: number;
}

/** Where a page is laid out: its slot's rectangle, in the window. */
interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface WebviewLayerPorts {
  readonly bridge: Pick<
    ShellBridge,
    | "browserGuestAttached"
    | "browserPageClosed"
    | "onBrowserGuests"
    | "raiseFailure"
  >;
}

/**
 * Where a page whose Workspace's slot was never on screen is laid out: the
 * size a browser's page is usually shown at, so its first frame is not a
 * webview's default 300×150.
 */
const UNSLOTTED: Rect = { x: 0, y: 0, width: 1280, height: 800 };

/** How many turns of the event loop an attached element may take to say its guest's id. */
const ATTACH_TRIES = 100;

function key(workspaceId: string, tab: number): string {
  return `${workspaceId}\n${String(tab)}`;
}

export class WebviewLayer {
  private readonly guests = new Map<string, Guest>();
  private readonly shown = new Map<string, number>();
  private readonly slots = new Map<string, HTMLElement>();
  private readonly lastRect = new Map<string, Rect>();
  private readonly resized = new ResizeObserver(() => {
    this.place();
  });
  private readonly stop: () => void;

  constructor(
    readonly layer: HTMLElement,
    private readonly ports: WebviewLayerPorts,
  ) {
    this.stop = ports.bridge.onBrowserGuests((wire) => {
      this.guestsChanged(wire);
    });
  }

  /** Main's word on one Workspace's tabs: make, keep or end their webviews. */
  private guestsChanged(wire: BrowserGuestsWire): void {
    const wanted = new Map(
      wire.guests.map((guest) => [key(wire.workspaceId, guest.tab), guest]),
    );
    for (const [id, guest] of [...this.guests]) {
      if (guest.workspaceId !== wire.workspaceId || wanted.has(id)) continue;
      this.guests.delete(id);
      // Its tab closed: the element leaves, and its page ends with it.
      guest.element.remove();
    }
    for (const [id, want] of wanted) {
      const had = this.guests.get(id);
      if (had === undefined)
        this.guests.set(id, this.make(wire.workspaceId, want));
      else had.zoom = want.zoom;
    }
    if (wire.shown === undefined) this.shown.delete(wire.workspaceId);
    else this.shown.set(wire.workspaceId, wire.shown);
    this.place();
  }

  private make(
    workspaceId: string,
    want: BrowserGuestsWire["guests"][number],
  ): Guest {
    const element = document.createElement("webview") as Guest["element"];
    // The partition, and the empty page: what the guest may be is main's
    // (`will-attach-webview`), and what it loads is main's too. A webview
    // makes its guest only once it has a `src` (measured: with none it
    // stays unattached), so it is given the one main allows.
    element.setAttribute("partition", want.partition);
    element.setAttribute("src", "about:blank");
    element.dataset["workspace"] = workspaceId;
    element.dataset["tab"] = String(want.tab);
    element.className = "browser-page";
    // Attached: the element says its guest's id a moment after its
    // `did-attach` (measured: `getWebContentsId` throws in the event
    // itself).
    element.addEventListener(
      "did-attach",
      () => {
        let tries = 0;
        const report = (): void => {
          let id: number;
          try {
            id = element.getWebContentsId!();
          } catch (error) {
            tries += 1;
            if (tries > ATTACH_TRIES) throw error;
            setTimeout(report, 0);
            return;
          }
          this.ports.bridge
            .browserGuestAttached({
              workspaceId,
              tab: want.tab,
              webContentsId: id,
            })
            .catch((error: unknown) => {
              this.ports.bridge.raiseFailure(toAppError(error));
            });
        };
        report();
      },
      { once: true },
    );
    element.addEventListener("close", () => {
      // The page closed itself (`window.close()`): its tab goes.
      this.ports.bridge
        .browserPageClosed({ workspaceId, tab: want.tab })
        .catch((error: unknown) => {
          this.ports.bridge.raiseFailure(toAppError(error));
        });
    });
    const guest: Guest = {
      workspaceId,
      tab: want.tab,
      element,
      zoom: want.zoom,
    };
    this.hide(element);
    // Laid out at its zoom before it is in the document: its guest's
    // first frame is drawn at it.
    this.lay(guest);
    this.layer.append(element);
    return guest;
  }

  /**
   * A Workspace's right area's page slot: where its page is seen. `undefined`
   * when the slot went (another tab of the area in front).
   */
  slot(workspaceId: string, element: HTMLElement | undefined): void {
    const was = this.slots.get(workspaceId);
    if (was === element) return;
    if (was !== undefined) this.resized.unobserve(was);
    if (element === undefined) this.slots.delete(workspaceId);
    else {
      this.slots.set(workspaceId, element);
      this.resized.observe(element);
    }
    this.place();
  }

  /** The webview of a Workspace's page on screen, for the keyboard. */
  page(workspaceId: string): HTMLElement | undefined {
    const tab = this.shown.get(workspaceId);
    if (tab === undefined) return undefined;
    return this.guests.get(key(workspaceId, tab))?.element;
  }

  /**
   * Lay every webview out again: the regions moved (a divider, the window's
   * size, the strip's height) or one came or went. A page is seen while its
   * Workspace's slot is there (its right area shows the browser), its region
   * is on screen, and it is the tab main says is shown.
   */
  place(): void {
    for (const [workspaceId, slot] of this.slots) {
      const box = slot.getBoundingClientRect();
      if (box.width > 0 && box.height > 0)
        this.lastRect.set(workspaceId, {
          x: box.left,
          y: box.top,
          width: box.width,
          height: box.height,
        });
    }
    for (const guest of this.guests.values()) {
      const rect = this.lastRect.get(guest.workspaceId);
      this.lay(guest);
      const slot = this.slots.get(guest.workspaceId);
      const seen =
        rect !== undefined &&
        slot !== undefined &&
        slot.closest(".region[data-hidden]") === null &&
        this.shown.get(guest.workspaceId) === guest.tab;
      if (seen) this.show(guest.element);
      else this.hide(guest.element);
    }
  }

  /** Its rectangle (its slot's, else `UNSLOTTED`), at its zoom. */
  private lay(guest: Guest): void {
    const at = this.lastRect.get(guest.workspaceId) ?? UNSLOTTED;
    const zoom = guest.zoom;
    const style = guest.element.style;
    style.setProperty("zoom", String(zoom));
    style.left = `${String(at.x / zoom)}px`;
    style.top = `${String(at.y / zoom)}px`;
    style.width = `${String(at.width / zoom)}px`;
    style.height = `${String(at.height / zoom)}px`;
  }

  private show(element: HTMLElement): void {
    element.removeAttribute("data-hidden");
  }

  /** Rule (b): laid out and drawn under the ground, taking no input. */
  private hide(element: HTMLElement): void {
    if (element === document.activeElement) element.blur();
    element.setAttribute("data-hidden", "");
  }

  dispose(): void {
    this.stop();
    this.resized.disconnect();
    for (const guest of this.guests.values()) guest.element.remove();
    this.guests.clear();
  }
}
