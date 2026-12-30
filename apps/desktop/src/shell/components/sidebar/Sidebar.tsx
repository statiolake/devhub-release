import { isAlone } from "../../../model/keyPress";
import { nameWithKeys } from "../../../model/keybindings";
import { IconButton } from "../IconButton";
import { goTo } from "../../../model/intents";
import { staysIn } from "../../window/focusAt";
import { leavesBy } from "../shell/leavesBy";
import { ASSIGN_AN_ISSUE } from "../../../model/noticeWords";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { previewLayout, previewUntil } from "../../window/arrangement";
import type {
  AgentWire,
  AppSnapshotWire,
  ContextWire,
  WorkspaceWire,
} from "../../../ipc/appShell";
import {
  clampSidebarWidth,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
} from "../../../model/sidebarWidth";
import {
  orchestratorsAgent,
  sidebarWorkspaces,
} from "../../../model/sidebarOrder";
import { EMPTY_BOARD } from "../../../ipc/orchestratorBoard";
import type { MayRun } from "../../../model/commands";
import { useSidebar, useSidebarDispatch } from "../../sidebar/SidebarContext";
import { UsageLimits } from "./UsageLimits";
import { shellBridge } from "../../window/bridge";
import { runCommandLine } from "../../window/runCommandLine";
import { useContextOf, useModel } from "../../model/documentModel";
import { useKeysHere } from "../../model/keysByLine";
import { Divider } from "../Divider";
import { Glyph } from "./icons";
import { RowTooltip } from "./RowTooltip";
import {
  agentMenuItems,
  groupAgentItem,
  openRowMenu,
  workspaceMenuItems,
} from "./rowMenu";
import {
  arrangementOf,
  groupByLane,
  orchestratorItems,
} from "./orchestratorLanes";
import { useSettledArrangement } from "./orchestratorGroup";
import { useGlide } from "../../glide";
import { useLingering } from "../../motion";
import { useChordKeys } from "../../ChordKeys";
import { useSharedStructure } from "../../model/sharedStructure";
import { useKeptScroll } from "./useKeptScroll";
import { useReorder } from "./useReorder";
import { TREE_ITEM } from "./treeItem";
import { useTreeWalk } from "./useTreeWalk";
import { useSidebarOverlay } from "./useSidebarOverlay";
import { ORCHESTRATOR_IDENTITY, rowIdentity } from "./rowDescription";
import { AgentRowItem } from "./AgentRow";
import {
  ClosingGhostRow,
  WorkspaceRow,
  type RowPlace,
  type RowSelection,
} from "./WorkspaceRow";
import { OrchestratorRow } from "./OrchestratorRow";
import type { Point } from "../../../model/geometry";
import { RowContext, type RowContextValue, useSelectRow } from "./rowContext";
import { isClosing } from "../../../model/close";
import { treeItemUnder } from "./treeItem";

export interface SidebarProps {
  readonly snapshot: AppSnapshotWire;
  /**
   * Whether the page may run a command, asked before a menu offers it: the
   * phone's runs its own few (`model/phoneCommands.ts`). Absent: every one.
   */
  readonly mayRun?: MayRun;
}

function rowSelection(
  context: ContextWire,
  workspace: WorkspaceWire,
  keyed: boolean,
): RowSelection {
  const selected =
    context.kind === "workspace" && context.workspaceId === workspace.id;
  const selectedAgentId =
    context.kind === "agent" &&
    workspace.agents.some((agent) => agent.id === context.agentId)
      ? context.agentId
      : undefined;
  return {
    selected,
    selectedAgentId,
    keyed: keyed && (selected || selectedAgentId !== undefined),
  };
}

function SidebarResizeHandle({
  width,
  onPreview,
  onCommit,
}: {
  readonly width: number;
  /** Null: it gave the drag up. */
  readonly onPreview: (width: number | null) => void;
  readonly onCommit: (width: number) => void;
}) {
  return (
    <Divider
      className="sidebar-resize-handle"
      axis="row"
      take={() => {
        let next = width;
        return {
          to: (delta) => {
            next = clampSidebarWidth(width + delta);
            onPreview(next);
          },
          end: (kept) => {
            if (kept) onCommit(next);
            else onPreview(null);
          },
        };
      }}
      aria-label="サイドバーのサイズを変更"
      aria-valuemin={SIDEBAR_MIN_WIDTH}
      aria-valuemax={SIDEBAR_MAX_WIDTH}
      aria-valuenow={width}
      onStep={(by) => {
        onCommit(clampSidebarWidth(width + by));
      }}
      onKeyDown={(event) => {
        if (!isAlone(event)) return;
        if (event.key === "Home") {
          event.preventDefault();
          onCommit(SIDEBAR_MIN_WIDTH);
        } else if (event.key === "End") {
          event.preventDefault();
          onCommit(SIDEBAR_MAX_WIDTH);
        }
      }}
    />
  );
}

function sidebarRowKey(row: HTMLElement): string | undefined {
  return (
    row.querySelector<HTMLElement>(TREE_ITEM)?.dataset["treeItemId"] ??
    undefined
  );
}

export function Sidebar({ snapshot: published, mayRun }: SidebarProps) {
  // So a memoised row whose Workspace did not change is not drawn again.
  const snapshot = useSharedStructure(published);
  const context = useContextOf(snapshot);
  // The keys are in the Sidebar: its selection is the current one.
  const [keyed, setKeyed] = useState(false);
  const dispatchIntent = useSidebarDispatch();
  const sidebar = useSidebar();
  const keys = useKeysHere();
  const {
    dispatch,
    agentProfiles,
    usageLimits,
    closeWorkspace,
    openLink,
    openCliInTerminal,
    attachContainer,
    reportFailure,
  } = sidebar;
  const repositoryStatus = useSharedStructure(sidebar.repositoryStatus);
  const repositories = useMemo(
    () =>
      new Map(
        repositoryStatus.workspaces.map((entry) => [entry.workspaceId, entry]),
      ),
    [repositoryStatus],
  );
  const {
    scratch,
    orchestrator,
    rows: workspaces,
  } = useMemo(() => sidebarWorkspaces(snapshot), [snapshot]);
  const board = sidebar.board ?? EMPTY_BOARD;
  const selectRow = useSelectRow();
  const items = useMemo(
    () => orchestratorItems(snapshot, board),
    [snapshot, board],
  );
  const liveArrangement = useMemo(() => arrangementOf(items), [items]);
  // Before the board's first reading every lane is a guess: it is drawn as soon
  // as it comes, without a wait or a glide.
  const boardRead = board.revision > 0;
  const settled = useSettledArrangement(liveArrangement, boardRead);
  const groups = useMemo(() => {
    const drawnItems = items.flatMap((item) => {
      const lane = settled.drawn.get(item.key);
      return lane === undefined ? [] : [{ ...item, lane }];
    });
    return groupByLane(drawnItems, (item) => item.lane);
  }, [items, settled.drawn]);
  const groupShape = groups
    .map(
      (group) =>
        `${group.lane.id}:${group.items.map((item) => item.key).join(",")}`,
    )
    .join("|");
  const digits = useChordKeys()?.digits;
  // Only one that was closing: a snapshot replaced whole (a reload, a restore)
  // plays no dozen exits.
  const rows = useLingering(workspaces, (one) => one.id, isClosing);
  // `select_entry_1` is the first workspace below Scratch, as main counts them:
  // a row that is leaving is not counted.
  const liveDigits = useMemo(
    () =>
      new Map(
        workspaces
          .slice(0, 9)
          .map((workspace, index) => [workspace.id, index + 1] as const),
      ),
    [workspaces],
  );
  const workspaceTreeRef = useRef<HTMLUListElement>(null);
  const walk = useTreeWalk(workspaceTreeRef, context, snapshot, groupShape);
  const { focusSelected } = walk;
  /** A request to main, not a `blur()` here (`ipc/window.ts` says why). */
  const leaveSidebar = useCallback(() => {
    void shellBridge().focusSurface();
  }, []);

  // Main has put the keyboard in this column; which row it lands on is known
  // only here.
  useEffect(() => shellBridge().onFocusSidebar(focusSelected), [focusSelected]);

  // As the pointer has it while its edge is dragged; else main's.
  const draggedWidth = useModel(
    ["preview"],
    ({ preview }) => preview.sidebarWidth,
  );
  const renderedWidth = draggedWidth ?? snapshot.sidebar.width;
  const collapsed = snapshot.sidebar.collapsed;
  const { orchestratorAgentId, orchestratorWorkspaceId, scratchWorkspaceId } =
    snapshot;

  const copyRowLink = useCallback(
    (link: string, markdown: boolean) => {
      void shellBridge().copyDevhubLink(link, markdown).catch(reportFailure);
    },
    [reportFailure],
  );

  const openAgentMenu = useCallback(
    (agent: AgentWire, at: Point) => {
      openRowMenu(
        agentMenuItems(
          agent,
          dispatchIntent,
          (each) => {
            void shellBridge().openModal({
              kind: "agent-rename",
              agentId: each.id,
            });
          },
          (each) => {
            openCliInTerminal(each.id);
          },
          copyRowLink,
          snapshot.orchestratorAgentId,
          mayRun?.("group_agent") === false
            ? undefined
            : groupAgentItem(agent.id, reportFailure),
        ),
        at,
      );
    },
    [
      openCliInTerminal,
      copyRowLink,
      dispatchIntent,
      snapshot.orchestratorAgentId,
      mayRun,
      reportFailure,
    ],
  );
  const openWorkspaceMenu = useCallback(
    (
      workspace: WorkspaceWire,
      at: Point,
      menu: { readonly deletesWorktree: boolean },
    ) => {
      openRowMenu(
        workspaceMenuItems(workspace, {
          close: (row) => {
            closeWorkspace(row.id);
          },
          dispatch: dispatchIntent,
          copyLink: copyRowLink,
          attachContainer: (row) => {
            attachContainer(row.id);
          },
          ...(mayRun?.("show_group") === false
            ? {}
            : {
                openGroup: (row: WorkspaceWire) => {
                  // The command acts on the Workspace in view. One that could
                  // not be shown is said by `dispatch`.
                  void dispatch(
                    goTo({ kind: "workspace", workspaceId: row.id }),
                  ).then((outcome) => {
                    if (outcome !== undefined) runCommandLine("show_group");
                  });
                },
              }),
          ...menu,
          places: { scratchWorkspaceId, orchestratorWorkspaceId },
        }),
        at,
      );
    },
    [
      attachContainer,
      closeWorkspace,
      copyRowLink,
      dispatch,
      dispatchIntent,
      mayRun,
      orchestratorWorkspaceId,
      scratchWorkspaceId,
    ],
  );

  const previewResize = useCallback((width: number | null) => {
    previewLayout({ sidebarWidth: width });
  }, []);
  const resize = useCallback(
    (width: number) => {
      previewResize(width);
      previewUntil("sidebarWidth", dispatch({ kind: "resize_sidebar", width }));
    },
    [dispatch, previewResize],
  );

  /** One for the whole tree: only one row can be in the air. */
  const reorder = useReorder(snapshot);

  /**
   * The model's `collapsed` does not move for the floating Sidebar: while it
   * floats, or lands, the pane is drawn as the docked column.
   */
  const paneRef = useRef<HTMLElement>(null);
  const overlay = useSidebarOverlay(collapsed, paneRef, reorder.active);

  const drawnCollapsed = collapsed && overlay.phase === "closed";
  const scrollRegionRef = useRef<HTMLDivElement>(null);
  useKeptScroll(scrollRegionRef, drawnCollapsed ? "rail" : "column");
  const rowContext = useMemo<RowContextValue>(
    () => ({
      selectRow,
      dispatch: dispatchIntent,
      openLink,
      closeWorkspace,
      openAgentMenu,
      openWorkspaceMenu,
      reportFailure,
      board,
      collapsed: drawnCollapsed,
      orchestratorAgentId,
      agentProfiles,
      reorder,
    }),
    [
      selectRow,
      dispatchIntent,
      openLink,
      closeWorkspace,
      openAgentMenu,
      openWorkspaceMenu,
      reportFailure,
      board,
      drawnCollapsed,
      orchestratorAgentId,
      agentProfiles,
      reorder,
    ],
  );

  const workspaceRow = (
    workspace: WorkspaceWire,
    key: string,
    place: RowPlace,
  ) => (
    <WorkspaceRow
      key={key}
      workspace={workspace}
      identity={rowIdentity(workspace, scratchWorkspaceId)}
      repository={repositories.get(workspace.id)}
      {...rowSelection(context, workspace, keyed)}
      {...place}
    />
  );

  // Only a change of which rows there are, or their order, is measured: a
  // snapshot forces no layout.
  const rowOrder = workspaces
    .map(
      (workspace) =>
        `${workspace.id}:${workspace.agents.map((agent) => agent.id).join(",")}`,
    )
    .join("|");
  useGlide(
    workspaceTreeRef,
    ".sidebar-row",
    sidebarRowKey,
    boardRead ? `${groupShape}\n${rowOrder}` : undefined,
    // A row that changes lane passes over the rows between; its neighbours move
    // a row or two.
    { dimBeyond: 64 },
  );

  return (
    <RowContext.Provider value={rowContext}>
      <aside
        ref={paneRef}
        className="sidebar"
        aria-label="ワークスペースのナビゲーション"
        // A press gives the row the focus only until the pane it shows takes
        // the keys: the row is lit when the keys come by the keyboard.
        onFocus={(event) => {
          setKeyed(event.target.matches(":focus-visible"));
        }}
        onBlur={(event) => {
          if (!staysIn(event.currentTarget, event)) setKeyed(false);
        }}
        // Collapsed is the same rows in the same order, with the words taken
        // off by the style: the tree the arrows walk and the labels a screen
        // reader reads are one set of markup.
        data-collapsed={drawnCollapsed ? "true" : undefined}
        data-overlay={overlay.phase === "closed" ? undefined : overlay.phase}
        data-tree={overlay.tree}
        {...overlay.paneHandlers}
        onClickCapture={(event) => {
          if (treeItemUnder(event.target) !== null) overlay.dismiss();
        }}
        // The rows it may not land among are dimmed (`styles/reorder.css`).
        data-reordering={reorder.active ? "true" : undefined}
        style={{ "--sidebar-width": `${renderedWidth}px` } as CSSProperties}
        // On the pane rather than per control: a row, the tree and the resize
        // handle are all left by it. The row menu is a native menu
        // (`rowMenu.ts`) and answers its own Escape before this page sees the
        // key.
        onKeyDown={(event) => {
          if (!leavesBy(event)) return;
          overlay.dismiss();
          leaveSidebar();
        }}
      >
        <div
          ref={scrollRegionRef}
          className="sidebar-scroll-region"
          {...reorder.regionProps}
        >
          <ul
            ref={workspaceTreeRef}
            className="workspace-tree"
            role="tree"
            // Every branch is open and stays so: → and ← walk it.
            data-always-open=""
            aria-label="開いているワークスペース"
            {...walk.treeProps}
          >
            <OrchestratorRow
              snapshot={snapshot}
              keyed={keyed}
              workspace={orchestrator}
              pointerHandlers={settled.pointerHandlers}
              items={groups
                .flatMap((group) => group.items)
                .map((item) => {
                  if (item.kind !== "helper")
                    return workspaceRow(item.workspace, item.key, {
                      side: "orchestrator",
                    });
                  const selection = rowSelection(
                    context,
                    item.workspace,
                    keyed,
                  );
                  const selected = selection.selectedAgentId === item.agent.id;
                  return (
                    <AgentRowItem
                      key={item.key}
                      agent={item.agent}
                      workspace={item.workspace}
                      identity={ORCHESTRATOR_IDENTITY}
                      selected={selected}
                      keyed={selection.keyed && selected}
                      closing={isClosing(item.workspace)}
                      level={2}
                      underOrchestrator
                      draggable={false}
                    />
                  );
                })}
            />
            {workspaceRow(scratch, scratch.id, {
              chordDigit: digits?.includes(0) === true ? 0 : undefined,
              // An agent of the orchestrator's in Scratch is drawn under the
              // Orchestrator row (`orchestratorItems`).
              side: scratch.agents.some(orchestratorsAgent) ? "own" : undefined,
            })}
            {/* Not a row: `role="none"` takes it out of the tree the arrows walk. */}
            <li role="none">
              <div className="sidebar-section-heading">
                <h2>ワークスペース</h2>
                <span className="sidebar-section-actions">
                  <IconButton
                    label={ASSIGN_AN_ISSUE}
                    tip={nameWithKeys(
                      ASSIGN_AN_ISSUE,
                      ["open_issue_picker"],
                      keys,
                    )}
                    onPress={() => {
                      runCommandLine("open_issue_picker");
                    }}
                  >
                    {/* An act, not a state: the Octicon a Workspace row shows is GitHub reporting on an Issue that exists. */}
                    <Glyph name="openIssue" />
                  </IconButton>
                  <IconButton
                    label="ワークスペースピッカーを開く"
                    tip={nameWithKeys(
                      "ワークスペースピッカーを開く",
                      ["add_workspace"],
                      keys,
                    )}
                    onPress={() => {
                      runCommandLine("add_workspace");
                    }}
                  >
                    <Glyph name="plus" />
                  </IconButton>
                </span>
              </div>
            </li>
            {/* `rows` and not the snapshot: "No workspaces open" under the last row's ghost would be the jump the ghost is there to prevent. */}
            {rows.length > 0 ? (
              rows.map(({ item: workspace, leaving }) =>
                leaving ? (
                  <ClosingGhostRow key={workspace.id} label={workspace.label} />
                ) : (
                  workspaceRow(workspace, workspace.id, {
                    chordDigit: digits?.find(
                      (digit) => digit === liveDigits.get(workspace.id),
                    ),
                    // One managed by the orchestrator is here for the person's
                    // agents in it (`holdsOwnAgents`).
                    side: workspace.managed === true ? "own" : undefined,
                  })
                ),
              )
            ) : (
              <li role="none">
                <p className="sidebar-empty">
                  開いているワークスペースはありません
                </p>
              </li>
            )}
          </ul>
        </div>
        <UsageLimits limits={usageLimits} />
        {/* Absent rather than disabled: a disabled separator is a keyboard stop that answers nothing. */}
        {collapsed || overlay.phase !== "closed" ? null : (
          <SidebarResizeHandle
            width={renderedWidth}
            onPreview={previewResize}
            onCommit={resize}
          />
        )}
        <RowTooltip
          generation={overlay.generation}
          onLook={(workspaceId) => {
            void shellBridge()
              .lookedAtWorkspace(workspaceId)
              .catch(reportFailure);
          }}
        />
      </aside>
    </RowContext.Provider>
  );
}
