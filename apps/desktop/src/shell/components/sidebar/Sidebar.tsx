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
import type { CommandId } from "../../../model/commands";
import { useSidebar, useSidebarDispatch } from "../../sidebar/SidebarContext";
import { UsageLimits } from "./UsageLimits";
import { shellBridge } from "../../window/bridge";
import { runCommandLine } from "../../window/runCommandLine";
import { useContextOf, useModel } from "../../model/documentModel";
import { Divider } from "../Divider";
import { isImeComposing } from "../../../model/ime";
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
import { useChordKeys } from "../../ChordKeys";
import { useSharedStructure } from "../../model/sharedStructure";
import { useKeptScroll } from "./useKeptScroll";
import { mergeExitingRows, useClosingExit } from "./closingExit";
import { useReorder } from "./useReorder";
import { useTreeWalk } from "./useTreeWalk";
import { useSidebarOverlay } from "./useSidebarOverlay";
import { ORCHESTRATOR_IDENTITY, rowIdentity } from "./rowDescription";
import { AgentRowItem } from "./AgentRow";
import { ClosingGhostRow, WorkspaceRow } from "./WorkspaceRow";
import { OrchestratorRow } from "./OrchestratorRow";
import type { Point } from "../../../model/geometry";
import { RowContext, type RowContextValue, useSelectRow } from "./rowContext";
import { isClosing } from "../../../model/close";

export interface SidebarProps {
  readonly snapshot: AppSnapshotWire;
  /**
   * Whether the page may run a command, asked before a menu offers it: the
   * phone's runs its own few (`model/phoneCommands.ts`). Absent: every one,
   * as the window does.
   */
  readonly mayRun?: (command: CommandId) => boolean;
}

/**
 * What a row reads of the projection beyond its own Workspace, as scalars:
 * the rows are memoised (`memo`), and a scalar that did not move is what
 * lets a row that did not change skip a snapshot (`sharedStructure.ts`).
 */
interface RowSelection {
  /** This Workspace's row is the selection. */
  readonly selected: boolean;
  /** The selected Agent, when it is one of this Workspace's. */
  readonly selectedAgentId: string | undefined;
  /**
   * The keys are in the Sidebar and the selection is in this row: its
   * selected row is then the current one (`data-current` on the row's tree
   * item; the row primitive draws it). False for every other row, so the
   * keys coming and going redraw the one row that shows it.
   */
  readonly keyed: boolean;
}

/** `workspace`'s part of the selection, `context`; `keyed`, the column's. */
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
  /** The width the pointer asks for; null once it gave the drag up. */
  readonly onPreview: (width: number | null) => void;
  readonly onCommit: (width: number) => void;
}) {
  const moveByKeyboard = (delta: number) =>
    onCommit(clampSidebarWidth(width + delta));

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
      role="separator"
      aria-label="サイドバーのサイズを変更"
      aria-orientation="vertical"
      aria-valuemin={SIDEBAR_MIN_WIDTH}
      aria-valuemax={SIDEBAR_MAX_WIDTH}
      aria-valuenow={width}
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft") {
          event.preventDefault();
          moveByKeyboard(-4);
        } else if (event.key === "ArrowRight") {
          event.preventDefault();
          moveByKeyboard(4);
        } else if (event.key === "Home") {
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

/** A row's identity for the glide: the id its button walks the tree by. */
function sidebarRowKey(row: HTMLElement): string | undefined {
  return (
    row.querySelector<HTMLElement>("[data-tree-item-id]")?.dataset[
      "treeItemId"
    ] ?? undefined
  );
}

export function Sidebar({ snapshot: published, mayRun }: SidebarProps) {
  // Each snapshot and status arrives as a new tree: what did not move is
  // given back as the object the rows were last drawn with, so a memoised
  // row whose Workspace did not change is not drawn again.
  const snapshot = useSharedStructure(published);
  const context = useContextOf(snapshot);
  // The keys are in the Sidebar: its selection is the current one.
  const [keyed, setKeyed] = useState(false);
  const dispatchIntent = useSidebarDispatch();
  const sidebar = useSidebar();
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
  // Drawn in the order they arrive in. Worktrees sit under the repository
  // they came from and everything else is by name, but that is decided once,
  // in the projection (`model/workspaceOrder.ts`), so the rows on screen and
  // the rows `Cmd+Q Cmd+N` steps through are the same rows in the same order.
  //
  // Scratch is one of them, drawn first, in the order main counts entries in
  // (`sidebarWorkspaces`), so `Cmd+Q 0` and the row on top are the same row.
  const {
    scratch,
    orchestrator,
    rows: workspaces,
  } = useMemo(() => sidebarWorkspaces(snapshot), [snapshot]);
  // What is under the Orchestrator row, and in which lane
  // (`orchestratorLanes.ts`). A change of lane, or a new item, is drawn when
  // the pointer is not in the middle of using the group
  // (`useSettledArrangement`); every row's own content is live.
  const board = sidebar.board ?? EMPTY_BOARD;
  const selectRow = useSelectRow();
  const items = useMemo(
    () => orchestratorItems(snapshot, board),
    [snapshot, board],
  );
  const liveArrangement = useMemo(() => arrangementOf(items), [items]);
  // Before the board's first reading every lane is a guess: it is drawn as
  // soon as it comes, without a wait or a glide.
  const boardRead = board.revision > 0;
  const settled = useSettledArrangement(liveArrangement, boardRead);
  const groups = useMemo(() => {
    const drawnItems = items.flatMap((item) => {
      const lane = settled.drawn.get(item.key);
      return lane === undefined ? [] : [{ ...item, lane }];
    });
    return groupByLane(drawnItems, (item) => item.lane);
  }, [items, settled.drawn]);
  // What the group looks like, as one string: a change of it is the one
  // cause the tree's rows glide for (`useGlide`'s `cause`).
  const groupShape = groups
    .map(
      (group) =>
        `${group.lane.id}:${group.items.map((item) => item.key).join(",")}`,
    )
    .join("|");
  // Rows that have finished closing, still on screen for as long as it takes
  // them to leave. See `closingExit.ts`.
  const digits = useChordKeys()?.digits;
  const exiting = useClosingExit(workspaces);
  const rows = useMemo(
    () => mergeExitingRows(workspaces, exiting),
    [workspaces, exiting],
  );
  // The digit each live row answers to: `Cmd+Q 1` is the first workspace
  // below Scratch, as main counts them. A row that is leaving is not counted,
  // and rows past the ninth keep their folder. A row wears its digit only
  // while the next key can be it (`ChordKeysWire.digits`).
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
  /**
   * Escape: give the keyboard back.
   *
   * The way out of the chrome, and the counterpart of `focus_sidebar`. It is a
   * request to main and not a `blur()` here, because the thing that should get
   * the keyboard is usually a native workbench view this document cannot
   * focus — `ShellWindow.focusSurface` is the one answer to where it goes, and
   * writing a second one here is how the two would come to disagree.
   */
  const leaveSidebar = useCallback(() => {
    void shellBridge().focusSurface();
  }, []);

  // Main's half of `focus_sidebar` has put the keyboard in this column; which
  // row it lands on is known only here.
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

  /**
   * The row's context menu: a native menu over the window (`rowMenu.ts`), so
   * nothing about it is state here — macOS keeps exactly one up.
   */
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
                  // The command acts on the Workspace in view: the row's, once
                  // it is. One that could not be shown is said by `dispatch`.
                  void dispatch({
                    type: "select_context",
                    context: { kind: "workspace", workspaceId: row.id },
                    reason: "explicit",
                  }).then((outcome) => {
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

  // The width is the window layout's while it is dragged, so the Sidebar and
  // every region beside it move in the same frame (`window/arrangement.tsx`).
  const previewResize = useCallback((width: number | null) => {
    previewLayout({ sidebarWidth: width });
  }, []);
  const resize = useCallback(
    (width: number) => {
      previewResize(width);
      previewUntil("sidebarWidth", dispatch({ type: "resize_sidebar", width }));
    },
    [dispatch, previewResize],
  );

  /**
   * Rearranging the list by hand.
   *
   * One piece of state for the whole tree: only one row can be in the air.
   * Where it may land is `model/workspaceOrder.ts`'s answer and not this
   * component's — the same answer `Alt+↑` gets.
   */
  const reorder = useReorder(snapshot);

  /**
   * Compact mode's floating Sidebar (`useSidebarOverlay.ts`): the rail grown
   * to the full width over the content. While it floats — or lands as compact
   * mode goes off — the pane is drawn as the docked column, and the docked
   * column is the rail's arrangement with more of it shown (`tokens.css`): the
   * same rows at the same heights, every mark at the rail's x. So nothing in
   * it moves as it grows but its trailing edge, and it lands as exactly what
   * it already is. The model's `collapsed` does not move for it.
   */
  const paneRef = useRef<HTMLElement>(null);
  const overlay = useSidebarOverlay(collapsed, paneRef, reorder.active);

  const drawnCollapsed = collapsed && overlay.phase === "closed";
  // One list, scrolled once: where the person left it is kept as the rail
  // grows into the card and back (`useKeptScroll.ts`).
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

  /** A Workspace's row: Scratch's, the person's, and one in a lane. */
  const workspaceRow = (
    workspace: WorkspaceWire,
    key: string,
    place: {
      readonly side?: "orchestrator" | "own" | undefined;
      readonly chordDigit?: number | undefined;
    },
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

  // Rows that change place because the rows did — a lane change, a row
  // dropped elsewhere, a Workspace or an Agent arriving above — glide there
  // (240 ms, the standard curve), and what arrives rises in (`glide.ts`,
  // docs/motion.md). Only a change of which rows there are, or their order,
  // moves anything, and only such a commit is measured: the rail folding or
  // a row renamed are drawn where they land, and a snapshot forces no
  // layout.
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
    // A row that changes lane passes over the rows between: it dips while
    // it does. Its neighbours, moved a row or two, only glide.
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
          if (!event.currentTarget.contains(event.relatedTarget))
            setKeyed(false);
        }}
        // Collapsed is drawn and never rendered differently: the same rows in the
        // same order, with the words taken off. So the tree the arrows walk, the
        // labels a screen reader reads and the roving tab stop are one set of
        // markup in both states, and there is no second render path to keep in
        // step with the first.
        data-collapsed={drawnCollapsed ? "true" : undefined}
        // The rail grown over the content, retracting, or landing as compact
        // mode goes off. See `sidebarPage.css` — the same pane, raised.
        data-overlay={overlay.phase === "closed" ? undefined : overlay.phase}
        // The Agents' tree growing in out of the rail, or folding back into it.
        // See `sidebarRail.css`, "The tree growing in".
        data-tree={overlay.tree}
        {...overlay.paneHandlers}
        // A row chosen in the floating Sidebar does what a row does, and the
        // card goes, the way a browser's tab bar folds away after a tab is
        // picked.
        onClickCapture={(event) => {
          const item = (event.target as Element).closest<HTMLElement>(
            "[data-tree-item-id]",
          );
          if (item !== null) overlay.dismiss();
        }}
        // A row is in the air, so the rows it may not land among are dimmed:
        // the lit part of the list is the range. See `styles/reorder.css`.
        data-reordering={reorder.active ? "true" : undefined}
        style={{ "--sidebar-width": `${renderedWidth}px` } as CSSProperties}
        // Escape leaves the Sidebar, from anywhere in it: a row, the tree, the
        // resize handle. One handler on the pane rather than one per control,
        // because "the way out" is a fact about the pane. The row menu is a
        // native menu (`rowMenu.ts`) and answers its own Escape before this
        // page ever sees the key, so the key means one thing at a time.
        onKeyDown={(event) => {
          if (isImeComposing(event.nativeEvent)) return;
          if (event.key !== "Escape") return;
          event.preventDefault();
          // The floating Sidebar goes first; the keyboard goes back with it.
          overlay.dismiss();
          leaveSidebar();
        }}
      >
        {/* The Sidebar runs the full height of the window, so its own top strip
          is where the window buttons live and where the window is dragged. */}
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
            {/* The Orchestrator first, above Scratch: the board and the agent
                that coordinates the others. Walked like any row. */}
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
            {/* Scratch first, as the tree's first row: it is a Workspace, so it
                is walked, selected and focused the way every Workspace is. */}
            {workspaceRow(scratch, scratch.id, {
              chordDigit: digits?.includes(0) === true ? 0 : undefined,
              // An agent of the orchestrator's in Scratch is drawn under the
              // Orchestrator row (`orchestratorItems`): this row lists the
              // person's.
              side: scratch.agents.some(orchestratorsAgent) ? "own" : undefined,
            })}
            {/* Between Scratch and the rest, as a row of the tree that is not
                one: `role="none"` takes it out of the tree the arrows walk
                (`treeContextButtons` only finds the rows' own buttons) and
                leaves the heading and its buttons where they always were. */}
            <li role="none">
              <div className="sidebar-section-heading">
                <h2>ワークスペース</h2>
                {/* The two ways to start work, kept together at the trailing edge:
                  open a workspace you have, or take an Issue and let DevHub make
                  one. */}
                <span className="sidebar-section-actions">
                  <button
                    className="mac-icon-button"
                    type="button"
                    aria-label="Issue をアサイン"
                    onClick={() => {
                      runCommandLine("open_issue_picker");
                    }}
                  >
                    {/* An act, not a state: DevHub's own mark, the same one the
                    Agent shortcut for opening an Issue wears. The Octicon a
                    Workspace row shows is GitHub reporting on an Issue that
                    exists, which this button's is not. */}
                    <Glyph name="openIssue" />
                  </button>
                  <button
                    className="mac-icon-button"
                    type="button"
                    aria-label="ワークスペースピッカーを開く"
                    onClick={() => {
                      runCommandLine("add_workspace");
                    }}
                  >
                    <Glyph name="plus" />
                  </button>
                </span>
              </div>
            </li>
            {/* `rows` and not the snapshot: the last Workspace to close still
                has a ghost fading in its place, and swapping the whole list for
                "No workspaces open" underneath it is exactly the jump the ghost
                is there to prevent. */}
            {rows.length > 0 ? (
              rows.map((entry) =>
                entry.kind === "exiting" ? (
                  <ClosingGhostRow key={entry.row.id} label={entry.row.label} />
                ) : (
                  workspaceRow(entry.workspace, entry.workspace.id, {
                    chordDigit: digits?.find(
                      (digit) => digit === liveDigits.get(entry.workspace.id),
                    ),
                    // A managed Workspace here holds an agent of the person's
                    // (`holdsOwnAgents`): this row lists those, the
                    // Orchestrator row's the managed ones.
                    side: entry.workspace.managed === true ? "own" : undefined,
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
        {/* A rail has no width to set: it is exactly its glyph column, or — on a
          window with no title bar — exactly what the traffic lights need. The
          handle is absent rather than disabled, because a
          disabled separator is a keyboard stop that answers nothing — and the
          width it would set is still there, waiting, for when the Sidebar
          comes back. */}
        {collapsed || overlay.phase !== "closed" ? null : (
          <SidebarResizeHandle
            width={renderedWidth}
            onPreview={previewResize}
            onCommit={resize}
          />
        )}
        {/* One tooltip for the whole tree, decided here and drawn on a child of
          the window. See `RowTooltip.tsx` — this view is 44px wide on a
          collapsed rail, so a tooltip drawn in it is clipped by it, which is
          the exact failure `title` was replaced to avoid. Where it goes is the
          owner's and takes no argument from here: beside the row, always. */}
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
