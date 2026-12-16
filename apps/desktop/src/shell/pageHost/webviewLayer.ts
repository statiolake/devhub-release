/**
 * The browsers' pages: one `<webview>` per tab of every Workspace's
 * browser, in a layer of their own under every region of the window's
 * document, placed by CSS over the page slot of the pane that shows its
 * tab (`BrowserPage.tsx`).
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
 *     at its slot's size under the shell region's ground and takes no
 *     input. It is not drawn there (`visibility: hidden`, `document.css`):
 *     Chromium takes its frame as hidden and it draws nothing, so a dozen
 *     kept pages cost nothing (measured: 16 % of a core each for a busy page
 *     drawn unseen, 1 % hidden). One an Agent operates (`operated`,
 *     `main/browser/agentHold.ts`) is drawn there, at its rate. Shown again,
 *     a page is seen at once with its last frame and draws on from it.
 * (c) **A page leaves the screen once what replaces it is on it.** A pane
 *     that goes to another of its tabs keeps its slot (its region is the
 *     pane's, `regionPage`), which is said gone for the old tab and come
 *     for the new one; a page is seen over a slot only once the layer has
 *     laid it there, and hidden as its slot went, the old page left the
 *     pane empty until then (measured: 15 to 33 ms when each tab was a
 *     region of its own), which is a flicker on every switch. So a page
 *     whose slot went stays where it was, taking no input, until a page
 *     is seen over its place, and no longer than
 *     `HAND_OVER_MS` (its pane closed: nothing comes), nor once anything
 *     of the layout moved (it would stand where no pane is). The page that
 *     comes is drawn already (b), at the size its browser is seen at.
 * (d) **A page is where the layout of this moment has room for it** (#243).
 *     One seen is over its own slot as measured now. One not seen is unseen
 *     only where the ground paints (`ground`): outside it (the band the
 *     status bar stands in, which has no ground of its own) a kept page
 *     showed through. So it is laid out over a slot its Workspace's
 *     browser has now, else where it was last seen if the ground still
 *     covers that, else at the ground's corner, no larger than the ground.
 *     A remembered rectangle gives a size, never a place the ground of
 *     now does not cover.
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
 * a divider's line and its grab. A tab's pane leaves its page slot
 * transparent (`data-page-host-page`), and that is where the page is seen.
 */

import type { BrowserGuestsWire, ShellBridge } from "../../ipc/contract";
import { toAppError } from "../failure";
import { setStatusHint } from "../statusBar/registry";

interface Guest {
  readonly workspaceId: string;
  readonly tab: number;
  readonly element: HTMLElement & { getWebContentsId?: () => number };
  zoom: number;
}

/** Where a page is laid out: its slot's rectangle, in the window. */
export interface Rect {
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
  /** A tab's page came on screen: the keys placed on its pane are its (`keyboard.ts`). */
  readonly shown?: (workspaceId: string, tab: number) => void;
  /**
   * What the shell's ground covers now, in the window: a page kept there
   * is not seen (rule d).
   */
  readonly ground: () => Rect;
}

/**
 * Where a page whose slot was never on screen is laid out: the size a
 * browser's page is usually shown at, so its first frame is not a
 * webview's default 300×150.
 */
const UNSLOTTED: Rect = { x: 0, y: 0, width: 1280, height: 800 };

/**
 * How long a page whose slot went waits for the page that replaces it
 * (rule c): several frames, and short enough that a pane that closed is
 * not seen to keep its page.
 */
export const HAND_OVER_MS = 120;

/** How many turns of the event loop an attached element may take to say its guest's id. */
const ATTACH_TRIES = 100;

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

function same(a: Rect, b: Rect): boolean {
  return (
    a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
  );
}

function covers(ground: Rect, rect: Rect): boolean {
  return (
    rect.x >= ground.x &&
    rect.y >= ground.y &&
    rect.x + rect.width <= ground.x + ground.width &&
    rect.y + rect.height <= ground.y + ground.height
  );
}

/** Rule (d): `rect` if the ground covers it, else its size at the ground's corner, cut to the ground. */
function under(ground: Rect, rect: Rect): Rect {
  if (covers(ground, rect)) return rect;
  return {
    x: ground.x,
    y: ground.y,
    width: Math.min(rect.width, ground.width),
    height: Math.min(rect.height, ground.height),
  };
}

function overlap(a: Rect, b: Rect): boolean {
  return (
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height
  );
}

export class WebviewLayer {
  private readonly guests = new Map<string, Guest>();
  /** The tabs whose page shows nothing, by key: their panes say why instead. */
  private readonly troubled = new Set<string>();
  private readonly slots = new Map<string, HTMLElement>();
  private readonly lastRect = new Map<string, Rect>();
  /** Where each Workspace's browser was last seen: the size of a page never seen. */
  private readonly lastSeenAt = new Map<string, Rect>();
  /** The ground at the last placing: a change of it is a change of the layout. */
  private lastGround: Rect | undefined;
  /** The pages waiting for what replaces them (rule c), each with its limit. */
  private readonly handingOver = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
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
      setStatusHint(hintSource(guest.workspaceId, guest.tab), undefined);
      this.handedOver(id);
      // Its tab closed: the element leaves, and its page ends with it.
      guest.element.remove();
    }
    for (const [id, want] of wanted) {
      const had = this.guests.get(id);
      const guest = had ?? this.make(wire.workspaceId, want);
      if (had === undefined) this.guests.set(id, guest);
      else had.zoom = want.zoom;
      guest.element.toggleAttribute("data-operated", want.operated === true);
    }
    for (const id of [...this.troubled])
      if (id.startsWith(`${wire.workspaceId}\n`)) this.troubled.delete(id);
    for (const [id, want] of wanted)
      if (want.problem === true) this.troubled.add(id);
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
    // The link under the pointer in its page: where it leads, in the
    // window's status bar (empty when the pointer leaves the link).
    element.addEventListener("update-target-url", (event) => {
      setStatusHint(
        hintSource(workspaceId, want.tab),
        (event as Event & { readonly url: string }).url,
      );
    });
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
    element.setAttribute("data-hidden", "");
    // Laid out at its zoom before it is in the document: its guest's
    // first frame is drawn at it.
    this.lay(
      guest,
      under(this.ports.ground(), this.lastSeenAt.get(workspaceId) ?? UNSLOTTED),
    );
    this.layer.append(element);
    return guest;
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
    if (was === element) return;
    if (was !== undefined) this.resized.unobserve(was);
    // The slot that came last is last: where its browser is seen now.
    this.slots.delete(id);
    if (element !== undefined) {
      this.slots.set(id, element);
      this.resized.observe(element);
    }
    this.place();
  }

  /** A tab's webview, for the keyboard. */
  page(workspaceId: string, tab: number): HTMLElement | undefined {
    return this.guests.get(key(workspaceId, tab))?.element;
  }

  /**
   * Lay every webview out again: the regions moved (a divider, the window's
   * size, a pane) or one came or went. A page is seen while its tab's slot
   * is there (a pane shows the tab), that pane's region is on screen, and
   * its page shows something (`troubled`).
   */
  place(): void {
    const ground = this.ports.ground();
    // The layout moved: the ground did, or a slot that was measured before.
    let moved = this.lastGround !== undefined && !same(this.lastGround, ground);
    this.lastGround = ground;
    /** Each Workspace's browser slots as they are now: where its unseen pages are. */
    const now = new Map<string, Rect[]>();
    for (const [id, slot] of this.slots) {
      const box = slot.getBoundingClientRect();
      if (box.width <= 0 || box.height <= 0) continue;
      const rect = {
        x: box.left,
        y: box.top,
        width: box.width,
        height: box.height,
      };
      const was = this.lastRect.get(id);
      if (was !== undefined && !same(was, rect)) moved = true;
      this.lastRect.set(id, rect);
      const guest = this.guests.get(id);
      if (guest === undefined) continue;
      this.lastSeenAt.set(guest.workspaceId, rect);
      now.set(guest.workspaceId, [...(now.get(guest.workspaceId) ?? []), rect]);
    }
    const seen = new Map<string, Rect>();
    for (const id of this.guests.keys()) {
      const rect = this.lastRect.get(id);
      const slot = this.slots.get(id);
      if (
        rect !== undefined &&
        slot !== undefined &&
        slot.closest(".region[data-hidden]") === null &&
        !this.troubled.has(id)
      )
        seen.set(id, rect);
    }
    // Rule (c): on screen with its slot gone, a page waits where it was for
    // the page that comes over its place. One whose pane draws its problem
    // over it has nothing coming, and one in a layout that moved has no
    // place: they go now.
    const held = new Map<string, Rect>();
    for (const [id, guest] of this.guests) {
      if (seen.has(id)) continue;
      const rect = this.lastRect.get(id);
      if (
        !moved &&
        !guest.element.hasAttribute("data-hidden") &&
        !this.troubled.has(id) &&
        rect !== undefined &&
        covers(ground, rect) &&
        ![...seen.values()].some((other) => overlap(rect, other))
      )
        held.set(id, rect);
    }
    // What comes is on screen before what goes leaves it.
    for (const [id, guest] of this.guests) {
      const at = seen.get(id) ?? held.get(id);
      if (at !== undefined) {
        this.lay(guest, at);
        if (seen.has(id)) this.show(guest);
        continue;
      }
      // Rule (d): unseen, under the ground of now. Over the slot it left if
      // that is still one of its browser's, else over the last of them.
      const was = this.lastRect.get(id);
      const slots = now.get(guest.workspaceId) ?? [];
      this.lay(
        guest,
        under(
          ground,
          (was !== undefined && slots.some((one) => same(one, was))
            ? was
            : slots.at(-1)) ??
            was ??
            this.lastSeenAt.get(guest.workspaceId) ??
            UNSLOTTED,
        ),
      );
    }
    for (const [id, guest] of this.guests) {
      if (seen.has(id)) continue;
      if (!held.has(id)) {
        this.hide(guest);
        continue;
      }
      guest.element.style.pointerEvents = "none";
      if (!this.handingOver.has(id))
        this.handingOver.set(
          id,
          setTimeout(() => {
            // Unseen from here: under the ground, as every kept page.
            this.hide(guest);
            this.place();
          }, HAND_OVER_MS),
        );
    }
  }

  /** A page waits for its replacement no longer. */
  private handedOver(id: string): void {
    clearTimeout(this.handingOver.get(id));
    this.handingOver.delete(id);
  }

  /** Its rectangle, at its zoom. */
  private lay(guest: Guest, at: Rect): void {
    const zoom = guest.zoom;
    const style = guest.element.style;
    style.setProperty("zoom", String(zoom));
    style.left = `${String(at.x / zoom)}px`;
    style.top = `${String(at.y / zoom)}px`;
    style.width = `${String(at.width / zoom)}px`;
    style.height = `${String(at.height / zoom)}px`;
  }

  private show(guest: Guest): void {
    this.handedOver(key(guest.workspaceId, guest.tab));
    guest.element.style.pointerEvents = "";
    if (!guest.element.hasAttribute("data-hidden")) return;
    guest.element.removeAttribute("data-hidden");
    this.ports.shown?.(guest.workspaceId, guest.tab);
  }

  /** Rule (b): laid out under the ground, taking no input; drawn there only while held. */
  private hide(guest: Guest): void {
    const element = guest.element;
    this.handedOver(key(guest.workspaceId, guest.tab));
    element.style.pointerEvents = "";
    if (element.hasAttribute("data-hidden")) return;
    if (element === document.activeElement) element.blur();
    element.setAttribute("data-hidden", "");
  }

  dispose(): void {
    this.stop();
    this.resized.disconnect();
    for (const id of [...this.handingOver.keys()]) this.handedOver(id);
    for (const guest of this.guests.values()) {
      setStatusHint(hintSource(guest.workspaceId, guest.tab), undefined);
      guest.element.remove();
    }
    this.guests.clear();
  }
}
