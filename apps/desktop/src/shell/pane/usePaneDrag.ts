/**
 * A pane dragged by its handle's grip, or a tab dragged out of the strip
 * onto the panes (`docs/design-language.md`, "Dragging a pane"): what is in
 * the air, where the pointer is, what letting go there does, and doing it.
 *
 * What it does is told as the keys and the panes are now: the modifier
 * pressed, the tab turned under the pointer or the page's answer come moves
 * it with the pointer at rest.
 */

import { pageIn, type WorkspacePages } from "../../model/workspacePages";
import type { PaneId, TabId, WorkspaceId } from "../../model/ids";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  paneIdsOf,
  placeOfTab,
  tabWith,
  type WorkspaceLayout,
} from "../../model/layoutShape";
import type { LayoutRect, Point } from "../../model/geometry";
import { motionMs } from "../motion";
import {
  clearDrag,
  dragSeenAt,
  drawDrag,
  type DragWords,
} from "../pageDrops/dragPicture";
import {
  offerHint,
  offersToPage,
  type DraggedPage,
} from "../pageDrops/registry";
import {
  isRefused,
  leavePage,
  letGoOnPage,
  pageOver,
} from "../pageDrops/router";
import { forgetDropOrigin, noteDropOrigin } from "../window/paneDropOrigin";
import { followDrag, useDragMark, takesHold } from "../window/pointerDrag";
import {
  bodyOf,
  edgeDropRect,
  paneDropAt,
  paneDropRect,
  paneDropSays,
  paneDropWords,
  panesInAir,
  paneUnder,
  sameDrop,
  tabDropAt,
  tabDropWords,
  type PaneDragSource,
  type PaneDrop,
  showTabWords,
} from "./paneDrop";
import { type PageFaces, tabName } from "../../model/tabNames";
import { MEANT_MS } from "../../model/hand";
import type { PaneHandleProps } from "./PaneHandle";

/** How long a tab is under a dragged pane before it is shown, where motion is off. */
const DWELL_MS = MEANT_MS;

export interface PaneDrag {
  /** The panes in the air. */
  readonly paneIds: ReadonlySet<PaneId>;
  readonly drop: PaneDrop | undefined;
}

interface Flight extends Pick<PaneDrag, "paneIds"> {
  readonly source: PaneDragSource;
  readonly name: string;
  /** The tab dragged was the one on screen: it is shown again if it goes nowhere. */
  readonly back: boolean;
  /** The page in the air, when it is one page. */
  readonly page: DraggedPage | undefined;
  x: number;
  y: number;
  /** It has moved: until then it is a press, and letting go does nothing. */
  moved: boolean;
  /** It is offered to the page under it (`offersToPage`), not to the layout. */
  offered: boolean;
  drop: PaneDrop | undefined;
}

export interface PaneDragPorts {
  readonly workspaceId: WorkspaceId;
  readonly layout: WorkspaceLayout | undefined;
  /** The panes on screen, in the tree's own coordinates. */
  readonly boxes: ReadonlyMap<PaneId, LayoutRect> | undefined;
  readonly tree: WorkspacePages | undefined;
  readonly faces: PageFaces;
  /** The tree's own element, which holds the strip. */
  root(): HTMLElement | null;
  readonly act: PaneHandleProps["act"];
}

/** The page drawn in a pane now; none where its page is drawn in another. */
function drawnIn(paneId: PaneId): Element | null {
  return document.querySelector(
    `.pane-page[data-pane="${CSS.escape(paneId)}"]`,
  );
}

/** A tab over the panes: where the pointer is, and the key that offers it to a page. */
export type TabOut = Point & Pick<PointerEvent, "shiftKey">;

export function usePaneDrag(ports: PaneDragPorts): {
  readonly drag: PaneDrag | undefined;
  startPane(paneId: PaneId, event: ReactPointerEvent<HTMLElement>): void;
  /** A tab over the panes; undefined: back in the strip, or given up. */
  tabOut(tabId: TabId, at: TabOut | undefined): void;
  tabLetGo(): void;
} {
  const now = useRef(ports);
  now.current = ports;
  const [drag, setDrag] = useState<PaneDrag>();
  const flight = useRef<Flight | undefined>(undefined);

  const show = useCallback((tabId: TabId) => {
    const { layout, act } = now.current;
    if (layout?.tabs.some((one) => one.id === tabId) === true)
      act(showTabWords(layout, tabId));
  }, []);

  const dwell = useRef<
    { tabId: TabId; timer: ReturnType<typeof setTimeout> } | undefined
  >(undefined);
  const dwellOn = useCallback(
    (tabId: TabId | undefined) => {
      if (dwell.current?.tabId === tabId) return;
      if (dwell.current !== undefined) clearTimeout(dwell.current.timer);
      dwell.current =
        tabId === undefined
          ? undefined
          : {
              tabId,
              timer: setTimeout(
                () => {
                  dwell.current = undefined;
                  show(tabId);
                },
                motionMs("--motion-slower") || DWELL_MS,
              ),
            };
    },
    [show],
  );

  /** The tab of the strip under the pointer that takes the pane. */
  const onStrip = useCallback(
    ({ source, paneIds: panes, x, y }: Flight) => {
      const { layout, root } = now.current;
      // The strip is a tab's own to be put elsewhere in.
      if (layout === undefined || source.kind !== "pane") return undefined;
      const own = tabWith(layout, source.paneId);
      const strip = tabDropAt(root(), layout, { x, y });
      dwellOn(
        strip?.kind === "tab" && strip.tabId !== layout.activeId
          ? strip.tabId
          : undefined,
      );
      // Not its own tab, and no tab of its own for what has one already.
      if (strip?.kind === "new-tab")
        return own !== undefined &&
          paneIdsOf(own.root).every((id) => panes.has(id))
          ? undefined
          : strip;
      return strip?.tabId === own?.id ? undefined : strip;
    },
    [dwellOn],
  );

  /** What is in the air as it is over the panes now: what letting go does, drawn and said. */
  const look = useCallback(() => {
    const at = flight.current;
    const { boxes, layout, root } = now.current;
    const origin = root()?.getBoundingClientRect();
    if (at?.moved !== true || origin === undefined) return;
    const isPane = at.source.kind === "pane";
    const none = new Map<PaneId, LayoutRect>();
    const point = { x: at.x - origin.left, y: at.y - origin.top };
    const strip = onStrip(at);
    const under =
      strip === undefined
        ? paneUnder(point, boxes ?? none, at.paneIds)
        : undefined;
    const answer =
      under === undefined || at.page === undefined
        ? undefined
        : pageOver(drawnIn(under), at.page, at, look);
    if (answer === undefined) leavePage();
    const page = at.offered ? answer : undefined;
    const drop: PaneDrop | undefined =
      page !== undefined && under !== undefined
        ? { kind: "pane", paneId: under, where: "page" }
        : // A whole tab has no one place to change with a pane's.
          paneDropAt(point, boxes ?? none, at.paneIds, strip, isPane);
    at.drop = drop;
    const offer =
      at.offered || isRefused(answer) || answer?.says === undefined
        ? undefined
        : { hint: offerHint(answer.says) };
    const words: DragWords =
      page === undefined
        ? at.source.kind === "tab" && layout?.tabs.length === 1
          ? {
              says: "並べる先のタブがありません",
              more: "タブが 2 つ以上あるときに、ほかのタブへ並べられます",
              refused: true,
            }
          : {
              says: drop === undefined ? undefined : paneDropSays(drop),
              ...offer,
            }
        : isRefused(page)
          ? { says: page.refused, more: page.reason, refused: true }
          : { says: page.says, more: page.more };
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
      was !== undefined &&
      was.paneIds === at.paneIds &&
      sameDrop(was.drop, drop)
        ? was
        : { paneIds: at.paneIds, drop },
    );
  }, [onStrip]);

  /** It is in the air no more: nothing of it is drawn. */
  const land = useCallback(
    (put = false) => {
      const was = flight.current;
      flight.current = undefined;
      if (!put && was?.back === true && was.source.kind === "tab")
        show(was.source.tabId);
      dwellOn(undefined);
      leavePage();
      clearDrag();
      setDrag(undefined);
    },
    [dwellOn, show],
  );

  /** Let go where it is; whether the layout puts it somewhere. */
  const letGo = useCallback(() => {
    const at = flight.current;
    const { layout, act } = now.current;
    if (at === undefined || layout === undefined) return false;
    const { source, drop } = at;
    const seen = dragSeenAt();
    if (drop === undefined) return false;
    if (drop.kind === "pane" && drop.where === "page") {
      if (at.page !== undefined) letGoOnPage(drawnIn(drop.paneId), at.page, at);
      return false;
    }
    if (source.kind === "pane" && seen !== undefined)
      noteDropOrigin(source.paneId, seen, performance.now());
    const words =
      source.kind === "tab"
        ? tabDropWords(layout, source.tabId, drop)
        : paneDropWords(layout, source.paneId, drop);
    if (words !== undefined) act(words);
    return words !== undefined;
  }, []);

  const takeUp = useCallback(
    (source: PaneDragSource, x: number, y: number): Flight | undefined => {
      const { layout, tree, faces, workspaceId } = now.current;
      if (layout === undefined || tree === undefined) return undefined;
      const ids = panesInAir(layout, source);
      if (ids === undefined) return undefined;
      const held = source.kind === "pane" ? source.paneId : ids[0]!;
      const page =
        source.kind === "tab" && ids.length > 1
          ? undefined
          : pageIn(tree, held);
      const called = (id: PaneId) => {
        const shown = pageIn(tree, id);
        return shown === undefined ? "" : (faces[shown.id]?.label ?? "");
      };
      const name =
        source.kind === "pane"
          ? ids.map(called).join("  ·  ")
          : tabName(tabWith(layout, held)!, faces);
      forgetDropOrigin();
      flight.current = {
        source,
        paneIds: new Set(ids),
        name: name === "" ? "ペーン" : name,
        back: source.kind === "tab" && source.tabId === layout.activeId,
        page:
          page === undefined
            ? undefined
            : {
                by: source.kind,
                workspaceId,
                pageId: page.id,
                content: page.content,
              },
        x,
        y,
        moved: source.kind === "tab",
        offered: false,
        drop: undefined,
      };
      return flight.current;
    },
    [],
  );

  const giveUp = useRef<() => void>(land);
  const startPane = useCallback(
    (paneId: PaneId, event: ReactPointerEvent<HTMLElement>) => {
      if (!takesHold(event)) return;
      event.preventDefault();
      const at = takeUp({ kind: "pane", paneId }, event.clientX, event.clientY);
      if (at === undefined) return;
      giveUp.current = followDrag(event.nativeEvent, {
        // The body, not the grip: the grip goes with its tab when another
        // tab is shown under the drag.
        on: document.body,
        moved: (moved) => {
          at.moved = true;
          at.x = moved.clientX;
          at.y = moved.clientY;
          at.offered = offersToPage(moved);
          look();
        },
        ended: (how) => {
          giveUp.current = land;
          land(how === "let-go" && letGo());
        },
      });
      setDrag({ paneIds: at.paneIds, drop: undefined });
    },
    [takeUp, look, land, letGo],
  );
  useDragMark(drag === undefined ? undefined : "is-moving-pane");
  const flying = drag !== undefined;
  useEffect(() => {
    if (!flying) return undefined;
    const key = (pressed: KeyboardEvent) => {
      const at = flight.current;
      if (at === undefined || at.offered === offersToPage(pressed)) return;
      at.offered = offersToPage(pressed);
      look();
    };
    window.addEventListener("keydown", key, true);
    window.addEventListener("keyup", key, true);
    return () => {
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("keyup", key, true);
    };
  }, [flying, look]);

  const tabOut = useCallback(
    (tabId: TabId, at: TabOut | undefined) => {
      if (at === undefined) {
        land();
        return;
      }
      const taken = flight.current === undefined;
      const up = flight.current ?? takeUp({ kind: "tab", tabId }, at.x, at.y);
      if (up === undefined) return;
      // The tab on screen covers every place it could go beside.
      const { layout } = now.current;
      if (taken && up.back && layout !== undefined) {
        const at = placeOfTab(layout, tabId);
        const under = layout.tabs[at + 1] ?? layout.tabs[at - 1];
        if (under !== undefined) show(under.id);
      }
      up.x = at.x;
      up.y = at.y;
      up.offered = offersToPage(at);
      look();
    },
    [takeUp, look, land, show],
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
  boxes: ReadonlyMap<PaneId, LayoutRect>,
  source: PaneDragSource,
  layout: WorkspaceLayout | undefined,
): LayoutRect | undefined {
  // A tab that takes it says so itself, in the strip.
  if (drop === undefined || drop.kind === "new-tab" || drop.kind === "tab")
    return undefined;
  if (drop.kind === "edge") {
    const body = bodyOf(boxes);
    return body === undefined || layout === undefined
      ? undefined
      : edgeDropRect(layout, source, drop.side, body);
  }
  const box = boxes.get(drop.paneId);
  return box === undefined || drop.where === "page"
    ? undefined
    : paneDropRect(box, drop.where);
}
