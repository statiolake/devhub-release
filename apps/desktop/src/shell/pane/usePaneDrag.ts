/**
 * A pane dragged by its handle's grip, or a tab dragged out of the strip
 * onto the panes (`docs/design-language.md`, "Dragging a pane"): what is in
 * the air, where the pointer is, what letting go there does, and doing it.
 *
 * - **Where a pane goes is the layout's** (`paneDrop.ts`): a side of a pane
 *   or of the tab, a tab of the strip, or the other pane's place. Each is a
 *   `pane` command, so `devhub pane move … --of …` does the same.
 * - **The middle of a pane is its page's first**: what is dragged is a page
 *   too, and the page under it may take it (`pageDrops/registry.ts`,
 *   `PageDrop.page`: an Agent, to make a group). One that has nothing to say
 *   of it leaves the middle to the layout, where the two panes swap; the
 *   copy modifier (Option on the Mac, Control elsewhere) says it is the
 *   layout's whatever the page would do.
 *
 * Every place says beside the pointer what letting go there does
 * (`dragPicture.ts`), as the keys and the panes are now: the modifier
 * pressed, the tab turned under the pointer or the page's answer come moves
 * it with the pointer at rest. Escape ends it with nothing done, and so does
 * a pointer lost on the way (`window/pointerDrag.ts`).
 */

import type { PageId } from "../../model/pageId";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { copiesOnDrop } from "../../model/droppedPaths";
import { hostPlatform } from "../../model/keyNotation";
import {
  allPanes,
  paneIdsOf,
  tabIndexOf,
  type WorkspaceLayout,
} from "../../model/layoutShape";
import { pageHeld } from "../../model/pageKinds";
import { unitOf } from "../../model/layoutTree";
import type { LayoutRect } from "../../model/geometry";
import { motionMs } from "../motion";
import {
  clearDrag,
  dragSeenAt,
  drawDrag,
  type DragWords,
} from "../pageDrops/dragPicture";
import type { DraggedPage } from "../pageDrops/registry";
import {
  isRefused,
  leavePage,
  letGoOnPage,
  pageOver,
} from "../pageDrops/router";
import { forgetDropOrigin, noteDropOrigin } from "../window/paneDropOrigin";
import { followPointer, useDragMark } from "../window/pointerDrag";
import {
  bodyOf,
  edgeDropRect,
  paneDropAt,
  paneDropRect,
  paneDropSays,
  paneDropWords,
  sameDrop,
  tabDropAt,
  tabDropWords,
  type PaneDrop,
} from "./paneDrop";
import { tabName } from "../../model/tabNames";
import { DRAG_THRESHOLD, MEANT_MS } from "../../model/hand";

/** How long a tab is under a dragged pane before it is shown, where motion is off. */
const DWELL_MS = MEANT_MS;

/** What is dragged: a pane by its grip, or a whole tab out of the strip. */
type PaneDragSource = { readonly pane: PageId } | { readonly tab: number };

export interface PaneDrag {
  /** The panes in the air: they dim in place. */
  readonly panes: ReadonlySet<string>;
  readonly drop: PaneDrop | undefined;
}

interface Flight {
  readonly source: PaneDragSource;
  readonly panes: ReadonlySet<string>;
  readonly name: string;
  /** The tab dragged was the one on screen: it is shown again if it goes nowhere. */
  readonly back: boolean;
  /** The page in the air, when it is one page. */
  readonly page: DraggedPage | undefined;
  x: number;
  y: number;
  /** It has moved: until then it is a press, and letting go does nothing. */
  moved: boolean;
  /** The copy modifier is held: the middle is the layout's. */
  swaps: boolean;
  drop: PaneDrop | undefined;
}

export interface PaneDragPorts {
  readonly workspaceId: string;
  readonly layout: WorkspaceLayout | undefined;
  /** The panes on screen, in the tree's own coordinates. */
  readonly boxes: ReadonlyMap<string, LayoutRect> | undefined;
  readonly labels: Readonly<Record<string, string>> | undefined;
  /** The tree's own element, which holds the strip. */
  root(): HTMLElement | null;
  act(words: readonly string[]): void;
}

/** The modifier's name on this machine, as the words beside the pointer say it. */
function modifierName(): string {
  return hostPlatform() === "mac" ? "Option" : "Ctrl";
}

/** The page drawn in a pane now; none where its page is drawn in another. */
function pageIn(pane: string): Element | null {
  return document.querySelector(`.pane-page[data-pane="${CSS.escape(pane)}"]`);
}

export function usePaneDrag(ports: PaneDragPorts): {
  readonly drag: PaneDrag | undefined;
  /** A press on a pane's grip. */
  startPane(pane: string, event: ReactPointerEvent<HTMLElement>): void;
  /** A tab over the panes; undefined: back in the strip, or given up. */
  tabOut(
    tab: number,
    at: { readonly x: number; readonly y: number } | undefined,
  ): void;
  /** The tab over the panes was let go. */
  tabLetGo(): void;
} {
  const now = useRef(ports);
  now.current = ports;
  const [drag, setDrag] = useState<PaneDrag>();
  const flight = useRef<Flight | undefined>(undefined);

  // A tab under the pointer for a moment is shown, so the place in it can
  // be chosen; the dwell is one tab's.
  const dwell = useRef<
    { tab: number; timer: ReturnType<typeof setTimeout> } | undefined
  >(undefined);
  const dwellOn = useCallback((tab: number | undefined) => {
    if (dwell.current?.tab === tab) return;
    if (dwell.current !== undefined) clearTimeout(dwell.current.timer);
    dwell.current =
      tab === undefined
        ? undefined
        : {
            tab,
            timer: setTimeout(
              () => {
                dwell.current = undefined;
                now.current.act(["tab", String(tab + 1)]);
              },
              motionMs("--motion-slower") || DWELL_MS,
            ),
          };
  }, []);

  /** The tab of the strip under the pointer that takes the pane. */
  const onStrip = useCallback(
    ({ source, panes, x, y }: Flight) => {
      const { layout, root } = now.current;
      // The strip is a tab's own to be put elsewhere in.
      if (layout === undefined || !("pane" in source)) return undefined;
      const own = tabIndexOf(layout, source.pane);
      const strip = tabDropAt(root(), x, y);
      dwellOn(
        strip !== undefined &&
          strip !== "new-tab" &&
          strip.tab !== layout.active
          ? strip.tab
          : undefined,
      );
      // Not its own tab, and no tab of its own for what has one already.
      if (strip === "new-tab")
        return own !== undefined &&
          paneIdsOf(layout.tabs[own]!.root).every((id) => panes.has(id))
          ? undefined
          : strip;
      return strip?.tab === own ? undefined : strip;
    },
    [dwellOn],
  );

  /** What is in the air as it is over the panes now: what letting go does, drawn and said. */
  const look = useCallback(() => {
    const at = flight.current;
    const { boxes, layout, root } = now.current;
    const origin = root()?.getBoundingClientRect();
    if (at?.moved !== true || origin === undefined) return;
    const isPane = "pane" in at.source;
    const none = new Map<string, LayoutRect>();
    const asked: { page: ReturnType<typeof pageOver> } = { page: undefined };
    const drop = paneDropAt(
      { x: at.x - origin.left, y: at.y - origin.top },
      boxes ?? none,
      at.panes,
      onStrip(at),
      (pane) => {
        if (at.page !== undefined && !at.swaps)
          asked.page = pageOver(pageIn(pane), at.page, look);
        // A whole tab has no one place to change with a pane's.
        return asked.page !== undefined ? "page" : isPane ? "swap" : undefined;
      },
    );
    const { page } = asked;
    if (page === undefined) leavePage();
    at.drop = drop;
    const hint = isPane
      ? { hint: `${modifierName()} を押すと入れ替え` }
      : undefined;
    const words: DragWords =
      page === undefined
        ? "tab" in at.source && layout?.tabs.length === 1
          ? {
              says: "並べる先のタブがありません",
              more: "タブが 2 つ以上あるときに、ほかのタブへ並べられます",
              refused: true,
            }
          : { says: drop === undefined ? undefined : paneDropSays(drop) }
        : isRefused(page)
          ? { says: page.refused, more: page.reason, refused: true, ...hint }
          : { says: page.says, more: page.more, ...hint };
    const rect = markOf(drop, boxes ?? none, at.source, layout);
    drawDrag({
      mark:
        page !== undefined
          ? isRefused(page)
            ? undefined
            : page.mark?.getBoundingClientRect()
          : rect === undefined
            ? undefined
            : {
                ...rect,
                x: origin.left + rect.x,
                y: origin.top + rect.y,
              },
      words: { name: at.name, ...words, x: at.x, y: at.y },
    });
    setDrag((was) =>
      was !== undefined && was.panes === at.panes && sameDrop(was.drop, drop)
        ? was
        : { panes: at.panes, drop },
    );
  }, [onStrip]);

  /** It is in the air no more: nothing of it is drawn. */
  const land = useCallback(
    (put = false) => {
      const was = flight.current;
      flight.current = undefined;
      if (!put && was?.back === true && "tab" in was.source)
        now.current.act(["tab", String(was.source.tab + 1)]);
      dwellOn(undefined);
      leavePage();
      clearDrag();
      setDrag(undefined);
    },
    [dwellOn],
  );

  /** Let go where it is; whether the layout puts it somewhere. */
  const letGo = useCallback(() => {
    const at = flight.current;
    const { layout, act } = now.current;
    if (at === undefined || layout === undefined) return false;
    const { source, drop } = at;
    // Where it was last seen: the layout the drop makes is drawn from there
    // (`window/paneDropOrigin.ts`).
    const seen = dragSeenAt();
    if (drop === undefined) return false;
    if (typeof drop === "object" && "where" in drop && drop.where === "page") {
      if (at.page !== undefined) letGoOnPage(pageIn(drop.pane), at.page);
      return false;
    }
    if ("pane" in source && seen !== undefined)
      noteDropOrigin(source.pane, seen, performance.now());
    const words =
      "tab" in source
        ? tabDropWords(source.tab, drop)
        : paneDropWords(source.pane, drop, {
            tab: layout.active,
            own: tabIndexOf(layout, source.pane) === layout.active,
          });
    if (words !== undefined) act(words);
    return words !== undefined;
  }, []);

  /** Take it up: what it is, by what of the layout it was taken hold of. */
  const takeUp = useCallback(
    (source: PaneDragSource, x: number, y: number): Flight | undefined => {
      const { layout, labels, workspaceId } = now.current;
      if (layout === undefined) return undefined;
      const tab = "tab" in source ? layout.tabs[source.tab] : undefined;
      if ("tab" in source && tab === undefined) return undefined;
      const ids =
        "pane" in source ? unitOf(layout, source.pane) : paneIdsOf(tab!.root);
      const held = "pane" in source ? source.pane : ids[0];
      const page =
        "tab" in source && ids.length > 1
          ? undefined
          : allPanes(layout).find((one) => one.id === held);
      const called = (id: string) => labels?.[id] ?? "";
      const name =
        tab === undefined
          ? ids.map(called).join("  ·  ")
          : tabName(tab, labels);
      forgetDropOrigin();
      flight.current = {
        source,
        panes: new Set(ids),
        name: name === "" ? "ペーン" : name,
        back: "tab" in source && source.tab === layout.active,
        page:
          page === undefined
            ? undefined
            : {
                by: "pane" in source ? "pane" : "tab",
                workspaceId,
                of: page.of,
                page: pageHeld(page),
              },
        x,
        y,
        moved: "tab" in source,
        swaps: false,
        drop: undefined,
      };
      return flight.current;
    },
    [],
  );

  const giveUp = useRef<() => void>(land);
  const startPane = useCallback(
    (pane: PageId, event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      const at = takeUp({ pane }, event.clientX, event.clientY);
      if (at === undefined) return;
      const holds = (keys: { altKey: boolean; ctrlKey: boolean }) =>
        copiesOnDrop(hostPlatform(), keys);
      const key = (pressed: KeyboardEvent) => {
        if (pressed.type === "keydown" && pressed.key === "Escape") {
          pressed.preventDefault();
          pressed.stopImmediatePropagation();
          giveUp.current();
          return;
        }
        if (at.swaps === holds(pressed)) return;
        at.swaps = holds(pressed);
        look();
      };
      giveUp.current = followPointer(event.nativeEvent, {
        // The body, not the grip: the grip goes with its tab when another
        // tab is shown under the drag.
        on: document.body,
        moved: (moved) => {
          at.moved ||=
            Math.hypot(
              moved.clientX - event.clientX,
              moved.clientY - event.clientY,
            ) >= DRAG_THRESHOLD;
          at.x = moved.clientX;
          at.y = moved.clientY;
          at.swaps = holds(moved);
          look();
        },
        ended: (how) => {
          window.removeEventListener("keydown", key, true);
          window.removeEventListener("keyup", key, true);
          giveUp.current = land;
          land(how === "let-go" && letGo());
        },
      });
      window.addEventListener("keydown", key, true);
      window.addEventListener("keyup", key, true);
      setDrag({ panes: at.panes, drop: undefined });
    },
    [takeUp, look, land, letGo],
  );
  // A tab out of the strip is in the air as a pane is.
  useDragMark(drag === undefined ? undefined : "is-moving-pane");

  const tabOut = useCallback(
    (
      tab: number,
      at: { readonly x: number; readonly y: number } | undefined,
    ) => {
      if (at === undefined) {
        land();
        return;
      }
      const taken = flight.current === undefined;
      const up = flight.current ?? takeUp({ tab }, at.x, at.y);
      if (up === undefined) return;
      // The tab on screen covers every place it could go beside: the one
      // next to it comes up under it, as when a browser's tab is torn off.
      const { layout, act } = now.current;
      if (taken && up.back && layout !== undefined) {
        const under = [tab + 1, tab - 1].find(
          (one) => layout.tabs[one] !== undefined,
        );
        if (under !== undefined) act(["tab", String(under + 1)]);
      }
      up.x = at.x;
      up.y = at.y;
      look();
    },
    [takeUp, look, land],
  );
  const tabLetGo = useCallback(() => {
    land(letGo());
  }, [letGo, land]);

  // The panes moved under the pointer (a tab turned to, a pane that ended).
  useLayoutEffect(look);
  // The tree goes with a drag in the air: nothing is left drawn of it.
  useLayoutEffect(
    () => () => {
      if (flight.current !== undefined) giveUp.current();
    },
    [],
  );

  return { drag, startPane, tabOut, tabLetGo };
}

/** Where the mark of a drop the layout does is, in the tree's own coordinates. */
function markOf(
  drop: PaneDrop | undefined,
  boxes: ReadonlyMap<string, LayoutRect>,
  source: PaneDragSource,
  layout: WorkspaceLayout | undefined,
): LayoutRect | undefined {
  // A tab that takes it says so itself, in the strip.
  if (drop === undefined || drop === "new-tab" || "tab" in drop)
    return undefined;
  if ("edge" in drop) {
    const body = bodyOf(boxes);
    return body === undefined || layout === undefined
      ? undefined
      : edgeDropRect(layout, source, drop.edge, body);
  }
  const box = boxes.get(drop.pane);
  return box === undefined || drop.where === "page"
    ? undefined
    : paneDropRect(box, drop.where);
}
