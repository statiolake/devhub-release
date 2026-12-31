/**
 * A Workspace's layout tree's own UI (`model/layoutTree.ts`,
 * `docs/panes.md`). The tree is DevHub's, kept in the app model
 * and said once, on the window's arrangement (`treeOf`); this region draws
 * what belongs to the tree and nothing else. Each page's renderer is a region
 * of its own, laid at its live pane (`windowRegions`, `PageApp.tsx`), over
 * this one.
 *
 * Everything the pointer does here is a `pane` command, so the keys
 * (`[[keybindings]]`), the `:` line and `devhub pane …` do the same.
 */

import { type PageTouches } from "../../model/appModel";
import { ringPlace } from "../../model/ringPlace";
import { hasNoArea, wholeOf, placedAt, type Size } from "../../model/geometry";
import { onResize } from "../onResize";
import { agentsOf, workspaceById } from "../../ipc/snapshotReading";
import type { AgentId, WorkspaceId } from "../../model/ids";
import { commandLabel, commandTitle } from "../../model/commands";
import { usePageMarks } from "../pageMarks";
import { startupMark } from "../startupMarks";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { agentStatus } from "../components/StatusMark";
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
import { monospaceFontOf, type MonospaceFont } from "../../model/fontFamily";
import { APPEARANCE } from "../../model/configTables/appearance";
import {
  focusedInTab,
  type LayoutTab,
  type PaneNode,
  panesOfTab,
  panesSeen,
  placeOfTab,
  tabOnScreen,
} from "../../model/layoutShape";
import { lockedAt, unitOf, maySitAt } from "../../model/layoutTree";
import { isPageOf, type Page, type PageGlyph } from "../../model/page";
import {
  broadcastReceivers,
  pageOf,
  type WorkspacePages,
} from "../../model/workspacePages";
import type { PageId, TabId } from "../../model/ids";
import {
  type PageFaces,
  tabNumber,
  tabName,
  tabTitle,
  toldApart,
} from "../../model/tabNames";
import { drawnElsewhere } from "../../model/layoutRenderings";
import { PANE_LEAST_WIDTH } from "../../model/layoutPlaces";
import { GROUP_COLOUR_COUNT } from "../../model/innerTabs";
import {
  dividedSizes,
  treePanes,
  dividingIn,
  ownPageKey,
} from "../../model/windowLayout";
import type { PaneBridge } from "../../ipc/contract";
import { treeOf } from "../../ipc/window";
import { paneKeyWords, CLOSE_TAB } from "../../model/paneCommands";
import { KeyHints } from "../components/shell/KeyHints";
import { nameWithKeys } from "../../model/keybindings";
import { useKeysByLine } from "../model/keysByLine";
import { TabStrip, type StripTab } from "../components/tabStrip/TabStrip";
import { groupAgentItem, openRowMenu } from "../components/sidebar/rowMenu";
import { runCommandLine } from "../window/runCommandLine";
import {
  closeTabWords,
  paneActs,
  paneMenu,
  tabMenu,
  type PaneMenuPorts,
} from "./paneMenu";
import {
  BROADCASTING,
  BroadcastGlyph,
  HandleGrip,
  PaneHandle,
  PageKindGlyph,
} from "./PaneHandle";
import { handleCorner } from "./handleZone";
import { useHandleAsk } from "./useHandleAsk";
import { usePaneDrag } from "./usePaneDrag";
import { Empty, Failure } from "../components/shell/SurfaceState";
import { terminalCell } from "../grid/cellFont";
import { cellsHeld } from "../../ipc/terminal";
import { operatedBy } from "../pageHost/pageName";
import { showTabWords } from "./paneDrop";

const CHOOSE_WHAT_TO_OPEN = "開くものを選ぶ…";

type TabAgent = Pick<AgentWire, "id" | "drawn" | "name" | "ordinal">;

const agentShown = ({ content }: Page): AgentId | undefined =>
  content.kind === "agent" ? content.agentId : undefined;

function tabAgent({ id, drawn, name, ordinal }: AgentWire): TabAgent {
  return { id, drawn, name, ordinal };
}

/** The states of an Agent a tab says, the one that most needs the person first. */
const TAB_STATES = ["asking", "failed", "working", "unread"] as const;

/** Unread is never on the tab on screen, whose panes are in sight. */
function tabMarks(
  tree: WorkspacePages,
  tab: LayoutTab,
  agents: readonly TabAgent[],
  shown: boolean,
): { readonly state?: StripTab["state"] } {
  const here = panesOfTab(tab)
    .flatMap(({ pageId }) => {
      const { content } = pageOf(tree, pageId);
      return content.kind === "agent"
        ? agents.filter((one) => one.id === content.agentId)
        : [];
    })
    .map((one) => ({
      status: agentStatus(one.drawn),
      word: agentWord(one.drawn),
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
 * The one source of the look of a tab and a pane an Agent acts on
 * (`docs/design-language.md`, "A pane an Agent acts on").
 */
function toucher(
  pane: PaneNode,
  touches: PageTouches | undefined,
  agents: readonly TabAgent[],
): NonNullable<StripTab["touched"]> | undefined {
  const id = touches?.[pane.pageId];
  const agent =
    id === undefined ? undefined : agents.find((one) => one.id === id);
  if (agent === undefined) return undefined;
  const slot = ringPlace(agent.ordinal - 1, GROUP_COLOUR_COUNT);
  return {
    label: operatedBy(agent.name),
    colour: `var(--group-${String(slot + 1)})`,
  };
}

const NO_FACES: PageFaces = {};

export const PaneApp = memo(function PaneApp({
  workspaceId,
  size,
  zoom,
}: {
  readonly workspaceId: WorkspaceId;
  /** The region's size (`windowRegions`): what its panes tile. */
  readonly size: Size;
  /** The terminals' zoom, which a cell's size is measured at. */
  readonly zoom: number;
}) {
  const bridge = useMemo(() => shellBridge(), []);
  const reportFailure = documentModel(bridge).raise;
  const view = useModel(
    ["snapshot", "appearance", "arrangement"],
    ({ snapshot, appearance, arrangement }) => {
      if (snapshot === undefined) return undefined;
      const workspace = workspaceById(snapshot, workspaceId);
      // The tree outlives its Workspace by at most one projection: main takes
      // the region away once the Workspace is gone from the model.
      if (workspace === undefined) return null;
      const touching = new Set(Object.values(workspace.touches ?? {}));
      return {
        label: workspace.label,
        agents: workspace.agents.map(tabAgent),
        touches: workspace.touches,
        everyAgent: agentsOf(snapshot)
          .filter((agent) => touching.has(agent.id))
          .map(tabAgent),
        tree: treeOf(arrangement, workspace.id),
        faces: workspace.faces,
        ended: workspace.layoutEnded,
        font: appearance && monospaceFontOf(appearance),
        margin: appearance?.terminalMargin,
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
      {...view}
      size={size}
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
  tree,
  faces = NO_FACES,
  ended,
  font,
  margin = APPEARANCE.keys.terminal_margin.default,
  size,
  zoom,
}: {
  readonly bridge: PaneBridge;
  readonly reportFailure: (failure: unknown) => void;
  readonly workspaceId: WorkspaceId;
  readonly label: string;
  readonly agents: readonly TabAgent[];
  readonly touches: PageTouches | undefined;
  /** The Agents acting here (one may be another Workspace's). */
  readonly everyAgent: readonly TabAgent[];
  readonly tree: WorkspacePages | undefined;
  readonly faces: PageFaces | undefined;
  readonly ended: string | undefined;
  /** The terminals' font and margin; undefined: the appearance is not here yet. */
  readonly font: MonospaceFont | undefined;
  readonly margin: number | undefined;
  readonly size: Size;
  readonly zoom: number;
}) {
  const layout = tree?.layout;
  const pageIn = (pane: PaneNode) => pageOf(tree!, pane.pageId);
  const glyphOf = (id: PageId): PageGlyph =>
    faces[id]?.glyph ?? pageOf(tree!, id).content.kind;
  const bodyRef = useRef<HTMLDivElement>(null);
  const keys = useKeysByLine();
  const dividing = useWindowLayout(({ preview }) =>
    dividingIn(preview, workspaceId),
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

  // The area in cells, told to main whenever it changes.
  const cell = useMemo(() => terminalCell(font, zoom), [font, zoom]);
  const margins = 2 * margin * zoom;
  const tabs = layout?.tabs.length ?? 1;
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    let told = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tell = () => {
      const box = body.getBoundingClientRect();
      const { width, height } = box;
      if (hasNoArea(box)) return;
      const area = {
        cols: cellsHeld((width - margins) / cell.width),
        rows: cellsHeld((height - margins) / cell.height),
        least: { cols: Math.ceil(PANE_LEAST_WIDTH / cell.width) },
        cell: { width: cell.width, height: cell.height },
      };
      const key = `${String(area.cols)}x${String(area.rows)}/${String(area.least.cols)}/${String(cell.width)}x${String(cell.height)}`;
      if (key === told) return;
      told = key;
      bridge.paneShown(workspaceId, area).catch(reportFailure);
    };
    tell();
    const off = onResize([body], () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(tell, 100);
    });
    return () => {
      off();
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [bridge, workspaceId, reportFailure, cell, margins, tabs]);

  // In this region's own coordinates.
  const whole = wholeOf(size);
  const panes =
    layout === undefined ? undefined : treePanes(layout, whole, dividing);
  const shown =
    layout === undefined
      ? undefined
      : panes?.[placeOfTab(layout, layout.activeId)];
  const active = tabOnScreen(layout);
  const elsewhere = layout === undefined ? undefined : drawnElsewhere(layout);
  const onTab =
    layout === undefined || active === undefined ? [] : panesOfTab(active);
  const many = active !== undefined && panesSeen(active).length > 1;

  // A pane keeps two cells at least, along either axis.
  const least = {
    row: 2 * cell.width + margins,
    column: 2 * cell.height + margins,
  };

  const strip = layout?.tabs ?? [];
  const boxes = shown?.panes;
  const rootRef = useRef<HTMLDivElement>(null);
  const { near, over } = useHandleAsk(rootRef, boxes, (id) => {
    const pane = onTab.find((one) => one.id === id);
    return pane !== undefined && isPageOf(pageIn(pane), "browser");
  });
  const receiving = new Set(
    tree === undefined
      ? []
      : broadcastReceivers(tree).flatMap((set) => set.map(({ id }) => id)),
  );
  /** Whether panes of several tabs show the page. */
  const inSeveralTabs = (id: PageId) =>
    strip.filter((tab) => panesOfTab(tab).some((one) => one.pageId === id))
      .length > 1;
  const { drag, startPane, tabOut, tabLetGo } = usePaneDrag({
    workspaceId,
    layout,
    boxes,
    tree,
    faces,
    root: () => rootRef.current,
    act,
  });
  const tabTouch = (tab: LayoutTab) => {
    const panes = panesOfTab(tab);
    const touched = [
      ...panes.filter((one) => one.id === tab.focusedId),
      ...panes.filter((one) => one.id !== tab.focusedId),
    ]
      .map((one) => toucher(one, touches, everyAgent))
      .find((one) => one !== undefined);
    return touched === undefined ? {} : { touched };
  };
  // How git has a file and an extension's badge are the focused pane's, which
  // the tab is named by.
  const marks = usePageMarks();
  const markOf = (pane: PaneNode | undefined) =>
    pane === undefined ? undefined : marks.get(ownPageKey(pane.pageId));
  const pageMark = (tab: LayoutTab) => {
    const panes = panesOfTab(tab);
    const { git, badge } = markOf(focusedInTab(tab)) ?? {};
    return {
      modified: panes.some((one) => markOf(one)?.modified === true),
      ...(git === undefined ? {} : { git }),
      ...(badge === undefined ? {} : { badge }),
    };
  };
  const show = (id: TabId): readonly string[] => showTabWords(layout!, id);
  const told = toldApart(strip.map((tab) => tabName(tab, faces)));
  const refusedBox =
    active === undefined ? whole : shown?.panes.get(active.focusedId);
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
          drag?.drop?.kind === "new-tab"
            ? { kind: "end" }
            : drag?.drop?.kind === "tab" && layout !== undefined
              ? { kind: "tab", index: placeOfTab(layout, drag.drop.tabId) }
              : undefined
        }
        onDragOut={(index, at) => {
          const tab = strip[index];
          if (tab !== undefined) tabOut(tab.id, at);
        }}
        onDropOut={tabLetGo}
        tabs={strip.map((tab, index) => {
          const title = tabName(tab, faces);
          const { lead, number: of } = told[index]!;
          const number = String(tabNumber(index));
          const page = pageIn(focusedInTab(tab)!);
          const current = tab.id === layout?.activeId;
          return {
            key: tab.id,
            icon: <PageKindGlyph glyph={glyphOf(page.id)} />,
            label: tabTitle(tab, faces, index),
            lead: lead.length,
            file: isPageOf(page, "editor") && tab.name === undefined,
            ...(of === undefined ? {} : { details: [{ text: String(of) }] }),
            current,
            title: `${title === "" ? "タブ" : title}  ·  pane tab ${number}`,
            ...(tab.locked === true
              ? { locked: "固定されたタブ" }
              : {
                  close: {
                    label: CLOSE_TAB,
                    title: nameWithKeys(
                      CLOSE_TAB,
                      ["pane", ...paneKeyWords("X")],
                      keys,
                    ),
                  },
                }),
            ...tabMarks(tree!, tab, agents, current),
            ...tabTouch(tab),
            ...pageMark(tab),
            ...(tab.broadcast === true
              ? {
                  broadcast: {
                    label: BROADCASTING,
                    glyph: <BroadcastGlyph />,
                  },
                }
              : {}),
          };
        })}
        onSelect={(index) => {
          const tab = strip[index];
          if (tab !== undefined) act(show(tab.id));
        }}
        onMove={(from, to) => {
          // `tab move` moves the tab on screen: the dragged one is shown first.
          const tab = strip[from];
          if (tab !== undefined)
            void acts(show(tab.id), ["tab", "move", String(tabNumber(to))]);
        }}
        onClose={(index) => {
          const tab = strip[index];
          if (tab === undefined) return;
          act(closeTabWords(tab.focusedId));
        }}
        onNew={() => {
          act(paneKeyWords("c"));
        }}
        onMenu={(index, at) => {
          const tab = strip[index];
          if (tab === undefined) return;
          openRowMenu(
            tabMenu(menuPorts, tab.focusedId, {
              locked: tab.locked === true,
              first: layout === undefined || !maySitAt(layout, index - 1),
              last: layout === undefined || !maySitAt(layout, index + 1),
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
          // A Workspace starts with nothing, and may stay so.
          <Empty
            title="何も開いていません"
            message="開いたターミナルやファイルがここに並びます。"
            actions={{
              primary: {
                label: CHOOSE_WHAT_TO_OPEN,
                title: nameWithKeys(
                  CHOOSE_WHAT_TO_OPEN,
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
                  name: commandLabel("open_command_line"),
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
        const drawnAt = elsewhere?.get(pane.id);
        const box = shown?.panes.get(pane.id);
        if (drawnAt === undefined || box === undefined) return null;
        const name = faces[pane.pageId]?.label ?? "";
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
              別のペーンに表示中です。押すとここに表示します。
            </span>
          </button>
        );
      })}
      {
        // A new element each time, so a second refusal starts over; and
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
        const { x, y } = handleCorner(box);
        const corner = { top: y, right: size.width - x };
        const zoomed = active?.zoomedId === pane.id;
        const focused = active?.focusedId === pane.id && (many || zoomed);
        const locked = lockedAt(layout, pane.id);
        const broadcast = receiving.has(pane.id);
        const under = pane.coveredIds.at(-1);
        const touch = toucher(pane, touches, everyAgent);
        const agentId = agentShown(pageIn(pane));
        return [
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
          // A pane alone that cannot be moved has only its close there.
          onTab.length > 1 || (layout.tabs.length > 1 && !locked) ? (
            <HandleGrip
              key={`grip:${pane.id}`}
              style={corner}
              shown={over === pane.id && near !== pane.id && drag === undefined}
            />
          ) : null,
          <PaneHandle
            key={`handle:${pane.id}`}
            paneId={pane.id}
            style={corner}
            near={near === pane.id}
            beneath={under && glyphOf(under)}
            shared={inSeveralTabs(pane.pageId)}
            zoomed={zoomed}
            broadcast={broadcast}
            locked={locked}
            bound={unitOf(layout, pane.id).length > 1}
            dragged={drag?.paneIds.has(pane.id) === true}
            act={act}
            menu={[
              ...(agentId === undefined
                ? []
                : [groupAgentItem(agentId, reportFailure)]),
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
      {onTab.map((pane) => {
        const box = shown?.panes.get(pane.id);
        return box === undefined ||
          drag?.paneIds.has(pane.id) !== true ? null : (
          <div
            key={`dim:${pane.id}`}
            className="pane-dim"
            style={placedAt(box)}
          />
        );
      })}
      {(shown?.seams ?? []).map((seam) => {
        if (layout === undefined) return null;
        const { splitId } = seam;
        return (
          <PaneSeam
            // Of this many panes: a drag is given up when the split it shares
            // out has others.
            key={[splitId, seam.index, seam.sizes.length].join(":")}
            seam={seam}
            least={least[seam.axis]}
            onPreview={(sizes) => {
              previewLayout({ dividing: { workspaceId, splitId, sizes } });
            }}
            onCommit={(sizes) => {
              const divided = bridge.paneDivide(
                workspaceId,
                splitId,
                dividedSizes(layout, whole, { workspaceId, splitId, sizes }),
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
