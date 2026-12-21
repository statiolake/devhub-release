/**
 * A Workspace's layout tree's own UI (`model/layoutTree.ts`,
 * `docs/decisions/layout.md`). The tree is DevHub's, kept in the app model
 * and said once, on the window's arrangement (`treeOf`); this region draws what belongs to the tree and nothing
 * else — the tab strip (`shell/components/tabStrip/TabStrip.tsx`, with
 * one tab too), the gap between each two panes, a slot at every pane
 * whose page is rendered at another, each card's edge (the accent on the
 * pane with the keys), each pane's handle (`PaneHandle.tsx`), and what it
 * says when nothing is laid out. Each page's renderer is a region of its own, laid at its live
 * pane (`windowRegions`, `PageApp.tsx`), over this one; both are
 * laid by the one placement, `treePanes`.
 *
 * # Where this region is
 *
 * The Workspace's editor area while its tree is what it shows, the
 * Orchestrator's Terminal tab, or the page host's ターミナル (main's
 * `terminalShown`).
 *
 * # Its contract with main
 *
 * - **reads**, from the document's Model (`model/documentModel.ts`), only
 *   what it draws: of the snapshot its Workspace's name, labels and the
 *   marks of the Agents its tabs show; of the appearance the terminal's
 *   font and margin; of the window's arrangement its tree and a seam being
 *   dragged. A change of anything else draws nothing here.
 * - **asks**: `paneShown` (its area in cells, which starts a terminal when
 *   nothing is laid out), `paneAct` (the pointer's gestures as `pane` words:
 *   a tab chosen, moved or made, a placeholder clicked, a seam
 *   double-clicked), `paneDivide` (a seam dragged).
 * - **draws no failure it raised**: what goes wrong here is handed to main.
 *
 * Everything the pointer does here is a `pane` command, so the keys
 * (`[[keybindings]]`), the `:` line and `devhub pane …` do the same.
 */

import { startupMark } from "../startupMarks";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useFloatSlot } from "../window/floats";
import { motionMs, useLingering } from "../motion";
import { agentStatus, unreadShows } from "../components/StatusMark";
import type { AgentWire } from "../../ipc/appShell";
import { shellBridge } from "../window/bridge";
import { PaneSeam } from "./PaneSeam";
import { previewLayout, useWindowLayout } from "../window/arrangement";
import { documentModel, useModel } from "../model/documentModel";
import { DEFAULT_TERMINAL_MARGIN } from "../terminal/theme";
import {
  leaves,
  lockedAt,
  receivesBroadcast,
  pageOf,
  pageTouchKey,
  renderings,
  unitOf,
  paneIdsOf,
  tabOf,
  PANE_LEAST_WIDTH,
  type WorkspaceLayout,
  type LayoutTab,
  type PaneNode,
} from "../../model/layoutTree";
import { GROUP_COLOURS } from "../../model/innerTabs";
import {
  PANE_INSET,
  treePanes,
  type LayoutRect,
} from "../../model/windowLayout";
import { treeOf, type PaneBridge } from "../../ipc/contract";
import { paneKeyWords } from "../../model/paneCommands";
import { nameWithKeys } from "../../model/keybindings";
import { useKeysByLine } from "../model/keysByLine";
import { TabStrip } from "../components/tabStrip/TabStrip";
import { BroadcastGlyph, PaneHandle, PageKindGlyph } from "./PaneHandle";
import {
  paneDropAt,
  paneDropRect,
  paneDropWords,
  sameDrop,
  tabDropAt,
  type PaneDrop,
  bodyOf,
  edgeDropRect,
  tabDropWords,
} from "./paneDrop";
import { useDragShield } from "../window/dragShield";
import { forgetDropOrigin, noteDropOrigin } from "../window/paneDropOrigin";
import { Empty, Failure } from "../components/shell/SurfaceState";
import { measureFont } from "../grid/painter";
import { terminalCellFont } from "../grid/cellFont";

/** What a tab's marks and a pane's toucher read of an Agent. */
type TabAgent = Pick<
  AgentWire,
  "id" | "status" | "unread" | "displayName" | "ordinal"
>;

function tabAgent(agent: AgentWire): TabAgent {
  return {
    id: agent.id,
    status: agent.status,
    unread: agent.unread,
    displayName: agent.displayName,
    ordinal: agent.ordinal,
  };
}

/**
 * The corner zone that opens a pane's handle: this far down from the
 * card's top edge and across from its right edge.
 */
/**
 * The Sidebar's marks on a tab, from the Agents it shows: busy while one
 * of them works, unread while one of them is (never on the tab on screen,
 * whose panes are in sight).
 */
function tabMarks(
  tab: LayoutTab,
  agents: readonly TabAgent[],
  shown: boolean,
): { readonly busy?: string; readonly unread?: string } {
  const here = leaves({ tabs: [tab], active: 0 })
    .filter((pane) => pane.of === "agent")
    .map((pane) => agents.find((one) => one.id === pageOf(pane)))
    .filter((one) => one !== undefined);
  const busy = here.find((one) => agentStatus(one.status) === "working");
  const unread = shown
    ? undefined
    : here.find((one) => unreadShows(one.status, one.unread));
  return {
    ...(busy === undefined ? {} : { busy: `${busy.displayName}: 処理中` }),
    ...(unread === undefined ? {} : { unread: `${unread.displayName}: 未読` }),
  };
}

/**
 * The Agent acting on a pane's page now, by its name, and its colour: one
 * of the group colours, chosen by its number, so an Agent is one colour
 * wherever it acts. Undefined: no Agent is (`touches`, `AppModel.touchPage`).
 * The one source of the look of a touched tab and pane.
 */
function toucher(
  pane: PaneNode,
  touches: Readonly<Record<string, string>> | undefined,
  agents: readonly TabAgent[],
): { readonly label: string; readonly colour: string } | undefined {
  const id = touches?.[pageTouchKey(pane.of, pageOf(pane))];
  const agent =
    id === undefined ? undefined : agents.find((one) => one.id === id);
  if (agent === undefined) return undefined;
  const slot =
    (((agent.ordinal - 1) % GROUP_COLOURS) + GROUP_COLOURS) % GROUP_COLOURS;
  return {
    label: `${agent.displayName} が操作中`,
    colour: `var(--group-${String(slot + 1)})`,
  };
}

/** How long a tab is under a dragged pane before it is shown, where motion is off. */
const DWELL_MS = 320;

const HANDLE_ZONE = { down: 48, across: 96 } as const;

export const PaneApp = memo(function PaneApp({
  workspaceId,
  width,
  height,
  zoom,
}: {
  readonly workspaceId: string;
  /** The region's size (`windowRegions`): what its panes tile. */
  readonly width: number;
  readonly height: number;
  /** The terminals' zoom, which a cell's size is measured at. */
  readonly zoom: number;
}) {
  const bridge = useMemo(() => shellBridge(), []);
  const reportFailure = documentModel(bridge).raise;
  const view = useModel(
    ["snapshot", "appearance", "arrangement"],
    ({ snapshot, appearance, arrangement }) => {
      if (snapshot === undefined) return undefined;
      const workspace = snapshot.workspaces.find(
        (one) => one.id === workspaceId,
      );
      // The tree outlives its Workspace by at most one projection: main
      // takes the region away once the Workspace is gone from the model.
      if (workspace === undefined) return null;
      // The Agents acting on its pages, wherever they are.
      const touching = new Set(Object.values(workspace.touches ?? {}));
      return {
        label: workspace.label,
        agents: workspace.agents.map(tabAgent),
        touches: workspace.touches,
        touching: snapshot.workspaces
          .flatMap((one) => one.agents)
          .filter((agent) => touching.has(agent.id))
          .map(tabAgent),
        layout: treeOf(arrangement, workspace.id),
        labels: workspace.terminalLabels,
        ended: workspace.terminalEnded,
        font:
          appearance === undefined
            ? undefined
            : {
                terminalFontFamily: appearance.terminalFontFamily,
                terminalFontSize: appearance.terminalFontSize,
                terminalLineHeight: appearance.terminalLineHeight,
                terminalMargin: appearance.terminalMargin,
              },
      };
    },
  );
  if (view?.font !== undefined) startupMark("pane:appearance");
  if (view === undefined) return null;
  startupMark("pane:projection");
  if (view === null) return null;
  return (
    <TreeView
      bridge={bridge}
      reportFailure={reportFailure}
      workspaceId={workspaceId}
      label={view.label}
      agents={view.agents}
      touches={view.touches}
      everyAgent={view.touching}
      layout={view.layout}
      labels={view.labels}
      ended={view.ended}
      appearance={view.font}
      size={{ width, height }}
      zoom={zoom}
    />
  );
});

function TreeView({
  bridge,
  reportFailure,
  workspaceId,
  label,
  agents,
  touches,
  everyAgent,
  layout,
  labels,
  ended,
  appearance,
  size,
  zoom,
}: {
  readonly bridge: PaneBridge;
  readonly reportFailure: (failure: unknown) => void;
  readonly workspaceId: string;
  readonly label: string;
  /** The Workspace's Agents: a tab wears the marks of the ones it shows. */
  readonly agents: readonly TabAgent[];
  /** The pages Agents act on now (`AppModel.touchPage`): a tab and a pane wear the Agent's colour. */
  readonly touches: Readonly<Record<string, string>> | undefined;
  /** The Agents acting here (one may be another Workspace's). */
  readonly everyAgent: readonly TabAgent[];
  readonly layout: WorkspaceLayout | undefined;
  /**
   * What each pane is called, by id: main's (`terminalLabels`), the one
   * source, so a tab never shown is called as one on screen.
   */
  readonly labels: Readonly<Record<string, string>> | undefined;
  /** Its panes were lost, why (`terminalEnded`): said, nothing started. */
  readonly ended: string | undefined;
  readonly appearance:
    | {
        readonly terminalFontFamily: string;
        readonly terminalFontSize: number;
        readonly terminalLineHeight: number;
        readonly terminalMargin: number;
      }
    | undefined;
  readonly size: { readonly width: number; readonly height: number };
  readonly zoom: number;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const keys = useKeysByLine();
  const dividing = useWindowLayout(({ preview }) =>
    preview.dividing?.workspaceId === workspaceId
      ? preview.dividing
      : undefined,
  );
  const act = useCallback(
    (words: readonly string[]) => {
      bridge.paneAct(workspaceId, words).catch(reportFailure);
    },
    [bridge, workspaceId, reportFailure],
  );

  // The area in cells, told to main whenever it changes: what a new pane
  // is made at, and what starts a terminal when nothing is laid out.
  const fontFamily = appearance?.terminalFontFamily;
  const fontSize = appearance?.terminalFontSize;
  const lineHeight = appearance?.terminalLineHeight;
  const margin = appearance?.terminalMargin ?? DEFAULT_TERMINAL_MARGIN;
  const cell = useMemo(() => {
    const font = measureFont(
      terminalCellFont({
        terminalFontFamily: fontFamily,
        terminalFontSize: fontSize,
        terminalLineHeight: lineHeight,
      }),
    );
    return { width: font.width * zoom, height: font.height * zoom };
  }, [fontFamily, fontSize, lineHeight, zoom]);
  const tabs = layout?.tabs.length ?? 1;
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    let told = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tell = () => {
      const { width, height } = body.getBoundingClientRect();
      // A hidden region measures as nothing: it tells nothing.
      if (width <= 0 || height <= 0) return;
      const area = {
        cols: Math.max(2, Math.floor((width - 2 * margin * zoom) / cell.width)),
        rows: Math.max(
          2,
          Math.floor((height - 2 * margin * zoom) / cell.height),
        ),
        // The design's narrowest pane, in cells of this font.
        least: { cols: Math.ceil(PANE_LEAST_WIDTH / cell.width) },
        // A fixed pane's pixels in cells (`LayoutArea.cell`).
        cell: { width: cell.width, height: cell.height },
      };
      const key = `${String(area.cols)}x${String(area.rows)}/${String(area.least.cols)}/${String(cell.width)}x${String(cell.height)}`;
      if (key === told) return;
      told = key;
      bridge.paneShown(workspaceId, area).catch(reportFailure);
    };
    tell();
    const observer = new ResizeObserver(() => {
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(tell, 100);
    });
    observer.observe(body);
    return () => {
      observer.disconnect();
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [bridge, workspaceId, reportFailure, cell, margin, zoom, tabs]);

  // The one placement the pages' regions are laid by, in this
  // region's own coordinates.
  const whole = { x: 0, y: 0, width: size.width, height: size.height };
  const panes =
    layout === undefined ? undefined : treePanes(layout, whole, dividing);
  const shown = layout === undefined ? undefined : panes?.[layout.active];
  const active = layout?.tabs[layout.active];
  const rendered = layout === undefined ? undefined : renderings(layout);
  const onTab =
    layout === undefined || active === undefined
      ? []
      : leaves({ tabs: [active], active: 0 });
  // More than one pane on screen: the one with the keys is marked.
  const many = active?.zoomed === undefined && onTab.length > 1;

  // A pane keeps two cells at least, along either axis.
  const least = {
    row: 2 * cell.width + 2 * margin * zoom,
    column: 2 * cell.height + 2 * margin * zoom,
  };

  const px = (box: LayoutRect) => ({
    left: box.x,
    top: box.y,
    width: box.width,
    height: box.height,
  });
  // The strip is there with one tab too: a second tab moves no pane.
  const strip = layout !== undefined;
  // The pane whose top right corner the pointer is near: its handle opens
  // (48 down and 96 across from the card's corner). Read off the window,
  // since a page's own region is over this one.
  const [near, setNear] = useState<string>();
  const boxes = shown?.panes;
  const boxesRef = useRef(boxes);
  boxesRef.current = boxes;
  const rootRef = useRef<HTMLDivElement>(null);
  // The tree's box: the drag's ghost is a float of the window's, drawn in
  // the float layer over this box (`window/floats.ts`).
  const [treeBox, setTreeBox] = useState<HTMLDivElement | null>(null);
  const treeRef = useCallback((own: HTMLDivElement | null) => {
    rootRef.current = own;
    setTreeBox(own);
  }, []);
  useEffect(() => {
    const move = (event: PointerEvent) => {
      const origin = rootRef.current?.getBoundingClientRect();
      const all = boxesRef.current;
      if (origin === undefined || all === undefined) return;
      const x = event.clientX - origin.left;
      const y = event.clientY - origin.top;
      let found: string | undefined;
      for (const [id, box] of all) {
        const right = box.x + box.width;
        if (
          x <= right &&
          x >= right - HANDLE_ZONE.across &&
          y >= box.y &&
          y <= box.y + HANDLE_ZONE.down
        )
          found = id;
      }
      setNear((was) => (was === found ? was : found));
    };
    const leave = () => {
      setNear(undefined);
    };
    window.addEventListener("pointermove", move, { passive: true });
    document.addEventListener("pointerleave", leave);
    return () => {
      window.removeEventListener("pointermove", move);
      document.removeEventListener("pointerleave", leave);
    };
  }, []);
  // A page with panes in several tabs is shared.
  const sharedPages = new Set<string>();
  if (layout !== undefined) {
    const tabsOf = new Map<string, Set<number>>();
    layout.tabs.forEach((tab, index) => {
      for (const pane of leaves({ tabs: [tab], active: 0 })) {
        const key = `${pane.of}\u0000${pageOf(pane)}`;
        const at = tabsOf.get(key) ?? new Set<number>();
        at.add(index);
        tabsOf.set(key, at);
      }
    });
    for (const [key, at] of tabsOf) if (at.size > 1) sharedPages.add(key);
  }
  // A pane dragged by its handle's grip (`docs/design-language.md`,
  // "Dragging a pane"): the pane under the pointer shows one drop mark, on
  // the half where it would split or on all of it where the two would
  // swap; a tab takes the pane, the strip's end makes it a tab of its own.
  // Each drop is a `pane` command, so `devhub pane move … --of …` does the
  // same.
  const [drag, setDrag] = useState<{
    /** What is dragged: a pane by its grip, or a whole tab out of the strip. */
    readonly source: { readonly pane: string } | { readonly tab: number };
    readonly drop: PaneDrop | undefined;
  }>();
  const dragRef = useRef(drag);
  dragRef.current = drag;
  const endDrag = useRef<() => void>(() => undefined);
  const abandonDrag = useCallback(() => {
    endDrag.current();
  }, []);
  useDragShield(drag === undefined ? undefined : "pane-move", abandonDrag);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  // The ghost follows the pointer with no motion: placed by hand, not by
  // a render.
  const ghostRef = useRef<HTMLDivElement>(null);
  const ghostAt = useRef({ x: 0, y: 0 });
  const placeGhost = (x: number, y: number) => {
    ghostAt.current = { x, y };
    const origin = rootRef.current?.getBoundingClientRect();
    if (ghostRef.current !== null && origin !== undefined)
      ghostRef.current.style.transform = `translate(${String(x - origin.left)}px, ${String(y - origin.top)}px)`;
  };
  const dragging = drag !== undefined;
  const ghostSlot = useFloatSlot(dragging ? treeBox : null);
  useLayoutEffect(() => {
    if (dragging) placeGhost(ghostAt.current.x, ghostAt.current.y);
  }, [dragging, ghostSlot]);
  // A tab under the pointer for a moment is shown, so the place in it can
  // be chosen; the dwell is one tab's.
  const dwell = useRef<
    { tab: number; timer: ReturnType<typeof setTimeout> } | undefined
  >(undefined);
  const dwellOn = (tab: number | undefined) => {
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
                act(["tab", String(tab + 1)]);
              },
              motionMs("--motion-slower") || DWELL_MS,
            ),
          };
  };
  /** The drop under the pointer for what is dragged. */
  const dropAt = (
    source: { readonly pane: string } | { readonly tab: number },
    x: number,
    y: number,
  ): PaneDrop | undefined => {
    const now = layoutRef.current;
    const origin = rootRef.current?.getBoundingClientRect();
    if (now === undefined || origin === undefined) return undefined;
    const boxes = boxesRef.current ?? new Map<string, LayoutRect>();
    const point = { x: x - origin.left, y: y - origin.top };
    if ("tab" in source) {
      const root = now.tabs[source.tab]?.root;
      const unit = new Set(root === undefined ? [] : paneIdsOf(root));
      return paneDropAt(point, boxes, unit, undefined, false);
    }
    const unit = new Set(unitOf(now, source.pane));
    const own = tabOf(now, source.pane);
    const alone =
      own !== undefined &&
      paneIdsOf(now.tabs[own]!.root).every((id) => unit.has(id));
    // Not its own tab, and no tab of its own for what has one already.
    const strip = tabDropAt(rootRef.current, x, y);
    const onStrip =
      strip === "new-tab"
        ? alone
          ? undefined
          : strip
        : strip?.tab === own
          ? undefined
          : strip;
    dwellOn(
      strip !== undefined && strip !== "new-tab" && strip.tab !== now.active
        ? strip.tab
        : undefined,
    );
    return paneDropAt(point, boxes, unit, onStrip);
  };
  const dropped = (
    source: { readonly pane: string } | { readonly tab: number },
    drop: PaneDrop | undefined,
  ) => {
    const now = layoutRef.current;
    if (drop === undefined || now === undefined) return;
    const words =
      "tab" in source
        ? tabDropWords(source.tab, drop)
        : paneDropWords(source.pane, drop, {
            tab: now.active,
            own: tabOf(now, source.pane) === now.active,
          });
    if (words !== undefined) act(words);
  };
  const startDrag = (pane: string, event: React.PointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const pointer = event.pointerId;
    const source = { pane };
    forgetDropOrigin();
    placeGhost(event.clientX, event.clientY);
    setDrag({ source, drop: undefined });
    // On the window, not the grip: the grip goes with its tab when
    // another tab is shown under the drag.
    const move = (moved: PointerEvent) => {
      if (moved.pointerId !== pointer) return;
      placeGhost(moved.clientX, moved.clientY);
      const drop = dropAt(source, moved.clientX, moved.clientY);
      setDrag((was) =>
        was === undefined || sameDrop(was.drop, drop) ? was : { source, drop },
      );
    };
    const stop = () => {
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", stop, true);
      dwellOn(undefined);
      endDrag.current = () => undefined;
      setDrag(undefined);
    };
    const up = (released: PointerEvent) => {
      if (released.pointerId !== pointer) return;
      const drop = dragRef.current?.drop;
      // Where the pane is last seen: its ghost. The layout the drop makes
      // is drawn from there (`window/paneDropOrigin.ts`).
      const ghost = ghostRef.current?.getBoundingClientRect();
      if (drop !== undefined && ghost !== undefined)
        noteDropOrigin(
          pane,
          {
            left: ghost.left,
            top: ghost.top,
            right: ghost.right,
            bottom: ghost.bottom,
          },
          performance.now(),
        );
      stop();
      dropped(source, drop);
    };
    endDrag.current = stop;
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", stop, true);
  };
  // A tab dragged out of the strip onto the panes: all of it goes there.
  const tabDragged = (
    tab: number,
    at: { readonly x: number; readonly y: number } | undefined,
  ) => {
    if (at === undefined) {
      setDrag(undefined);
      return;
    }
    const source = { tab };
    placeGhost(at.x, at.y);
    const drop = dropAt(source, at.x, at.y);
    setDrag((was) =>
      was !== undefined && sameDrop(was.drop, drop) ? was : { source, drop },
    );
  };
  const tabDropped = (tab: number) => {
    const drop = dragRef.current?.drop;
    setDrag(undefined);
    dropped({ tab }, drop);
  };
  const marks = useLingering(
    (() => {
      const drop = drag?.drop;
      if (drop === undefined || drop === "new-tab" || "tab" in drop) return [];
      if ("edge" in drop) {
        const body = shown === undefined ? undefined : bodyOf(shown.panes);
        return body === undefined
          ? []
          : [{ where: drop.edge, rect: edgeDropRect(body, drop.edge) }];
      }
      const box = shown?.panes.get(drop.pane);
      return box === undefined
        ? []
        : [{ where: drop.where, rect: paneDropRect(box, drop.where) }];
    })(),
    (mark) => JSON.stringify(mark.rect),
    true,
    "--motion-fast",
  );
  const draggedPanes = new Set(
    drag === undefined || layout === undefined
      ? []
      : "pane" in drag.source
        ? unitOf(layout, drag.source.pane)
        : layout.tabs[drag.source.tab] === undefined
          ? []
          : paneIdsOf(layout.tabs[drag.source.tab]!.root),
  );
  const ghostLabel =
    drag === undefined || layout === undefined
      ? ""
      : "pane" in drag.source
        ? [...draggedPanes].map((id) => labels?.[id] ?? "").join("  ·  ")
        : (layout.tabs[drag.source.tab]?.name ??
          labels?.[layout.tabs[drag.source.tab]?.focused ?? ""] ??
          "");
  // A tab wears the mark of the Agent acting on one of its pages: the one
  // with the keys first.
  const tabTouch = (tab: LayoutTab) => {
    const panes = leaves({ tabs: [tab], active: 0 });
    const touched = [
      ...panes.filter((one) => one.id === tab.focused),
      ...panes.filter((one) => one.id !== tab.focused),
    ]
      .map((one) => toucher(one, touches, everyAgent))
      .find((one) => one !== undefined);
    return touched === undefined ? {} : { touched };
  };
  const [lockRefused, setLockRefused] = useState(0);
  useEffect(
    () =>
      bridge.onLockRefused(() => {
        setLockRefused((count) => count + 1);
      }),
    [bridge],
  );

  return (
    <div className="app-shell pane-tree" ref={treeRef}>
      {strip ? (
        <TabStrip
          label={`${label} のタブ`}
          lockRefused={lockRefused}
          paneDrop={
            drag?.drop === "new-tab"
              ? "end"
              : drag?.drop !== undefined &&
                  typeof drag.drop === "object" &&
                  "tab" in drag.drop
                ? drag.drop.tab
                : undefined
          }
          onDragOut={tabDragged}
          onDropOut={tabDropped}
          tabs={layout.tabs.map((tab, index) => {
            const title = tab.name ?? labels?.[tab.focused] ?? "";
            const number = String(index + 1);
            const kind =
              leaves({ tabs: [tab], active: 0 }).find(
                (one) => one.id === tab.focused,
              )?.of ?? "terminal";
            return {
              // Its first pane: the same whichever of its panes has the keys.
              key: leaves({ tabs: [tab], active: 0 })[0]?.id ?? tab.focused,
              // The kind of its focused page.
              icon: <PageKindGlyph of={kind} />,
              label: title === "" ? `タブ ${number}` : title,
              current: index === layout.active,
              title: `${title === "" ? "タブ" : title}  ·  pane tab ${number}`,
              // The close, where a locked tab has its lock.
              ...(tab.locked === true
                ? { locked: "固定されたタブ" }
                : {
                    close: {
                      label: "タブを閉じる",
                      title: nameWithKeys(
                        "タブを閉じる",
                        ["pane", ...paneKeyWords("X")],
                        keys,
                      ),
                    },
                  }),
              ...tabMarks(tab, agents, index === layout.active),
              ...tabTouch(tab),
              ...(tab.broadcast === true
                ? {
                    broadcast: {
                      label:
                        "同時入力中: このタブのターミナルのどれかに入力すると、すべてに入力されます",
                      glyph: <BroadcastGlyph />,
                    },
                  }
                : {}),
            };
          })}
          onSelect={(index) => {
            act(["tab", String(index + 1)]);
          }}
          onMove={(from, to) => {
            // `tab move` moves the tab on screen: the dragged one is shown first.
            bridge
              .paneAct(workspaceId, ["tab", String(from + 1)])
              .then(() =>
                bridge.paneAct(workspaceId, ["tab", "move", String(to + 1)]),
              )
              .catch(reportFailure);
          }}
          // The prefix's `X`, on the tab pressed: named by the pane that has
          // its keys.
          onClose={(index) => {
            const tab = layout.tabs[index];
            if (tab === undefined) return;
            act(
              paneKeyWords("X").map((word) =>
                word === "focused" ? tab.focused : word,
              ),
            );
          }}
          // The prefix's `c`: the picker on what opens in the new tab.
          onNew={() => {
            act(paneKeyWords("c"));
          }}
          onOverflow={() => {
            act(["focus", "--choose"]);
          }}
        />
      ) : null}
      <div className="pane-body pane-layout" ref={bodyRef}>
        {layout === undefined && ended !== undefined ? (
          <Failure
            summary="このターミナルは終了しました"
            detail={ended}
            actions={{
              primary: {
                label: "新しいターミナル",
                run: () => {
                  act(["tab", "new"]);
                },
              },
            }}
          />
        ) : layout === undefined ? (
          // A Workspace starts with nothing, and may stay so. Its way on is
          // the prefix's `c`, the same line and the same picker (a terminal,
          // an Agent, a browser, the Editor, …), named with the keys bound
          // to it.
          <Empty
            title="何も開いていません"
            message="開いたターミナルやファイルがここに並びます。"
            actions={{
              primary: {
                label: nameWithKeys(
                  "開くものを選ぶ…",
                  ["pane", ...paneKeyWords("c")],
                  keys,
                ),
                run: () => {
                  act(paneKeyWords("c"));
                },
              },
            }}
          />
        ) : null}
      </div>
      {onTab.map((pane) => {
        const there = rendered?.get(pane.id);
        const box = shown?.panes.get(pane.id);
        if (there?.kind !== "dimmed" || box === undefined) return null;
        const name = labels?.[pane.id] ?? "";
        const live = labels?.[there.at] ?? "";
        // An empty slot: not a card. The whole slot is the press target.
        return (
          <button
            key={pane.id}
            type="button"
            className="pane-placeholder"
            data-pane={pane.id}
            style={px(box)}
            title={`pane focus ${pane.id}`}
            onClick={() => {
              act(["focus", pane.id]);
            }}
          >
            <span className="mac-empty-title">
              {name === "" ? "このページ" : name}
            </span>
            <span className="mac-empty-message">
              {live === ""
                ? "別のペーンに表示中です。押すとここに表示します。"
                : `${live} に表示中です。押すとここに表示します。`}
            </span>
          </button>
        );
      })}
      {onTab.map((pane) => {
        const box = shown?.panes.get(pane.id);
        if (box === undefined || layout === undefined) return null;
        const zoomed = active?.zoomed === pane.id;
        const focused = active?.focused === pane.id && (many || zoomed);
        const locked = lockedAt(layout, pane.id);
        const broadcast = receivesBroadcast(layout, pane.id);
        const touch = toucher(pane, touches, everyAgent);
        return [
          // The card's own edge, outside the card: the accent on the pane
          // with the keys while its tab shows more than one, or zoomed.
          <div
            key={`edge:${pane.id}`}
            className="pane-edge"
            data-pane={pane.id}
            data-focused={focused ? "" : undefined}
            data-broadcast={broadcast ? "" : undefined}
            data-touched={touch === undefined ? undefined : ""}
            style={{
              ...px(box),
              ...(touch === undefined ? {} : { "--touch": touch.colour }),
            }}
          />,
          <PaneHandle
            key={`handle:${pane.id}`}
            pane={pane.id}
            // At the inset from the card's top and right edges.
            style={{
              top: box.y + PANE_INSET,
              right: size.width - (box.x + box.width) + PANE_INSET,
            }}
            near={near === pane.id}
            beneath={pane.under?.at(-1)?.of}
            shared={sharedPages.has(`${pane.of}\u0000${pageOf(pane)}`)}
            zoomed={zoomed}
            broadcast={broadcast}
            locked={locked}
            bound={unitOf(layout, pane.id).length > 1}
            dragged={draggedPanes.has(pane.id)}
            act={act}
            // A lone pane of a lone tab has nowhere to go.
            {...(onTab.length > 1 || layout.tabs.length > 1
              ? {
                  onGrip: (event: React.PointerEvent<HTMLElement>) => {
                    startDrag(pane.id, event);
                  },
                }
              : {})}
          />,
        ];
      })}
      {/* The cards left behind dim in place. */}
      {onTab.map((pane) => {
        const box = shown?.panes.get(pane.id);
        return box === undefined || !draggedPanes.has(pane.id) ? null : (
          <div key={`dim:${pane.id}`} className="pane-dim" style={px(box)} />
        );
      })}
      {/* The one drop mark; moved, the old one fades as the new one comes. */}
      {marks.map(({ item, leaving }) => (
        <div
          key={JSON.stringify(item.rect)}
          className="pane-drop"
          data-where={item.where}
          data-leaving={leaving ? "" : undefined}
          style={px(item.rect)}
        />
      ))}
      {drag === undefined || ghostSlot === null
        ? null
        : createPortal(
            <div className="pane-drag-ghost" ref={ghostRef} aria-hidden="true">
              <span className="pane-drag-ghost-label">
                {ghostLabel === "" ? "ペーン" : ghostLabel}
              </span>
            </div>,
            ghostSlot,
          )}
      {(shown?.seams ?? []).map((seam) => {
        const path = seam.path.join(".");
        const tab = layout?.active ?? 0;
        return (
          <PaneSeam
            key={`${path}:${String(seam.index)}`}
            seam={seam}
            dragging={dividing?.path === path}
            least={least[seam.axis]}
            onPreview={(shares) => {
              previewLayout({ dividing: { workspaceId, tab, path, shares } });
            }}
            onCommit={(shares) => {
              // In pixels: a fixed pane's size is the pixels it was given.
              bridge
                .paneDivide(
                  workspaceId,
                  tab,
                  seam.path,
                  shares.map((share) => share * seam.room),
                )
                .catch(reportFailure)
                .finally(() => {
                  previewLayout({ dividing: null });
                });
            }}
            onCancel={() => {
              previewLayout({ dividing: null });
            }}
            onEqualize={() => {
              act(["equalize"]);
            }}
          />
        );
      })}
    </div>
  );
}
