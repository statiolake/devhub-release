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

import type { WorkspaceId } from "../../model/ids";
import { commandTitle } from "../../model/commands";
import { usePageMarks } from "../pageMarks";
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
import { agentStatus, type SaidStatus } from "../components/StatusMark";
import { agentWord } from "../components/sidebar/status";
import type { AgentWire } from "../../ipc/appShell";
import { shellBridge } from "../window/bridge";
import { PaneSeam } from "./PaneSeam";
import {
  previewLayout,
  previewUntil,
  useWindowLayout,
} from "../window/arrangement";
import { documentModel, useModel } from "../model/documentModel";
import { APPEARANCE } from "../../model/configTables/appearance";
import {
  allPanes,
  type WorkspaceLayout,
  type LayoutTab,
  type PaneNode,
} from "../../model/layoutShape";
import { lockedAt, receivesBroadcast, unitOf } from "../../model/layoutTree";
import { pageHeld, pageTouchKey, type PageLook } from "../../model/pageKinds";
import { tabName, toldApart } from "../../model/tabNames";
import { renderings } from "../../model/layoutRenderings";
import { PANE_LEAST_WIDTH } from "../../model/layoutPlaces";
import { GROUP_COLOUR_COUNT } from "../../model/innerTabs";
import { placedAt } from "../../model/geometry";
import {
  dividedSizes,
  pageKey,
  PANE_INSET,
  treePanes,
} from "../../model/windowLayout";
import type { PaneBridge } from "../../ipc/contract";
import { treeOf } from "../../ipc/window";
import { paneKeyWords } from "../../model/paneCommands";
import { KeyHints } from "../components/shell/KeyHints";
import { nameWithKeys } from "../../model/keybindings";
import { useKeysByLine } from "../model/keysByLine";
import { TabStrip } from "../components/tabStrip/TabStrip";
import { groupAgentItem, openRowMenu } from "../components/sidebar/rowMenu";
import { runCommandLine } from "../window/runCommandLine";
import { paneActs, paneMenu, tabMenu, type PaneMenuPorts } from "./paneMenu";
import {
  BroadcastGlyph,
  HandleGrip,
  PaneHandle,
  PageKindGlyph,
} from "./PaneHandle";
import { tabKeys, type KeyedTab } from "./tabKeys";
import { useHandleAsk } from "./useHandleAsk";
import { usePaneDrag } from "./usePaneDrag";
import { Empty, Failure } from "../components/shell/SurfaceState";
import { measureFont } from "../grid/painter";
import { terminalCellFont } from "../grid/cellFont";

/** What a tab's marks and a pane's toucher read of an Agent. */
type TabAgent = Pick<AgentWire, "id" | "drawn" | "name" | "ordinal">;

function tabAgent({ id, drawn, name, ordinal }: AgentWire): TabAgent {
  return { id, drawn, name, ordinal };
}

/** The states of an Agent a tab says, the one that most needs the person first. */
const TAB_STATES = ["asking", "failed", "working", "unread"] as const;

/**
 * The Sidebar's mark on a tab, from the Agents it shows: the state of the
 * one that most needs the person (it asks, it failed, it works, it
 * finished unseen), as its row in the Sidebar says it. Unread is never on
 * the tab on screen, whose panes are in sight.
 */
function tabMarks(
  tab: LayoutTab,
  agents: readonly TabAgent[],
  shown: boolean,
): { readonly state?: SaidStatus & { readonly whose: string } } {
  const here = allPanes({ tabs: [tab], active: 0 })
    .filter((pane) => pane.of === "agent")
    .map((pane) => agents.find((one) => one.id === pageHeld(pane)))
    .filter((one) => one !== undefined)
    .map((one) => ({
      status: agentStatus(one.drawn.status, one.drawn.unread),
      word: agentWord(one.drawn.status, one.drawn.unread),
      whose: one.name,
    }));
  for (const status of TAB_STATES) {
    if (status === "unread" && shown) continue;
    const one = here.find((agent) => agent.status === status);
    if (one !== undefined) return { state: one };
  }
  return {};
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
  const id = touches?.[pageTouchKey(pane.of, pageHeld(pane))];
  const agent =
    id === undefined ? undefined : agents.find((one) => one.id === id);
  if (agent === undefined) return undefined;
  const slot =
    (((agent.ordinal - 1) % GROUP_COLOUR_COUNT) + GROUP_COLOUR_COUNT) %
    GROUP_COLOUR_COUNT;
  return {
    label: `${agent.name} が操作中`,
    colour: `var(--group-${String(slot + 1)})`,
  };
}

export const PaneApp = memo(function PaneApp({
  workspaceId,
  width,
  height,
  zoom,
}: {
  readonly workspaceId: WorkspaceId;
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
        looks: workspace.pageLooks,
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
      looks={view.looks}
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
  looks,
  ended,
  appearance,
  size,
  zoom,
}: {
  readonly bridge: PaneBridge;
  readonly reportFailure: (failure: unknown) => void;
  readonly workspaceId: WorkspaceId;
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
  /** What a page drawn as other than its kind is drawn as, by id. */
  readonly looks: Readonly<Record<string, PageLook>> | undefined;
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
  const acts = useMemo(
    () => paneActs(bridge, workspaceId, reportFailure),
    [bridge, workspaceId, reportFailure],
  );
  const act = useCallback(
    (words: readonly string[]) => {
      void acts(words);
    },
    [acts],
  );
  const menuPorts: PaneMenuPorts = { act: acts, command: runCommandLine };

  // The area in cells, told to main whenever it changes: what a new pane
  // is made at, and what starts a terminal when nothing is laid out.
  const fontFamily = appearance?.terminalFontFamily;
  const fontSize = appearance?.terminalFontSize;
  const lineHeight = appearance?.terminalLineHeight;
  const margin =
    appearance?.terminalMargin ?? APPEARANCE.keys.terminal_margin.default;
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
      : allPanes({ tabs: [active], active: 0 });
  // More than one pane on screen: the one with the keys is marked.
  const many = active?.zoomed === undefined && onTab.length > 1;

  // A pane keeps two cells at least, along either axis.
  const least = {
    row: 2 * cell.width + 2 * margin * zoom,
    column: 2 * cell.height + 2 * margin * zoom,
  };

  const strip = layout?.tabs ?? [];
  const boxes = shown?.panes;
  const rootRef = useRef<HTMLDivElement>(null);
  const { near, over } = useHandleAsk(
    rootRef,
    boxes,
    (id) => onTab.find((pane) => pane.id === id)?.of === "browser",
  );
  // A page with panes in several tabs is shared.
  const sharedPages = new Set<string>();
  if (layout !== undefined) {
    const tabsOf = new Map<string, Set<number>>();
    layout.tabs.forEach((tab, index) => {
      for (const pane of allPanes({ tabs: [tab], active: 0 })) {
        const key = `${pane.of}\u0000${pageHeld(pane)}`;
        const at = tabsOf.get(key) ?? new Set<number>();
        at.add(index);
        tabsOf.set(key, at);
      }
    });
    for (const [key, at] of tabsOf) if (at.size > 1) sharedPages.add(key);
  }
  const { drag, startPane, tabOut, tabLetGo } = usePaneDrag({
    workspaceId,
    layout,
    boxes,
    labels,
    root: () => rootRef.current,
    act,
  });
  // A tab wears the mark of the Agent acting on one of its pages: the one
  // with the keys first.
  const tabTouch = (tab: LayoutTab) => {
    const panes = allPanes({ tabs: [tab], active: 0 });
    const touched = [
      ...panes.filter((one) => one.id === tab.focused),
      ...panes.filter((one) => one.id !== tab.focused),
    ]
      .map((one) => toucher(one, touches, everyAgent))
      .find((one) => one !== undefined);
    return touched === undefined ? {} : { touched };
  };
  // What its pages say of themselves: anything unsaved, and how git has the
  // file of the one with the keys, which its name is.
  const marks = usePageMarks();
  const markOf = (pane: PaneNode | undefined) =>
    pane === undefined
      ? undefined
      : marks.get(pageKey(workspaceId, pane.of, pageHeld(pane)));
  const pageMark = (tab: LayoutTab) => {
    const panes = allPanes({ tabs: [tab], active: 0 });
    const git = markOf(panes.find((one) => one.id === tab.focused))?.git;
    return {
      modified: panes.some((one) => markOf(one)?.modified === true),
      ...(git === undefined ? {} : { git }),
    };
  };
  const tabsWere = useRef<readonly KeyedTab[]>([]);
  const tabsKeyed = tabKeys(
    tabsWere.current,
    strip.map((tab) =>
      allPanes({ tabs: [tab], active: 0 }).map((one) => one.id),
    ),
  );
  useLayoutEffect(() => {
    tabsWere.current = tabsKeyed;
  });
  const told = toldApart(strip.map((tab) => tabName(tab, labels)));
  // With no pane at all, the whole area's edge.
  const refusedBox =
    active === undefined ? whole : shown?.panes.get(active.focused);
  // How often each mark has answered a refused key.
  const [refused, setRefused] = useState({ lock: 0, pane: 0 });
  useEffect(
    () =>
      bridge.onKeyRefused((at) => {
        setRefused((counts) => ({ ...counts, [at]: counts[at] + 1 }));
      }),
    [bridge],
  );

  return (
    <div className="app-shell pane-tree" ref={rootRef}>
      {/* There with no tab too: the first one moves nothing. */}
      <TabStrip
        label={`${label} のタブ`}
        lockRefused={refused.lock}
        paneDrop={
          drag?.drop === "new-tab"
            ? "end"
            : drag?.drop !== undefined &&
                typeof drag.drop === "object" &&
                "tab" in drag.drop
              ? drag.drop.tab
              : undefined
        }
        onDragOut={tabOut}
        onDropOut={tabLetGo}
        tabs={strip.map((tab, index) => {
          const panes = allPanes({ tabs: [tab], active: 0 });
          const title = tabName(tab, labels);
          const { lead, number: of } = told[index]!;
          const number = String(index + 1);
          const kind =
            panes.find((one) => one.id === tab.focused)?.of ?? "terminal";
          return {
            key: tabsKeyed[index]!.key,
            // The kind of its focused page.
            icon: <PageKindGlyph of={looks?.[tab.focused] ?? kind} />,
            label: title === "" ? `タブ ${number}` : title,
            lead: lead.length,
            file: kind === "editor" && tab.name === undefined,
            ...(of === undefined ? {} : { details: [{ text: String(of) }] }),
            current: index === layout?.active,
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
            ...tabMarks(tab, agents, index === layout?.active),
            ...tabTouch(tab),
            ...pageMark(tab),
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
          void acts(["tab", String(from + 1)], ["tab", "move", String(to + 1)]);
        }}
        // The prefix's `X`, on the tab pressed: named by the pane that has
        // its keys.
        onClose={(index) => {
          const tab = strip[index];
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
        onMenu={(index, at) => {
          const tab = strip[index];
          if (tab === undefined) return;
          openRowMenu(
            tabMenu(menuPorts, tab.focused, {
              locked: tab.locked === true,
              first: index === 0 || strip[index - 1]?.locked === true,
              last: index === strip.length - 1,
            }),
            at,
          );
        }}
        onOverflow={() => {
          act(["focus", "--choose"]);
        }}
      />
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
          // an Agent, a browser, the Editor, …); the keys bound to it are
          // told in its tooltip.
          <Empty
            title="何も開いていません"
            message="開いたターミナルやファイルがここに並びます。"
            actions={{
              primary: {
                label: "開くものを選ぶ…",
                title: nameWithKeys(
                  "開くものを選ぶ…",
                  ["pane", ...paneKeyWords("c")],
                  keys,
                ),
                run: () => {
                  act(paneKeyWords("c"));
                },
              },
            }}
          >
            <KeyHints
              hints={[
                {
                  name: "開くものを選ぶ",
                  keys: keys?.[["pane", ...paneKeyWords("c")].join(" ")]?.[0],
                },
                {
                  // Named, not run: no 「…」 of what asks further.
                  name: commandTitle("open_command_line").replace(/…$/u, ""),
                  keys: keys?.["open_command_line"]?.[0],
                },
                {
                  name: commandTitle("show_chord_help"),
                  keys: keys?.["show_chord_help"]?.[0],
                },
              ]}
            />
          </Empty>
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
            style={placedAt(box)}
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
      {
        // A key found nothing for it here: the focused pane's edge answers, a
        // new element each time, so a second one starts over. One element
        // outside the panes' own, so that moving the keys never plays it.
        refused.pane > 0 && refusedBox !== undefined ? (
          <div
            key={`refused:${String(refused.pane)}`}
            className="pane-edge"
            data-refused=""
            style={placedAt(refusedBox)}
          />
        ) : null
      }
      {onTab.map((pane) => {
        const box = shown?.panes.get(pane.id);
        if (box === undefined || layout === undefined) return null;
        const zoomed = active?.zoomed === pane.id;
        const focused = active?.focused === pane.id && (many || zoomed);
        const locked = lockedAt(layout, pane.id);
        const broadcast = receivesBroadcast(layout, pane.id);
        const under = pane.under?.at(-1);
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
              ...placedAt(box),
              ...(touch === undefined ? {} : { "--touch": touch.colour }),
            }}
          />,
          // Where the handle is asked for, while the pointer is in the pane.
          // A pane alone that cannot be moved has only its close there.
          onTab.length > 1 || (layout.tabs.length > 1 && !locked) ? (
            <HandleGrip
              key={`grip:${pane.id}`}
              style={{
                top: box.y - PANE_INSET,
                right: size.width - (box.x + box.width) + PANE_INSET,
                height: PANE_INSET,
              }}
              shown={over === pane.id && near !== pane.id && drag === undefined}
            />
          ) : null,
          <PaneHandle
            key={`handle:${pane.id}`}
            pane={pane.id}
            // At the inset from the card's top and right edges.
            style={{
              top: box.y + PANE_INSET,
              right: size.width - (box.x + box.width) + PANE_INSET,
            }}
            near={near === pane.id}
            beneath={under && (looks?.[under.id] ?? under.of)}
            shared={sharedPages.has(`${pane.of}\u0000${pageHeld(pane)}`)}
            zoomed={zoomed}
            broadcast={broadcast}
            locked={locked}
            bound={unitOf(layout, pane.id).length > 1}
            dragged={drag?.panes.has(pane.id) === true}
            act={act}
            menu={[
              ...(pane.of === "agent"
                ? [groupAgentItem(pageHeld(pane), reportFailure)]
                : []),
              ...paneMenu(menuPorts, pane.id, {
                locked,
                alone: onTab.length === 1,
              }),
            ]}
            // A lone pane of a lone tab has nowhere to go.
            {...(onTab.length > 1 || layout.tabs.length > 1
              ? {
                  onGrip: (event: React.PointerEvent<HTMLElement>) => {
                    startPane(pane.id, event);
                  },
                }
              : {})}
          />,
        ];
      })}
      {/* The cards left behind dim in place. */}
      {onTab.map((pane) => {
        const box = shown?.panes.get(pane.id);
        return box === undefined || drag?.panes.has(pane.id) !== true ? null : (
          <div
            key={`dim:${pane.id}`}
            className="pane-dim"
            style={placedAt(box)}
          />
        );
      })}
      {(shown?.seams ?? []).map((seam) => {
        if (layout === undefined) return null;
        const path = seam.path.join(".");
        const tab = layout.active;
        return (
          <PaneSeam
            // Of this tab and this many panes: a drag is given up when the
            // split it shares out is another.
            key={[tab, path, seam.index, seam.sizes.length].join(":")}
            seam={seam}
            least={least[seam.axis]}
            onPreview={(sizes) => {
              previewLayout({ dividing: { workspaceId, tab, path, sizes } });
            }}
            onCommit={(sizes) => {
              const divided = bridge.paneDivide(
                workspaceId,
                tab,
                seam.path,
                dividedSizes(layout, whole, { workspaceId, tab, path, sizes }),
              );
              divided.catch(reportFailure);
              previewUntil("dividing", divided);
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
