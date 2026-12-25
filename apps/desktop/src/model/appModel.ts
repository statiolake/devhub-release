/**
 * The revision-numbered application model and its immutable projection.
 *
 * `AppModel` owns the Workspaces, their Agents, the selection and the sidebar;
 * `snapshot()` is the only way anything else reads them. Every mutation that
 * changes anything bumps the revision, which is what lets the App Shell drop a
 * projection it has already seen.
 */

import type { SessionId, AgentId, WorkspaceId } from "./ids.js";
import {
  Agent,
  type AgentReconciliation,
  type AgentRestoreRecord,
  type AgentSpot,
} from "./agent.js";
import { AgentProfile } from "./agentProfile.js";
import { DomainError, DomainErrorCode } from "./domainError.js";
import {
  isWorkspaceAvailable,
  Workspace,
  type WorktreeStep,
} from "./workspace.js";
import {
  locationKey,
  locationLabel,
  rootParentComponents,
  type WorkspaceLocation,
  workspaceAt,
} from "./location.js";
import { sameContext, type NavigationContext } from "./navigationContext.js";
import {
  type AgentAsk,
  type AgentLaunchStep,
  PLAIN_ASK,
} from "./agentLaunch.js";
import type { AgentFailure } from "./agentFailure.js";
import {
  type AgentStatus,
  agentAtWork,
  agentAwaitsPerson,
  agentTurnEnded,
} from "./agentStatus.js";
import type { ContainerAttachment } from "./container.js";
import { type CloseFailure, type DiagnosticCode, isClosing } from "./close.js";
import type { AgentRoundReading } from "./agentReading.js";
import type { PageId } from "./pageId.js";
import {
  focus as focusPane,
  laidAt,
  lockedAt,
  type PanePlace,
} from "./layoutTree.js";
import {
  agentPaneId,
  type AgentSeat,
  type LockedTab,
  seated,
} from "./agentSeats.js";
import {
  paneHolding,
  allPanes,
  paneIdsOf,
  tabIndexOf as indexOfTab,
  type WorkspaceLayout,
} from "./layoutShape.js";
import {
  pageHeld,
  pagesTouched,
  pageOfKind,
  type PageKind,
  type PageLook,
  type PageRef,
} from "./pageKinds.js";
import { NO_META, type AgentMeta } from "./agentMeta.js";
import { turnReadable } from "./turns.js";
import { isChildAgent, isOwnSession, PARENT_KEY } from "./ownSessions.js";
import type { IntentFocus, NavigationReason, TogglePlace } from "./intents.js";
import {
  copySpot,
  isSmartButtonsSpot,
  sameSpot,
  type SmartButtonsPlacement,
  type SmartButtonsSpot,
} from "./smartButtons.js";
import {
  TERMINAL_ZOOM_NONE,
  isTerminalZoomPercent,
  nextTerminalZoomPercent,
  type TerminalZoomDirection,
} from "./terminalZoom.js";
import { ORCHESTRATOR_NAME, SCRATCH_NAME } from "./windowTitles.js";
import { isSidebarWidth, SIDEBAR_DEFAULT_WIDTH } from "./sidebarWidth.js";
import type {
  TerminalActivity,
  WorkspaceTerminalObservation,
} from "./terminalActivity.js";
import {
  landingTab,
  selectedWorkspace,
  tabOrder,
  type SidebarRow,
} from "./sidebarOrder.js";
import {
  type NavigationDirection,
  NavigationHistory,
} from "./navigationHistory.js";
import {
  GRAPH_VIEW,
  placeView,
  parentView,
  sameOrchestratorView,
  samePage,
  type OrchestratorView,
} from "./orchestratorView.js";
import type { TaskId } from "./orchestrationIds.js";
import { taskRef } from "./plan.js";
import { baseName } from "./pathNames.js";
import { THIS_MACHINE } from "./machineId.js";

function fail(code: DomainErrorCode): never {
  throw new DomainError(code);
}

/**
 * The selection: what is selected — a Workspace on screen and its focused
 * pane (an Agent, when that is what its pane holds), or the
 * Orchestrator's row.
 */
export interface NavigationSelection {
  readonly context: NavigationContext;
}

export function sameSelection(
  left: NavigationSelection,
  right: NavigationSelection,
): boolean {
  return sameContext(left.context, right.context);
}

export interface SidebarSnapshot {
  readonly width: number;
  /** Shown as its icon rail. The width is what it goes back to. */
  readonly collapsed: boolean;
}

/** What a snapshot takes of an Agent (`Agent`), and of the last round's reading of it. */
const SHOWN_OF_AGENT = [
  "id",
  "workspaceId",
  "profile",
  "presentation",
  "name",
  "named",
  "meta",
  "managed",
  "ordinal",
  "status",
  "close",
  "unread",
  "automaticActions",
  "failure",
  "launch",
  "ask",
  "draftEnds",
] as const satisfies readonly (keyof Agent)[];
const SHOWN_OF_READING = [
  "activity",
  "promptCache",
  "asleep",
  "lastTurn",
  "standing",
  "loop",
  "goal",
  "undelivered",
] as const satisfies readonly (keyof AgentRoundReading)[];

/**
 * An Agent as it was when the snapshot was taken: read to be drawn, sent or
 * saved, and never changed. What is decided about an Agent asks the `Agent`.
 */
export interface AgentSnapshot
  extends Readonly<Pick<Agent, (typeof SHOWN_OF_AGENT)[number]>>,
    Pick<AgentRoundReading, (typeof SHOWN_OF_READING)[number]> {
  /**
   * The Agent whose conversation this one is shown in (`AppModel.parentOf`):
   * absent, an Agent of its own.
   */
  readonly parent?: AgentId;
}

/** `keys` of `of`, those it has: what a reading leaves out stays left out. */
function said<T extends object, K extends keyof T>(
  of: T,
  keys: readonly K[],
): Pick<T, K> {
  const out: Partial<Pick<T, K>> = {};
  for (const key of keys) if (key in of) out[key] = of[key];
  return out as Pick<T, K>;
}

/** What a snapshot takes of a Workspace (`Workspace`). */
const SHOWN_OF_WORKSPACE = [
  "id",
  "location",
  "root",
  "key",
  "state",
  "ask",
  "close",
  "canCreateAgent",
  "managed",
  "pinned",
  "container",
] as const satisfies readonly (keyof Workspace)[];

/**
 * A Workspace as it was when the snapshot was taken: read to be drawn, sent
 * or saved, and never changed. What is decided about one asks the
 * `Workspace`.
 */
export interface WorkspaceSnapshot
  extends Readonly<Pick<Workspace, (typeof SHOWN_OF_WORKSPACE)[number]>> {
  /** What it is called beside the others (`AppModel.labels`). */
  readonly label: string;
  readonly agents: readonly AgentSnapshot[];
  /** The Agent last selected here, if it is still running. */
  readonly lastAgentId: AgentId | undefined;
  /** What its own terminals are doing. See `terminalActivity.ts`. */
  readonly terminals: TerminalActivity;
  /** Its terminal's layout (`layoutTree.ts`); absent while it has none. */
  readonly terminalLayout?: WorkspaceLayout;
  /**
   * Its terminal is gone without its programs being seen to end (their
   * tmux server died, or they were not there when DevHub started): why, in
   * a sentence. Present only while it has no layout; nothing is started in
   * its pane until the person starts a terminal.
   */
  readonly terminalEnded?: string;
  /**
   * What each of its terminal panes is called, by id (`pageLabel.ts`):
   * main's, from the PTY server, for every pane whether drawn or not.
   */
  readonly terminalLabels: Readonly<Record<string, string>>;
  /** Of its panes' pages, those drawn as other than their kind (the file tree), by id. */
  readonly pageLooks: Readonly<Record<string, PageLook>>;
  /** The pages its Agents are acting on in their turns. See `AppModel.touchPage`. */
  readonly touches: PageTouches;
}

/**
 * The pages an Agent is acting on, by `pageOfKind`: its id. An Agent
 * touches a page from its first act there in a turn until the turn ends,
 * or — a browser's tab — until the person has the browser
 * (`AppModel.touchPage`). The tab and every pane showing the page wear
 * that Agent's colour (`shell/pane/PaneApp.tsx`).
 *
 * A browser's tab touched is a page the Agent **operates**
 * (`docs/browser.md`, "Operated pages"): the one fact the browser reads
 * for everything an Agent at work there changes — the page held in front
 * (`main/browser/agentHold.ts`), the person's input kept from it, the
 * toolbar's 「が操作中」, the hidden page still drawn, and the notice of a
 * page operated off screen (`model/conditionNotices.ts`).
 */
export type PageTouches = Readonly<Record<string, AgentId>>;

export interface AppSnapshot {
  readonly revision: number;
  readonly selection: NavigationSelection;
  /**
   * The Workspace that is Scratch: today's daily folder.
   *
   * Always one of `workspaces`. It is an ordinary Workspace in every other
   * respect — this id is the whole of what makes the Sidebar draw it as
   * Scratch, and of what `Cmd+Q Shift+J` and entry 0 select.
   */
  readonly scratchWorkspaceId: WorkspaceId;
  /** The agent the Orchestrator row shows, while one is assigned. */
  readonly orchestratorAgentId: AgentId | undefined;
  /**
   * The Workspace that is the Orchestrator row's, as Scratch's is Scratch's:
   * the orchestrator agent's, else the open one at `[orchestrator] root`
   * (`AppModel.orchestratorWorkspaceId`). Never Scratch. Its row is the
   * Orchestrator row, and its other Agents are drawn under it.
   */
  readonly orchestratorWorkspaceId: WorkspaceId | undefined;
  /** The Workspace the content area holds for that selection. See `AppModel.showing`. */
  readonly showing: WorkspaceId | undefined;
  readonly workspaces: readonly WorkspaceSnapshot[];
  readonly sidebar: SidebarSnapshot;
  /**
   * The order the person put the top-level rows in, if they have.
   *
   * Workspace ids and nothing else, because it is a statement about where rows
   * go and not about what they are. It is carried on the snapshot rather than
   * applied here because applying it needs git's answer about which workspaces
   * are checkouts of one repository, which this model does not know and must
   * not learn — the projection has that answer already, and `orderWorkspaces`
   * is where the two meet.
   */
  readonly workspaceOrder: readonly WorkspaceId[];
  /**
   * Whether DevHub keeps the Mac from idle sleep — the title bar's Keep
   * awake switch (`main/shell/keepAwake.ts`).
   */
  readonly keepAwake: boolean;
  /**
   * How far the Agent panes are zoomed, in percent of the size the settings
   * name: one of `TERMINAL_ZOOM_STEPS`, `100` the setting itself. See
   * `model/terminalZoom.ts` for why it is a scale and not a size.
   */
  readonly terminalZoomPercent: number;
  /**
   * Where the GUI Agents' Smart Buttons were dragged to, if anywhere. See
   * `model/smartButtons.ts`.
   */
  readonly smartButtons: SmartButtonsPlacement;
  /**
   * Whether Back and Forward would go anywhere — what the title bar's arrows
   * are enabled by. See `model/navigationHistory.ts`.
   */
  readonly history: {
    readonly canGoBack: boolean;
    readonly canGoForward: boolean;
  };
  /**
   * The history entry on screen, when the place on screen is one: what the
   * pages file per-entry state under (`NavigationHistory.currentId`).
   */
  readonly historyEntry?: number;
  /**
   * Where the person was before the place on screen, each once, the latest
   * first (`NavigationHistory.latestFirst`): the order Go to lists it in. A
   * tab in which an Agent had the keyboard is that Agent, however the
   * Workspace was come to.
   */
  readonly visited: readonly NavigationContext[];
  /**
   * What the Orchestrator pane shows, and which way it came to it (Back,
   * Forward, or opened).
   */
  readonly orchestratorView: {
    readonly view: OrchestratorView;
    readonly arrived: NavigationDirection | "open";
  };
}

/**
 * One entry in Back and Forward: a place at the tab level. The selection,
 * and with it the tab of its Workspace's tree that was on screen (`tab`:
 * the panes it held, which is what names a tab; absent while the tree has
 * none); on the Orchestrator row, what its pane shows
 * (`model/orchestratorView.ts`). Back and Forward step through (Workspace,
 * tab), never between the panes of one tab.
 *
 * How the place was left is the entry's state, not its place
 * (`AppModel.samePlace`): the pane of the tab that had the keys (`pane`),
 * which has them again when the entry is come back to, and a node's
 * popover over the diagram.
 */
export interface NavigationPlace {
  readonly selection: NavigationSelection;
  readonly pane?: PageId;
  readonly tab?: readonly PageId[];
  readonly view?: OrchestratorView;
}

/** What a rolled-back close has to put back, exactly where it was. */
export interface WorkspaceCloseRollback {
  readonly workspace: Workspace;
  readonly index: number;
  readonly selectionBefore: NavigationSelection;
  readonly selectionAfter: NavigationSelection;
  /** What was held for it beside it (`besideWorkspaces`), in that order. */
  readonly beside: readonly unknown[];
}

/**
 * Whether a status change is one the person would want to be told about.
 *
 * **One predicate, and this is it.** `setAgentStatus` is its only caller, and
 * the only thing in DevHub that raises an unread mark on its own.
 *
 * Unread means *nothing will move here until you act*. So the rule is an
 * Agent that was moving on its own — `working`, or `background` with
 * something it started still at work — coming to a stop that is the person's
 * turn: `idle` (it finished), `waiting` (it asks a question or for a
 * permission) or `error` (it broke). What matters most is the finish, which
 * is the case somebody actually waits for, and it is the same finish whether
 * the turn ends it (`working` → `idle`) or the last background task does
 * (`background` → `idle`).
 *
 * What is deliberately *not* here:
 *
 * - `working` → `background`. The turn is over but things are still moving,
 *   and the Agent usually takes its turn again by itself when they end.
 * - `unknown`, either way. Into it is a screen that stopped being readable,
 *   which says nothing about whose turn it is; out of it is a first reading
 *   of a screen nobody had read, not a change.
 * - Anything that does not start from a moving status: `idle` → `idle` is
 *   nothing, and `idle` → `waiting` without a working spell in between is an
 *   Agent that never went away. Each would raise a mark for something that
 *   did not happen while you were gone.
 */
export function wantsAttention(
  previous: AgentStatus,
  next: AgentStatus,
): boolean {
  return agentAtWork(previous) && agentAwaitsPerson(next);
}

/** No terminal on screen (`AppModel.terminalsOnScreen`). */
const NO_LABELS: Readonly<Record<string, string>> = Object.freeze({});
const NO_LOOKS: Readonly<Record<string, PageLook>> = Object.freeze({});

/** Whether `before` holds what `now` does. */
function holds(
  before: Readonly<Record<string, string>>,
  now: ReadonlyMap<string, string>,
): boolean {
  const keys = Object.keys(before);
  return (
    keys.length === now.size && keys.every((id) => now.get(id) === before[id])
  );
}
const NO_TOUCHES: PageTouches = Object.freeze({});

const NOTHING_ON_SCREEN: ReadonlySet<string> = new Set();

export class AppModel {
  private readonly workspaceList: Workspace[] = [];
  /**
   * Which Workspace is Scratch. See `AppSnapshot.scratchWorkspaceId`.
   *
   * A model is made *with* its Scratch, so there is never a moment when
   * nothing is selectable and nothing is Scratch; `adoptScratchDay` is the
   * only thing that moves it afterwards.
   */
  private scratchId: WorkspaceId;
  private selectionValue: NavigationSelection;
  private sidebarWidthValue = SIDEBAR_DEFAULT_WIDTH;
  /**
   * Whether the Sidebar is shown as its icon rail.
   *
   * Kept beside the width and not instead of it: collapsing does not forget
   * how wide the Sidebar was, so coming back out of the rail comes back to the
   * width the person set rather than to the default. Two facts, because a
   * single "current width" would have to invent one of them on the way back.
   */
  private sidebarCollapsedValue = false;
  /**
   * The order the person put the top-level rows in.
   *
   * Empty until somebody arranges something, which is what "the automatic
   * order" is — see `model/workspaceOrder.ts`, where the two meet and where the
   * whole rule for reading this lives. It is kept as ids rather than as the
   * list's own order because the list's order is *not* what the sidebar draws:
   * the projection groups worktrees under their repositories, and a model that
   * tried to hold the drawn order would have to know about git to do it.
   *
   * Ids of workspaces that are no longer open stay. A folder closed and
   * reopened comes back where it was, and dropping the id the moment the row
   * left would make closing a workspace a way of forgetting where its
   * neighbours went.
   */
  private workspaceOrderValue: readonly WorkspaceId[] = [];
  /**
   * Whether the DevHub window has the person in front of it.
   *
   * Main owns this fact — a workbench view can hold the keyboard while the
   * window behind it is deactivated, so nothing inside the page can see it —
   * and it arrives through `setWindowFocused` like any other observation. It
   * starts `true` because the window is created and shown focused, and main
   * republishes it on the first blur; starting `false` would make everything
   * on screen at startup unread the moment it stopped working.
   */
  private windowFocusedValue = true;
  /**
   * The Agent the person was last in, in each workspace, by workspace id.
   *
   * What `toggle_workspace_agent` (`Cmd+Q Cmd+J`) comes back to. It is per
   * workspace because that is the question being asked — "the Agent I was in,
   * *here*" — and one global "last Agent" would send the chord to another
   * folder the first time you changed workspace.
   *
   * Recorded wherever an Agent gets the keys: arriving at it (`arriveAt`),
   * its pane given them (`followFocusedPlace`), a new one opened. An entry
   * whose Agent has gone is dropped when it
   * is read, not when it exits: the exit path has enough rules already, and a
   * stale id answers the only question anybody asks of it — "is it still
   * there?" — perfectly well.
   */
  private readonly lastAgentByWorkspace = new Map<WorkspaceId, AgentId>();
  /**
   * Where each toggle — `toggle_scratch` (`Cmd+Q Shift+J`) and
   * `toggle_orchestrator` (`Cmd+Q Shift+O`) — jumped out of, whole, by the
   * place it jumped to.
   *
   * Written by `togglePlace` and by nothing else. "Where you were" means
   * where you were *when you jumped* — a memory kept in step with every
   * selection change would come back to whatever was clicked on the way to
   * Scratch, which is not somewhere anybody left. One per place, so jumping
   * from Scratch to the Orchestrator and back again does not forget where the
   * jump to Scratch started.
   *
   * In memory only, and deliberately: it is one gesture's undo, not a fact
   * about the workspace, so after a restart there is nothing to come back to
   * and the chord is a no-op until the next jump out.
   */
  private readonly placeReturns = new Map<TogglePlace, NavigationSelection>();
  /**
   * The agent the Orchestrator row shows, when one is assigned. Main owns
   * the assignment (`main/orchestrator/`, kept in `escalations.json`) and
   * tells the model; an id whose agent has gone reads as none.
   */
  private orchestratorAgentValue: AgentId | undefined;
  /**
   * The orchestrator's folder as main resolved it (`[orchestrator] root`, or
   * the `--root` of an orchestrator being started), canonical, on this Mac:
   * the open Workspace there is the Orchestrator row's while no orchestrator
   * agent says otherwise. Main tells the model; it is never persisted.
   * Undefined: main has not said it yet, at a start.
   */
  private orchestratorRootValue: string | undefined;
  /**
   * The Keep awake switch. Not persisted: every launch starts with it off,
   * so a Mac never stays awake because of a switch flipped in an earlier
   * session and forgotten.
   */
  private keepAwakeValue = false;
  /**
   * Each Workspace's layout as it was last arranged (`layoutTree.ts`): its
   * tabs and the panes in them. Absent: nothing was laid out in it yet, or
   * its last pane closed. Written by `arrange` alone and read by
   * `terminalLayout`, which has every Agent where it is now.
   */
  private readonly arranged = new Map<WorkspaceId, WorkspaceLayout>();
  /** What `terminalLayout` last answered, and of what. */
  private readonly seatedLayouts = new WeakMap<
    Workspace,
    {
      readonly of: WorkspaceLayout | undefined;
      readonly seats: string;
      readonly layout: WorkspaceLayout | undefined;
    }
  >();
  /** Why a Workspace's terminal is gone, while it has none (`terminalEnded`). */
  private readonly terminalEndedValue = new Map<WorkspaceId, string>();
  /** The pages Agents act on in their turns (`touches`), not persisted. */
  private readonly touchesValue = new Map<WorkspaceId, PageTouches>();
  /** What each pane but an Agent's is called (`paneLabelsIn`), not persisted. */
  private readonly terminalLabelsValue = new Map<
    WorkspaceId,
    Readonly<Record<string, string>>
  >();
  /** What the pages drawn as other than their kind are drawn as, not persisted. */
  private readonly pageLooksValue = new Map<
    WorkspaceId,
    Readonly<Record<string, PageLook>>
  >();
  /**
   * What is held for a Workspace under its id and goes when it closes: its
   * terminals' layout and what is said of them. A close taken back brings
   * all of it back.
   */
  private readonly besideWorkspaces: readonly Map<WorkspaceId, unknown>[] = [
    this.arranged,
    this.terminalEndedValue,
    this.terminalLabelsValue,
    this.pageLooksValue,
    this.touchesValue,
  ];
  private terminalZoomPercentValue = TERMINAL_ZOOM_NONE;
  private smartButtonsValue: SmartButtonsPlacement = {};
  private revision = 0;
  /**
   * The places this window has shown *and the person did something in*, for
   * Back and Forward.
   *
   * Not every selection: a place enters it when the person interacts with it
   * while it is shown (`noteInteraction`, which main raises for a key, a
   * click or a scroll inside the page's views), or when they arrived on
   * purpose — a new Agent (`addAgent`), and a selection made with
   * `reason: "explicit"` (a click on a Sidebar row, `Cmd+Q F`, the command
   * line's `focus`; `NavigationReason`). Passing over a place with
   * `Cmd+Q N/P` or the Sidebar's keyboard records nothing. Going
   * Back moves the cursor before it selects. See `model/navigationHistory.ts`.
   */
  private readonly history: NavigationHistory<NavigationPlace>;
  /**
   * What the Orchestrator pane shows, as its page last said or as Back last
   * put it. Kept while the row is not selected: coming back to the row comes
   * back to it, as the pane's own memory does.
   */
  private orchestratorViewValue: OrchestratorView = GRAPH_VIEW;
  private orchestratorViewArrived: NavigationDirection | "open" = "open";
  /** Whether a view still names something (an escalation still on the board). */
  private orchestratorViewExists: (view: OrchestratorView) => boolean = () =>
    true;

  constructor(scratch: Workspace) {
    this.workspaceList.push(scratch);
    this.scratchId = scratch.id;
    this.managedWithItsAgents(scratch);
    this.selectionValue = {
      context: { kind: "workspace", workspaceId: scratch.id },
    };
    this.history = new NavigationHistory(this.place(), {
      same: this.samePlace,
    });
  }

  get scratchWorkspaceId(): WorkspaceId {
    return this.scratchId;
  }

  /** The orchestrator agent, while it is there. */
  get orchestratorAgentId(): AgentId | undefined {
    const id = this.orchestratorAgentValue;
    return id !== undefined && this.agent(id) !== undefined ? id : undefined;
  }

  /**
   * The Workspace that is the Orchestrator row's: the orchestrator agent's
   * while one is assigned, else the open local Workspace whose folder is the
   * orchestrator's root. Never Scratch.
   *
   * Read, not stored, so a Workspace persisted as an ordinary row by an
   * older DevHub — or opened at the root by hand — is the Orchestrator's as
   * soon as it is there, and the Workspace at a root the person moved away
   * from is an ordinary row again once its orchestrator has stopped.
   */
  get orchestratorWorkspaceId(): WorkspaceId | undefined {
    const agent = this.orchestratorAgentId;
    const own =
      agent === undefined ? undefined : this.agent(agent)?.workspaceId;
    const root = this.orchestratorRootValue;
    const id =
      own ??
      (root === undefined
        ? undefined
        : workspaceAt(this.workspaceList, THIS_MACHINE, root)?.id);
    return id === this.scratchId ? undefined : id;
  }

  /** The orchestrator's folder as main last said it (`setOrchestratorRoot`). */
  get orchestratorRoot(): string | undefined {
    return this.orchestratorRootValue;
  }

  /** Main's answer to where the orchestrator's folder is (undefined: none). */
  setOrchestratorRoot(root: string): void {
    if (root === this.orchestratorRootValue) return;
    this.orchestratorRootValue = root;
    this.bumpRevision();
  }

  /** Assign (or, with undefined, release) the Orchestrator row's agent. */
  setOrchestratorAgent(id: AgentId | undefined): void {
    if (id !== undefined && this.agent(id) === undefined)
      fail(DomainErrorCode.UnknownAgent);
    if (id === this.orchestratorAgentValue) return;
    this.orchestratorAgentValue = id;
    this.followShown();
    this.readVisibleAgent();
    this.bumpRevision();
  }

  /**
   * Today's daily folder becomes Scratch.
   *
   * `day` is a Workspace for the folder, with an id nobody has used. If a
   * Workspace for that folder is already open it is the one that becomes
   * Scratch and `day` is dropped; otherwise `day` is added. The Workspace
   * that was Scratch before stays exactly as it is — its Agents, its editor,
   * the selection if it is on it — and is from now on an ordinary row.
   *
   * Returns whether anything changed, so a launch reconcile on the same day
   * is a no-op.
   */
  adoptScratchDay(day: Workspace): boolean {
    const existing = this.workspaceList.find(
      (workspace) => workspace.key === day.key,
    );
    if (existing === undefined) {
      this.addWorkspace(day);
    }
    const id = existing?.id ?? day.id;
    if (id === this.scratchId) return false;
    const before = this.workspace(this.scratchId);
    this.scratchId = id;
    // Yesterday's Scratch stays in the Sidebar as an ordinary row.
    before?.setPinned(true);
    for (const one of [before, this.workspace(id)])
      if (one !== undefined) this.managedWithItsAgents(one);
    this.bumpRevision();
    return true;
  }

  snapshot(): AppSnapshot {
    return {
      revision: this.revision,
      selection: this.selectionValue,
      scratchWorkspaceId: this.scratchId,
      orchestratorAgentId: this.orchestratorAgentId,
      orchestratorWorkspaceId: this.orchestratorWorkspaceId,
      showing: this.showing,
      workspaces: this.workspaceSnapshots(),
      sidebar: {
        width: this.sidebarWidthValue,
        collapsed: this.sidebarCollapsedValue,
      },
      workspaceOrder: this.workspaceOrderValue,
      keepAwake: this.keepAwakeValue,
      terminalZoomPercent: this.terminalZoomPercentValue,
      smartButtons: this.smartButtonsValue,
      history: {
        canGoBack: this.canNavigate("back"),
        canGoForward: this.canNavigate("forward"),
      },
      ...(this.samePlace(this.history.current, this.place())
        ? { historyEntry: this.history.currentId }
        : {}),
      visited: this.visited(),
      orchestratorView: {
        view: this.orchestratorViewValue,
        arrived: this.orchestratorViewArrived,
      },
    };
  }

  private visited(): readonly NavigationContext[] {
    const now = this.atKeyboard(this.place());
    return this.history
      .latestFirst((place) => this.atKeyboard(place), sameContext)
      .filter((context) => !sameContext(context, now));
  }

  /** What had the keyboard in a place: the Agent whose pane it was, else the selection. */
  private atKeyboard(place: NavigationPlace): NavigationContext {
    const { context } = place.selection;
    const workspaceId = this.treeOf(context);
    const layout =
      workspaceId === undefined ? undefined : this.terminalLayout(workspaceId);
    const pane =
      layout === undefined || place.pane === undefined
        ? undefined
        : allPanes(layout).find((one) => one.id === place.pane);
    const agentId = pane?.of === "agent" ? pageHeld(pane) : undefined;
    return agentId === undefined
      ? context
      : { kind: "agent", agentId: agentId as AgentId };
  }

  /** The place on screen, as an entry would record it. */
  private place(
    selection: NavigationSelection = this.selectionValue,
  ): NavigationPlace {
    if (selection.context.kind === "orchestrator")
      return { selection, view: this.orchestratorViewValue };
    const workspaceId =
      selection.context.kind === "workspace"
        ? selection.context.workspaceId
        : this.agent(selection.context.agentId)?.workspaceId;
    const layout =
      workspaceId === undefined ? undefined : this.terminalLayout(workspaceId);
    const tab = layout?.tabs[layout.active];
    return tab === undefined
      ? { selection }
      : { selection, pane: tab.focused, tab: paneIdsOf(tab.root) };
  }

  /** The Workspace whose tree a selection shows. */
  private treeOf(context: NavigationContext): WorkspaceId | undefined {
    return context.kind === "workspace"
      ? context.workspaceId
      : context.kind === "agent"
        ? this.agent(context.agentId)?.workspaceId
        : undefined;
  }

  /**
   * Where an entry is in its Workspace's tree now: the tab that holds the
   * pane that had the keys, else one that holds another pane the tab had
   * (a tab is the panes in it: it has no name of its own). An Agent's is
   * the tab its own pane is in, wherever that is now: selecting it shows
   * that one (`arriveAt`). An entry recorded while nothing was laid out
   * is the tab on screen in its Workspace. Undefined: the tab is gone,
   * every pane of it closed, or nothing is laid out there.
   */
  private tabOf(
    entry: NavigationPlace,
  ): { readonly workspaceId: WorkspaceId; readonly index: number } | undefined {
    const context = entry.selection.context;
    const workspaceId = this.treeOf(context);
    const layout =
      workspaceId === undefined ? undefined : this.terminalLayout(workspaceId);
    if (workspaceId === undefined || layout === undefined) return undefined;
    const own =
      context.kind === "agent"
        ? paneHolding(layout, "agent", context.agentId)
        : undefined;
    for (const pane of [own, entry.pane, ...(entry.tab ?? [])]) {
      if (pane === undefined) continue;
      const index = layout.tabs.findIndex((tab) =>
        paneIdsOf(tab.root).includes(pane),
      );
      if (index >= 0) return { workspaceId, index };
    }
    return entry.pane === undefined
      ? { workspaceId, index: layout.active }
      : undefined;
  }

  /**
   * Whether two entries are the same place **on screen now**: the same
   * tab of the same Workspace's tree; where no tree is shown, the same
   * selection (and, on the Orchestrator row, the same view under any
   * popover). Which pane of the tab has the keys is not the place, and
   * neither is how the entry was recorded: a Workspace recorded before
   * its first pane was laid out is the tab it shows.
   *
   * The one definition Back and Forward have: an entry that is the place
   * on screen is never a step (`NavigationHistory.target`), so the arrows
   * are enabled exactly when pressing one changes the place.
   */
  private samePlace = (
    left: NavigationPlace,
    right: NavigationPlace,
  ): boolean => {
    const one = this.tabOf(left);
    const other = this.tabOf(right);
    if (one !== undefined || other !== undefined) {
      if (
        one === undefined ||
        other === undefined ||
        one.workspaceId !== other.workspaceId ||
        one.index !== other.index
      )
        return false;
    } else if (left.pane !== undefined || right.pane !== undefined) {
      // Tabs that are gone: the same one only by the pane that had the keys.
      if (left.pane !== right.pane) return false;
    } else if (!sameSelection(left.selection, right.selection)) return false;
    if (left.view === undefined || right.view === undefined)
      return left.view === right.view;
    // A popover is the entry's state, not the place (`placeView`).
    return sameOrchestratorView(placeView(left.view), placeView(right.view));
  };

  /**
   * An entry is there to go back to while its selection is, with a place of
   * its own, and its tab of the tree — a closed tab is passed over as a
   * closed Agent is, and so is an Agent that another place shows now
   * (`shownAs`): that place is an entry where the person was in it.
   */
  private placeExists = (entry: NavigationPlace): boolean =>
    this.contextExists(entry.selection.context) &&
    sameContext(
      this.shownAs(entry.selection.context),
      entry.selection.context,
    ) &&
    (entry.pane === undefined || this.tabOf(entry) !== undefined) &&
    (entry.view === undefined || this.orchestratorViewExists(entry.view));

  /**
   * Main's answer to whether a view still names something: an escalation
   * deleted from the board is skipped by Back and Forward as a closed Agent
   * is. Without one, every view exists.
   */
  setOrchestratorViewExists(exists: (view: OrchestratorView) => boolean): void {
    this.orchestratorViewExists = exists;
  }

  get orchestratorView(): OrchestratorView {
    return this.orchestratorViewValue;
  }

  /**
   * The Orchestrator pane shows `view`, and the Orchestrator row is selected
   * with it.
   *
   * `"explicit"` is going there — a card opened, a `devhub:escalation` link,
   * a file sent to the Terminal tab — and records the place at once, as a
   * click on a Sidebar row does, so Back from it is wherever the person was. Absent is the pane
   * changing under the same place (a tab chosen, an escalation that left the
   * board): the entry on screen is written over, as `replaceState` does, and
   * nothing is selected that was not.
   */
  showOrchestratorView(
    view: OrchestratorView,
    reason?: NavigationReason,
  ): void {
    // A popover is the entry's state, not a place (`placeView`): opening,
    // moving or closing one on the diagram writes the entry on screen
    // (`NavigationHistory.keep`), so nothing is cut off and Back to it
    // later brings it back open. A `devhub:` link to a task's node from
    // elsewhere still selects the row and records it, with the popover open
    // over it.
    const moved = !sameOrchestratorView(this.orchestratorViewValue, view);
    this.orchestratorViewValue = view;
    if (moved) this.orchestratorViewArrived = "open";
    const onIt = this.selectionValue.context.kind === "orchestrator";
    if (!onIt) {
      // Only a navigation takes the window there; a late word from a pane
      // that has since been left changes what the row comes back to.
      if (reason === "explicit") {
        this.selectContext({ kind: "orchestrator" }, reason);
        return;
      }
      if (moved) this.bumpRevision();
      return;
    }
    let recorded = false;
    if (reason === "explicit") {
      recorded = this.recordSelection();
    } else if (
      this.history.current.selection.context.kind === "orchestrator" &&
      sameSelection(this.history.current.selection, this.selectionValue)
    ) {
      recorded = this.history.visit(this.place(), true);
    }
    if (moved || recorded) this.bumpRevision();
  }

  /**
   * An escalation's own way back to the board — its button, Esc, an answer sent.
   *
   * It means "up to the page under". When Back leads to exactly that page
   * (the escalation was opened from this board) it *is* Back, so Forward
   * opens it again and the history holds no board twice. Otherwise — the
   * escalation came from a link in an Agent's conversation, or was where the
   * pane was left — it is a navigation to the board, recorded, so Back from
   * the board returns to the escalation and Back again to the Agent.
   */
  leaveOrchestratorView(): void {
    if (this.selectionValue.context.kind !== "orchestrator") return;
    const parent = parentView(this.orchestratorViewValue);
    if (sameOrchestratorView(parent, this.orchestratorViewValue)) return;
    const up: NavigationPlace = {
      selection: { context: { kind: "orchestrator" } },
      view: parent,
    };
    // A popover closed (Esc, a click outside, the node again, an answer
    // sent): the diagram under it, written into the entry. It was never a
    // step of the history, so closing it is never one either.
    if (this.orchestratorViewValue.kind === "graph") {
      this.showOrchestratorView(parent);
      return;
    }
    const back = this.history.peek("back", this.placeExists, this.place());
    // A task's page opened from the diagram: up is Back to it.
    if (
      back !== undefined &&
      sameSelection(back.selection, up.selection) &&
      back.view !== undefined &&
      samePage(back.view, parent)
    ) {
      this.navigateHistory("back");
      return;
    }
    this.showOrchestratorView(parent, "explicit");
  }

  /** Whether Back (or Forward) would select anything. */
  canNavigate(direction: NavigationDirection): boolean {
    if (direction === "back" && this.popoverOnScreen()) return true;
    return this.history.can(direction, this.placeExists, this.place());
  }

  /**
   * Back or Forward: select the nearest earlier (or later) place that still
   * exists, and answer whether there was one.
   *
   * Selected through `selectContext` like any other move, so it reads the
   * Agent it lands on and remembers it as the workspace's last, exactly as a
   * click on its row would; the place of its Workspace's tree that had the
   * keys has them again (`NavigationPlace.pane`).
   */
  navigateHistory(direction: NavigationDirection): boolean {
    // Back with a popover open over the diagram closes it, and nothing else
    // moves — as a lightbox is closed (`closeLightboxInstead`): it is not a
    // place, so the cursor stays where it is, and its entry is left without
    // it.
    if (direction === "back" && this.popoverOnScreen()) {
      this.orchestratorViewValue = GRAPH_VIEW;
      this.history.keep(this.place());
      this.orchestratorViewArrived = direction;
      this.bumpRevision();
      return true;
    }
    const from = this.place();
    const found = this.history.go(direction, this.placeExists, from);
    if (found === undefined) return false;
    const target = found.selection;
    // The entry is visited *before* the selection moves, so the move
    // arrives at the entry the cursor points to and is not taken for a new
    // visit that would cut Forward off.
    this.history.visit(
      {
        selection: { context: target.context },
        ...(found.pane === undefined ? {} : { pane: found.pane }),
        ...(found.tab === undefined ? {} : { tab: found.tab }),
        view: found.view,
      },
      true,
    );
    // The pane is put back as the entry had it, before the selection moves,
    // so the place the selection arrives at is the entry's. Told even when
    // the model's view is that already: the pane may have closed a popover
    // while the row was not on screen, and the entry brings it back.
    if (found.view !== undefined) {
      this.orchestratorViewValue = found.view;
      this.orchestratorViewArrived = direction;
    }
    // The place that had the keys has them again — given them before the
    // selection moves, so the place the selection arrives at is the entry's.
    // The pane that had them if it is still in the tab, else the one the
    // tab gives them to.
    const at = found.pane === undefined ? undefined : this.tabOf(found);
    if (at !== undefined) {
      const layout = this.terminalLayout(at.workspaceId)!;
      const tab = layout.tabs[at.index]!;
      this.setTerminalLayout(
        at.workspaceId,
        focusPane(
          layout,
          found.pane !== undefined && paneIdsOf(tab.root).includes(found.pane)
            ? found.pane
            : tab.focused,
        ),
      );
    }
    this.selectContext(target.context);
    // An entry recorded before its Workspace's tree had a pane is, come
    // back to, the tab on screen now: written over, or the next Back would
    // find the place on screen unrecorded and land on this entry again.
    this.history.visit(this.place(), true);
    // The arrows' enabled state moved even when the selection did not.
    this.bumpRevision();
    // An entry is a step only when it is not the place on screen
    // (`samePlace`), so arriving where the window already was is a fault
    // in that definition, and said: never a press that does nothing.
    if (this.samePlace(from, this.place()))
      throw new Error(
        `${direction === "back" ? "Back" : "Forward"} landed on the place already on screen.`,
      );
    return true;
  }

  /** A node's popover is open over the diagram on screen. */
  private popoverOnScreen(): boolean {
    return (
      this.selectionValue.context.kind === "orchestrator" &&
      this.orchestratorViewValue.kind === "graph" &&
      this.orchestratorViewValue.popover !== undefined
    );
  }

  /**
   * Start the history again from the selection as it is now.
   *
   * Called once the state file has been read, so the first Back of a session
   * is not a step back into the Scratch the model was built on before the
   * restored selection replaced it.
   */
  resetHistory(): void {
    this.history.reset(this.place());
  }

  /**
   * The person did something in the place on screen: it enters the history
   * (deduplicated against the cursor's entry). Answers whether it changed.
   */
  noteInteraction(): boolean {
    if (!this.recordSelection()) return false;
    this.revision += 1;
    return true;
  }

  /** Whether `noteInteraction` would record anything: main asks it first. */
  interactionIsNew(): boolean {
    return !this.samePlace(this.history.current, this.place());
  }

  get selection(): NavigationSelection {
    return this.selectionValue;
  }

  get sidebarWidth(): number {
    return this.sidebarWidthValue;
  }

  get sidebarCollapsed(): boolean {
    return this.sidebarCollapsedValue;
  }

  /**
   * The Agent last selected in this workspace, if it is still running.
   *
   * Checked here rather than kept true by every removal path: one reader, one
   * check, and no rule for another caller to forget.
   */
  lastAgentIn(workspaceId: WorkspaceId): AgentId | undefined {
    const remembered = this.lastAgentByWorkspace.get(workspaceId);
    if (remembered === undefined) return undefined;
    if (this.workspace(workspaceId)?.agent(remembered)) return remembered;
    this.lastAgentByWorkspace.delete(workspaceId);
    return undefined;
  }

  /**
   * The Agent the person is with in a Workspace: the one with the keys when
   * it is this Workspace's; else the one of it last with the keys, since a
   * page that asks is itself what has the keys while the person acts in it;
   * else the Workspace's only Agent. An Agent in another Workspace is never
   * it, and with several and none ever selected there is no telling which is
   * meant: none.
   */
  agentInView(workspaceId: WorkspaceId): AgentId | undefined {
    const context = this.selectionValue.context;
    if (
      context.kind === "agent" &&
      this.workspaceForAgent(context.agentId)?.id === workspaceId
    )
      return context.agentId;
    return (
      this.lastAgentIn(workspaceId) ?? this.onlyAgentOf(workspaceId, () => true)
    );
  }

  /**
   * The Agent beside a Workspace's pages: what an extension's page
   * (`agents.beside`), the review's send and the browser's comments go to.
   * The one the person is with (`agentInView`) when it takes words
   * (`turnReadable`), else the Workspace's only Agent that does.
   */
  agentBeside(workspaceId: WorkspaceId): AgentId | undefined {
    const id = this.agentInView(workspaceId);
    const agent = id === undefined ? undefined : this.agent(id);
    return agent !== undefined && turnReadable(agent)
      ? id
      : this.onlyAgentOf(workspaceId, turnReadable);
  }

  /** The Workspace's one Agent of those `counts` says yes to, not its own Agents' children; none when there are several. */
  private onlyAgentOf(
    workspaceId: WorkspaceId,
    counts: (agent: Agent) => boolean,
  ): AgentId | undefined {
    const agents = (this.workspace(workspaceId)?.agents ?? []).filter(
      (agent) => counts(agent) && this.parentOfAgent(agent) === undefined,
    );
    return agents.length === 1 ? agents[0]?.id : undefined;
  }

  /**
   * Put back the Agent a workspace was last in, from the state file.
   *
   * No check that the Agent is still there: `lastAgentIn` already asks that of
   * every entry, so an id whose Agent did not come back is dropped the first
   * time anybody reads it, by the one rule that drops stale ids.
   */
  restoreLastAgent(workspaceId: WorkspaceId, agentId: AgentId): void {
    this.lastAgentByWorkspace.set(workspaceId, agentId);
  }

  /**
   * The open Workspaces: the folders there are to read, watch and run in.
   * One being opened is not among them (`Workspace.opened`), so nothing goes
   * to a folder that has not been found; it is one of the `rows`.
   */
  get workspaces(): readonly Workspace[] {
    return this.workspaceList.every((one) => one.opened)
      ? this.workspaceList
      : this.workspaceList.filter((one) => one.opened);
  }

  /** Every Workspace on screen: the open ones, and those being opened. */
  get rows(): readonly Workspace[] {
    return this.workspaceList;
  }

  /** Workspace `id`'s label, as the Sidebar has it (`labels`). */
  workspaceLabel(id: WorkspaceId): string {
    return this.labels().get(this.requireWorkspace(id).id)!;
  }

  /** The Agents shown in Agent `id`'s conversation (`parentOf`). */
  childrenOf(id: AgentId): readonly Agent[] {
    return this.agents.filter((agent) => this.parentOfAgent(agent) === id);
  }

  /** Every Agent there is, those of a Workspace being opened too. */
  get agents(): readonly Agent[] {
    return this.workspaceList.flatMap((workspace) => workspace.agents);
  }

  restoreSidebar(width: number, collapsed: boolean): boolean {
    if (!isSidebarWidth(width)) {
      fail(DomainErrorCode.InvalidSidebarWidth);
    }
    if (
      this.sidebarWidthValue === width &&
      this.sidebarCollapsedValue === collapsed
    ) {
      return false;
    }
    this.sidebarWidthValue = width;
    this.sidebarCollapsedValue = collapsed;
    this.bumpRevision();
    return true;
  }

  get workspaceOrder(): readonly WorkspaceId[] {
    return this.workspaceOrderValue;
  }

  /**
   * Write down where the rows go.
   *
   * The whole list, always, and no check that it names the workspaces that are
   * open: the order is read as a permutation request over whatever is there
   * (`orderWorkspaces`), so an id for a workspace that has closed is a row that
   * will be put back where it was if it is opened again, and an open workspace
   * the list forgot to name lands where the automatic rule would put it. There
   * is no order this can be given that produces a sidebar that is wrong, which
   * is why there is nothing here to refuse.
   */
  setWorkspaceOrder(order: readonly WorkspaceId[]): boolean {
    if (
      this.workspaceOrderValue.length === order.length &&
      this.workspaceOrderValue.every((id, at) => id === order[at])
    ) {
      return false;
    }
    this.workspaceOrderValue = [...order];
    this.bumpRevision();
    return true;
  }

  /**
   * Put a workspace's Agents in the order a person arranged them.
   *
   * Straight through to the Workspace, because for Agents the list *is* the
   * order and there is nothing else to keep in step with it. Unknown workspace
   * or an order that does not name exactly the Agents with a row is a failure
   * and not a silent partial rearrangement: both mean the caller was working
   * from a list that no longer exists, and guessing which half of it still
   * holds would put Agents somewhere nobody asked for. Those shown in a
   * parent's conversation (`parentOf`) have no row to arrange: they go last.
   */
  setAgentOrder(workspaceId: WorkspaceId, order: readonly AgentId[]): boolean {
    const workspace = this.workspace(workspaceId);
    if (!workspace) {
      fail(DomainErrorCode.UnknownWorkspace);
    }
    const before = workspace.agents.map((agent) => agent.id);
    const next = [
      ...order,
      ...before.filter(
        (id) => this.parentOf(id) !== undefined && !order.includes(id),
      ),
    ];
    if (
      before.length === next.length &&
      before.every((id, at) => id === next[at])
    ) {
      return false;
    }
    workspace.reorderAgents(next);
    this.bumpRevision();
    return true;
  }

  /**
   * The rail, or the width back.
   *
   * The width is untouched either way: it is what the Sidebar goes back to,
   * and how wide the rail is is not a fact about this model — it is what the
   * window's traffic lights need, which the page knows and this does not.
   */
  toggleSidebar(): boolean {
    this.sidebarCollapsedValue = !this.sidebarCollapsedValue;
    this.bumpRevision();
    return true;
  }

  setSidebarWidth(width: number): boolean {
    if (!isSidebarWidth(width)) {
      fail(DomainErrorCode.InvalidSidebarWidth);
    }
    if (this.sidebarWidthValue === width) {
      return false;
    }
    this.sidebarWidthValue = width;
    this.bumpRevision();
    return true;
  }

  /**
   * Put the GUI Agents' Smart Buttons where they were dragged — anchored
   * or free — or back in their default spot (`spot` absent). A spot out of
   * range is a bug in the caller — the page clamps a drag to the pane before
   * it drops it.
   */
  placeSmartButtons(spot: SmartButtonsSpot | undefined): boolean {
    if (spot !== undefined && !isSmartButtonsSpot(spot)) {
      fail(DomainErrorCode.InvalidSmartButtonsOffset);
    }
    if (sameSpot(this.smartButtonsValue.gui, spot)) return false;
    this.smartButtonsValue = spot === undefined ? {} : { gui: copySpot(spot) };
    this.bumpRevision();
    return true;
  }

  get terminalZoomPercent(): number {
    return this.terminalZoomPercentValue;
  }

  /**
   * Zoom the Agent panes one step, or forget the zoom.
   *
   * A scale needs no base: a step is the next percentage on the ladder,
   * whatever the setting names (`model/terminalZoom.ts`).
   */
  zoomTerminal(direction: TerminalZoomDirection): boolean {
    return this.setTerminalZoomPercent(
      nextTerminalZoomPercent(this.terminalZoomPercentValue, direction),
    );
  }

  setTerminalZoomPercent(percent: number): boolean {
    if (!isTerminalZoomPercent(percent)) {
      fail(DomainErrorCode.InvalidTerminalZoom);
    }
    if (this.terminalZoomPercentValue === percent) {
      return false;
    }
    this.terminalZoomPercentValue = percent;
    this.bumpRevision();
    return true;
  }

  workspace(id: WorkspaceId): Workspace | undefined {
    return this.workspaceList.find((workspace) => workspace.id === id);
  }

  workspaceForAgent(id: AgentId): Workspace | undefined {
    return this.workspaceList.find((workspace) => workspace.agent(id));
  }

  addWorkspace(workspace: Workspace): void {
    if (this.workspace(workspace.id)) {
      fail(DomainErrorCode.DuplicateWorkspace);
    }
    if (
      this.workspaceList.some((candidate) => candidate.key === workspace.key)
    ) {
      fail(DomainErrorCode.DuplicateWorkspaceRoot);
    }
    this.workspaceList.push(workspace);
    this.bumpRevision();
  }

  /**
   * The Agent whose conversation Agent `id` is shown in, as a vendor's own
   * subagent is shown in its caller's (`docs/agent-gui.md`, "Subagents"), or
   * none: it is an Agent of its own.
   *
   * The one rule: a session DevHub started for itself (`isOwnSession`) is
   * shown in the conversation of the Agent it was started for, or, that one
   * gone (a leader started again), of the orchestrator agent there is now;
   * an Agent's child is closed with its parent, and nobody else's meanwhile.
   * With neither there it is an Agent of its own, so it is always somewhere.
   * An Agent that an Agent started for the person (`agent new`), whatever its
   * `parent` pair says, is one of its own.
   *
   * An Agent with a parent has that one place: no pane, no row, no mark or
   * selection of its own. Selecting it selects its parent.
   */
  parentOf(id: AgentId): AgentId | undefined {
    const agent = this.agent(id);
    return agent === undefined ? undefined : this.parentOfAgent(agent);
  }

  /**
   * Whether Agent `id` is `caller`'s to end: one it started (`PARENT_KEY`,
   * or started by one it started), and for the orchestrator and the
   * sessions acting for it, every Agent under its management. Any other is
   * the person's, or another Agent's.
   */
  agentIsOf(id: AgentId, caller: AgentId): boolean {
    const leads =
      caller === this.orchestratorAgentId ||
      (this.orchestratorAgentId !== undefined &&
        this.parentOf(caller) === this.orchestratorAgentId);
    const seen = new Set<string>();
    for (
      let at = this.agents.find((one) => one.id === id);
      at !== undefined && !seen.has(at.id);

    ) {
      if (leads && at.managed) return true;
      seen.add(at.id);
      const parent = at.meta[PARENT_KEY];
      if (parent === caller) return true;
      at = this.agents.find((one) => one.id === parent);
    }
    return false;
  }

  private parentOfAgent(agent: Agent): AgentId | undefined {
    if (!isOwnSession(agent.meta)) return undefined;
    const named = agent.meta[PARENT_KEY];
    const parent = this.workspaceList
      .flatMap((workspace) => workspace.agents)
      .find((one) => one.id === named);
    if (isChildAgent(agent.meta)) return parent?.id;
    return parent === undefined || isOwnSession(parent.meta)
      ? this.orchestratorAgentId
      : parent.id;
  }

  /**
   * Add an Agent at a pane of its own in its Workspace's tree, and select
   * it.
   */
  addAgent(
    owner: WorkspaceId,
    id: AgentId,
    profile: AgentProfile,
    focus?: IntentFocus,
    /** The name it is started with, as a person's (`Agent.named`). */
    name?: string,
    /** Where its pane goes, where whoever asked says (`create_agent`'s `place`). */
    place?: PanePlace,
    /** Its own pairs from its first moment (`create_agent`'s `meta`). */
    meta: AgentMeta = NO_META,
    ask: AgentAsk = PLAIN_ASK,
    /** Where it was before it was closed (`create_agent`'s `at`). */
    at: AgentSpot = {},
  ): void {
    if (this.agent(id)) {
      fail(DomainErrorCode.DuplicateAgent);
    }
    const workspace = this.workspace(owner);
    if (!workspace) {
      fail(DomainErrorCode.UnknownWorkspace);
    }
    const agent = Agent.create(
      id,
      owner,
      profile,
      this.freeOrdinal(owner, profile),
      firstLaunchStep(workspace),
      ask,
    );
    if (name !== undefined) agent.rename(name);
    for (const [pair, value] of Object.entries(meta))
      agent.setMeta(pair, value);
    // One of DevHub's own opens nothing: it is shown in its parent's
    // conversation, or, with no parent, once the person selects it. A place
    // that is not there any more refuses the Agent, before there is one.
    const layout =
      place === undefined && isOwnSession(meta)
        ? undefined
        : laidAt(
            this.terminalLayout(owner),
            agentPane(id),
            place ?? {
              kind: "tab",
              focus: focus !== "none",
              ...(at.tab === undefined ? {} : { at: at.tab }),
            },
          );
    workspace.addAgent(agent, at.row);
    if (layout !== undefined) this.arrange(owner, layout);
    // A new Agent is somewhere the person went on purpose — unless it was
    // started from the command line (`IntentFocus`), which goes nowhere.
    if (focus !== "none") {
      this.selectionValue = { context: { kind: "agent", agentId: id } };
      this.lastAgentByWorkspace.set(owner, id);
      this.recordSelection();
    } else if (place !== undefined) this.followFocusedPlace(owner);
    this.bumpRevision();
  }

  /**
   * The number an Agent of `profile` gets in `owner`: the lowest that no
   * other there with DevHub's own label has. It keeps it, so that whoever
   * comes or goes beside it, an Agent is called what it was; one opened again
   * is given back the number it had while that is free.
   */
  private freeOrdinal(
    owner: WorkspaceId,
    profile: AgentProfile,
    except?: AgentId,
  ): number {
    const taken = new Set(
      (this.workspace(owner)?.agents ?? [])
        .filter(
          (one) =>
            one.id !== except && !one.named && one.profile.id === profile.id,
        )
        .map((one) => one.ordinal),
    );
    let ordinal = 1;
    while (taken.has(ordinal)) ordinal += 1;
    return ordinal;
  }

  /**
   * What Agent `id` is called (`Agent.name`), as the snapshot says it:
   * the one name for whatever the person or an Agent is told of it.
   */
  agentLabel(id: AgentId): string {
    return this.requireAgent(id).name;
  }

  /**
   * Where Agent `id` is among its Workspace's rows and tabs, for it to be
   * opened again there (`create_agent`'s `at`).
   */
  agentSpot(id: AgentId): AgentSpot {
    const workspace = this.workspaceForAgent(id);
    if (workspace === undefined) return {};
    const layout = this.terminalLayout(workspace.id);
    const pane =
      layout === undefined ? undefined : paneHolding(layout, "agent", id);
    const tab =
      layout === undefined || pane === undefined
        ? undefined
        : indexOfTab(layout, pane);
    return {
      row: workspace.agents.findIndex((one) => one.id === id),
      ...(tab === undefined ? {} : { tab }),
    };
  }

  /** `agentLabel`, of one that may have gone; undefined: it has. */
  agentLabelIfOpen(id: AgentId): string | undefined {
    return this.agent(id) === undefined ? undefined : this.agentLabel(id);
  }

  /** The same for who names one either way: one that has gone, by its id. */
  agentCalled(id: AgentId): string {
    return this.agentLabelIfOpen(id) ?? id;
  }

  /** Agent `id` runs `session` (`Agent.session`): main's to know, no news to a page. */
  setAgentSession(id: AgentId, session: SessionId): void {
    this.requireAgent(id).setSession(session);
  }

  /** `ids` are the Agents something is written to and not sent (`Agent.written`). */
  setAgentsWritten(ids: ReadonlySet<string>): void {
    const changed = this.agents.filter((agent) =>
      agent.setWritten(ids.has(agent.id)),
    );
    if (changed.length > 0) this.bumpRevision();
  }

  /** DevHub declines Agent `id`'s question `request`; undefined: no longer (`Agent.declining`). */
  declineAgentQuestion(id: AgentId, request: string | undefined): void {
    this.agent(id)?.declineQuestion(request);
  }

  /** Agent `id`'s launch goes on, at `step`; at its first one with none. */
  agentLaunchAt(id: AgentId, step?: AgentLaunchStep): void {
    const agent = this.requireAgent(id);
    if (agent.launchAt(step ?? firstLaunchStep(this.workspaceForAgent(id)!)))
      this.bumpRevision();
  }

  /** Agent `id`'s launch failed (`Agent.launchFailed`). */
  agentLaunchFailed(id: AgentId, failure: AgentFailure): void {
    this.requireAgent(id).launchFailed(failure);
    this.bumpRevision();
  }

  /** Agent `id` stays however its launch ends (`Agent.launchStays`). */
  agentLaunchStays(id: AgentId): void {
    this.requireAgent(id).launchStays();
    this.bumpRevision();
  }

  /** Agent `id` has started, running `profile` (`Agent.launched`). */
  agentLaunched(id: AgentId, profile: AgentProfile): void {
    this.requireAgent(id).launched(profile);
    this.bumpRevision();
  }

  restoreAgent(record: AgentRestoreRecord): void {
    const workspace = this.workspace(record.workspaceId);
    if (!workspace) {
      fail(DomainErrorCode.UnknownWorkspace);
    }
    if (this.agent(record.id)) {
      fail(DomainErrorCode.DuplicateAgent);
    }
    const agent = Agent.restore(record);
    if (agent.workspaceId !== record.workspaceId) {
      fail(DomainErrorCode.AgentWorkspaceMismatch);
    }
    workspace.restoreAgent(agent);
    this.managedWithItsAgents(workspace);
    this.bumpRevision();
  }

  /** Tick or untick an action as automatic for an Agent. See `automaticActions.ts`. */
  setAgentAutomaticAction(
    id: AgentId,
    actionId: string,
    automatic: boolean,
  ): void {
    if (this.requireAgent(id).setAutomaticAction(actionId, automatic)) {
      this.bumpRevision();
    }
  }

  renameAgent(id: AgentId, name: string): void {
    const agent = this.requireAgent(id);
    if (agent.rename(name)) {
      this.bumpRevision();
    }
  }

  /**
   * Agent `id` runs from `profile` from now on (a switch of profile, done
   * by its restart: `Coordinator`'s `restart_agent` with a profile). Another
   * profile numbers it as an Agent started from it would be; the same profile
   * (its arguments read again) keeps its number.
   */
  switchAgentProfile(id: AgentId, profile: AgentProfile): void {
    const agent = this.requireAgent(id);
    agent.switchProfile(
      profile,
      agent.profile.id === profile.id
        ? agent.ordinal
        : this.freeOrdinal(agent.workspaceId, profile, id),
    );
    this.bumpRevision();
  }

  resetAgentName(id: AgentId): void {
    const agent = this.requireAgent(id);
    if (agent.resetName()) {
      // Its number may be another's since: a named one holds none.
      agent.moveTo(
        agent.workspaceId,
        this.freeOrdinal(agent.workspaceId, agent.profile, id),
      );
      this.bumpRevision();
    }
  }

  /** One of an Agent's own pairs set, or removed with no value. */
  setAgentMeta(id: AgentId, key: string, value: string | undefined): void {
    if (this.requireAgent(id).setMeta(key, value)) {
      this.followShown();
      this.bumpRevision();
    }
  }

  /**
   * Put an Agent under the orchestrator's management, or take it out.
   *
   * Managed is one flag, said of Agents and Workspaces alike: an Agent put
   * under management puts its Workspace there too (`managedWithItsAgents`),
   * so the Workspace stays under the Orchestrator row when that Agent has gone.
   * Only DevHub takes an Agent out (a terminal kept managed from before,
   * `releaseTerminalAgents`), and leaves its Workspace as it is.
   */
  setAgentManaged(id: AgentId, managed: boolean): void {
    const agent = this.requireAgent(id);
    let changed = agent.setManaged(managed);
    changed =
      this.managedWithItsAgents(this.requireWorkspace(agent.workspaceId)) ||
      changed;
    if (changed) this.bumpRevision();
  }

  /**
   * A Workspace holding a managed Agent is managed; Scratch is a row of its
   * own and never is. Returns whether that changed it.
   */
  private managedWithItsAgents(workspace: Workspace): boolean {
    if (workspace.id === this.scratchId) return workspace.setManaged(false);
    return (
      workspace.agents.some((agent) => agent.managed) &&
      workspace.setManaged(true)
    );
  }

  pinWorkspace(id: WorkspaceId): void {
    if (this.requireWorkspace(id).setPinned(true)) this.bumpRevision();
  }

  /** The person lets go of it: the orchestrator's reference, if any, stays. */
  unpinWorkspace(id: WorkspaceId): void {
    if (this.requireWorkspace(id).setPinned(false)) this.bumpRevision();
  }

  /**
   * Attach a container as a Workspace's toolchain, or detach it
   * (`undefined`): `Workspace.setContainer`. The folder, key and machine
   * stay; what already runs in the old container is the next task's to let
   * go of (`toolchainFor` answers the new one from its next call).
   */
  setWorkspaceContainer(
    id: WorkspaceId,
    container: ContainerAttachment | undefined,
  ): void {
    if (this.requireWorkspace(id).setContainer(container)) this.bumpRevision();
  }

  /**
   * Put a Workspace under the orchestrator's management (`workspace
   * manage`, the Sidebar's Manage with Orchestrator), or take it out — only
   * DevHub does, when the orchestrator's work in it is done and only the
   * person's Agents are left in it (`AutoClosePorts.release`). Taking it
   * out takes its Agents
   * out too: a Workspace holding a managed Agent is a managed Workspace
   * (`setAgentManaged`), so leaving them managed would leave it there.
   * Putting it under management leaves its Agents as they are: which of
   * them the orchestrator is held to watch is said of each Agent.
   */
  setWorkspaceManaged(id: WorkspaceId, managed: boolean): void {
    const workspace = this.requireWorkspace(id);
    let changed = workspace.setManaged(managed);
    if (!managed) {
      for (const agent of workspace.agents) {
        changed = agent.setManaged(false) || changed;
      }
    }
    if (changed) this.bumpRevision();
  }

  /**
   * Set an Agent's status, and raise its unread mark if it wanted you.
   *
   * The rule is one rule, stated once, here — where both the status and the
   * selection live. `wantsAttention` says whether the move is one worth coming
   * back to; `isAgentVisible` says whether you were there to see it. Nothing
   * else in the app decides either half, so a new caller of `setAgentStatus`
   * cannot get it wrong. The reason recorded is the status it moved into, so
   * the Sidebar can say *why* without a second vocabulary.
   */
  setAgentStatus(
    id: AgentId,
    status: AgentStatus,
    failure: AgentFailure | undefined = undefined,
  ): void {
    const agent = this.requireAgent(id);
    // A working spell that was not work — upkeep, a restart of the CLI on its
    // session, the past read again after a restart of DevHub (the reading
    // before said so: `turnFor`) — ends owing nothing: the mark the
    // Agent had (kept in `state.json`) stays as it was.
    // So does a group turn: it is read in the group, whose tab says so
    // (`docs/group-chat.md`).
    const attention =
      wantsAttention(agent.status, status) && agent.turnFor === undefined;
    // Reading the Agent is what retires its last refusal, and the only thing
    // that does. See `Agent.clearFailure`. A reading that itself says the
    // Agent is failing puts that failure in its pane instead.
    let changed =
      failure === undefined ? agent.clearFailure() : agent.fail(failure);
    const moved = agent.setStatus(status);
    if (moved) changed = true;
    // A turn that ended leaves what it touched: the status moving into one
    // that hands the prompt back (`agentTurnEnded`). Not a reading that says it
    // again, which would end a touch made before the reading caught up with
    // the turn.
    if (
      moved &&
      agentTurnEnded(status) &&
      this.untouch((agentId) => agentId === id)
    )
      changed = true;
    // One shown in its parent's conversation has no mark of its own to be
    // read off: what it asks is its parent's to show.
    if (
      attention &&
      !this.isAgentVisible(id) &&
      this.parentOf(id) === undefined &&
      agent.setUnread(status)
    ) {
      changed = true;
    }
    if (changed) {
      this.bumpRevision();
    }
  }

  /**
   * Put an Agent back in the unread pile by hand.
   *
   * The counterpart to opening one, and the reason unread is not simply
   * "waiting and not selected": having looked at something is a decision, and
   * so is deciding you have not finished with it. The reason is whatever the
   * Agent is doing now, because that is what you are choosing to be reminded
   * of.
   */
  markAgentUnread(id: AgentId): void {
    const agent = this.requireAgent(id);
    if (agent.setUnread(agent.status)) {
      this.bumpRevision();
    }
  }

  /**
   * Whether the person can see this Agent right now.
   *
   * **One predicate, and this is it**, replacing "is it the selected Agent":
   * an Agent is being looked at when its pane is on screen — or it is the
   * orchestrator agent on its row — *and* the window is in front. The
   * panes on screen answer the first half for every arrangement of the
   * tree; the second half is why an Agent that finishes while DevHub is
   * behind the browser is still owed a look.
   */
  isAgentVisible(id: AgentId): boolean {
    return this.visibleAgentIds().includes(id);
  }

  /**
   * Whether the person can see task `id` and what it asks of them right now:
   * the window is in front, and the Orchestrator's pane shows its page, or
   * the diagram with its popover open. `isAgentVisible`, of a task.
   */
  isTaskVisible(id: TaskId): boolean {
    if (!this.windowFocusedValue) return false;
    if (this.selectionValue.context.kind !== "orchestrator") return false;
    const view = this.orchestratorViewValue;
    return (
      (view.kind === "task" && view.id === id) ||
      (view.kind === "graph" && view.popover === taskRef(id))
    );
  }

  /**
   * The Agents on screen while the window is in front: every one whose pane is
   * (`placesOnScreen`), the orchestrator agent's on its row among them.
   */
  private visibleAgentIds(): readonly AgentId[] {
    if (!this.windowFocusedValue) return [];
    return this.workspaceList.flatMap((workspace) => {
      const tree = this.terminalLayout(workspace.id);
      const shown = this.placesOnScreen(workspace.id);
      return (tree === undefined ? [] : allPanes(tree)).flatMap((pane) =>
        pane.of === "agent" && shown.has(pane.id)
          ? workspace.agents
              .filter((agent) => agent.id === pageHeld(pane))
              .map((agent) => agent.id)
          : [],
      );
    });
  }

  /**
   * Tell the model whether DevHub is the window in front.
   *
   * Coming back to a visible Agent is reading it — the same event as opening
   * one, arriving the other way round — so it goes through the same one pane
   * that clears the mark.
   */
  setWindowFocused(focused: boolean): void {
    if (this.windowFocusedValue === focused) {
      return;
    }
    this.windowFocusedValue = focused;
    this.readVisibleAgent();
    this.readVisibleTerminals();
    this.bumpRevision();
  }

  get windowFocused(): boolean {
    return this.windowFocusedValue;
  }

  /**
   * Clear the unread mark on whatever is being looked at.
   *
   * The only thing that clears it automatically, called from the two events
   * that can make the visibility predicate become true — a selection, and the
   * window coming forward. Returns whether anything actually changed.
   */
  private readVisibleAgent(): boolean {
    let changed = false;
    for (const visible of this.visibleAgentIds())
      if (this.agent(visible)?.setUnread(undefined) === true) changed = true;
    return changed;
  }

  /**
   * One round's reading of the terminals on one machine.
   *
   * Every Workspace on that machine is in `observations`, an empty pane list
   * included — that is how a closed session's state goes away. A Workspace the
   * model no longer has is skipped: it closed while the round was out.
   */
  observeTerminalActivity(
    observations: readonly WorkspaceTerminalObservation[],
  ): void {
    let changed = false;
    for (const observation of observations) {
      const workspace = this.workspaceList.find(
        (candidate) => candidate.id === observation.workspaceId,
      );
      if (workspace === undefined) continue;
      if (
        workspace.terminals.observe(
          observation.panes,
          this.terminalsOnScreen(workspace.id),
        )
      ) {
        changed = true;
      }
    }
    if (changed) this.bumpRevision();
  }

  /**
   * A Workspace's terminals being looked at (`terminalActivity.ts`): the
   * panes of its tree on screen.
   */
  terminalsOnScreen(workspaceId: WorkspaceId): ReadonlySet<string> {
    return this.placesOnScreen(workspaceId);
  }

  /**
   * The panes of a Workspace's tree being looked at: DevHub is in front,
   * the tree is on screen (the Workspace selected) — and they are its
   * current tab, the zoomed one alone while one is.
   */
  private placesOnScreen(workspaceId: WorkspaceId): ReadonlySet<string> {
    if (!this.windowFocusedValue) return NOTHING_ON_SCREEN;
    if (this.showing !== workspaceId) return NOTHING_ON_SCREEN;
    const layout = this.terminalLayout(workspaceId);
    const tab = layout?.tabs[layout.active];
    if (tab === undefined) return NOTHING_ON_SCREEN;
    return new Set(
      tab.zoomed === undefined ? paneIdsOf(tab.root) : [tab.zoomed],
    );
  }

  /** Clear the unread mark on the terminals being looked at. See `readVisibleAgent`. */
  private readVisibleTerminals(): boolean {
    let changed = false;
    for (const workspace of this.workspaceList) {
      if (workspace.terminals.read(this.terminalsOnScreen(workspace.id))) {
        changed = true;
      }
    }
    return changed;
  }

  reconcileAgents(reconciliation: AgentReconciliation): void {
    for (const observation of reconciliation.observations) {
      if (!this.agent(observation.agentId)) {
        fail(DomainErrorCode.UnknownAgent);
      }
    }
    const exited = new Set(reconciliation.exited);
    for (const id of exited) {
      if (!this.agent(id)) {
        fail(DomainErrorCode.UnknownAgent);
      }
    }
    for (const observation of reconciliation.observations) {
      const { agentId, status, failure, ...reading } = observation;
      if (exited.has(agentId)) continue;
      const agent = this.requireAgent(agentId);
      // Asked about while it started, and it failed since: that is newer.
      if (agent.launch?.kind === "failed") continue;
      // First: whether a working spell was work is what the reading before
      // this one said of it.
      this.setAgentStatus(agentId, status, failure);
      if (agent.observe(reading)) this.bumpRevision();
    }
    for (const id of [...exited].sort()) {
      this.agentExited(id);
    }
  }

  /**
   * The place that shows `context`, however it was asked for (a link, the
   * command line): its own, but for an Agent shown in its parent's
   * conversation (`parentOf`), which is there, and the orchestrator agent,
   * which is shown on its own row.
   */
  private shownAs(context: NavigationContext): NavigationContext {
    if (context.kind !== "agent") return context;
    const agentId = this.parentOf(context.agentId) ?? context.agentId;
    return agentId === this.orchestratorAgentId
      ? { kind: "orchestrator" }
      : { kind: "agent", agentId };
  }

  /**
   * Select something: a Workspace, an Agent (its place in its Workspace's
   * tree given the keys), or the Orchestrator's row.
   *
   * `reason` is for Back and Forward: `"explicit"` records the selection in
   * the history now; absent leaves that to an interaction there
   * (`NavigationReason`).
   */
  selectContext(context: NavigationContext, reason?: NavigationReason): void {
    context = this.shownAs(context);
    this.ensureContextExists(context);
    const changed = this.arriveAt(context);
    // Going there on purpose is being there: it enters Back and Forward's
    // history now, by the rule an interaction would record it by — so the
    // row of the place already recorded adds nothing.
    const recorded = reason === "explicit" && this.recordSelection();
    if (changed || recorded) {
      this.bumpRevision();
    }
  }

  /**
   * The person is at `context` from now on: it is the selection, its place
   * in its Workspace's tree is on screen with the keys, and what is seen
   * there is read. The one way to arrive, whether they chose it
   * (`selectContext`) or what they were in went (`repairSelection`), so the
   * row the Sidebar marks and the pane with the keys are the same place.
   * Returns whether the selection moved or something was read.
   */
  private arriveAt(context: NavigationContext): boolean {
    // The Orchestrator's row is its Workspace's locked tab, on screen.
    if (context.kind === "orchestrator") {
      const own = this.orchestratorWorkspaceId;
      const layout = own === undefined ? undefined : this.terminalLayout(own);
      const locked = layout?.tabs.findIndex((tab) => tab.locked === true);
      if (
        own !== undefined &&
        layout !== undefined &&
        locked !== undefined &&
        locked >= 0 &&
        layout.active !== locked
      )
        this.arrange(own, { ...layout, active: locked });
    }
    // Being at an Agent is its place having the keys, in a tab of its own
    // where it had none (`AgentSeat`), and it
    // is the one this Workspace comes back to. Recorded whether or not the
    // selection moves, so re-selecting the Agent you are already in still
    // answers the question.
    if (context.kind === "agent") {
      const owner = this.agent(context.agentId)?.workspaceId;
      if (owner !== undefined) {
        const layout = this.terminalLayout(owner);
        const pane =
          layout === undefined
            ? undefined
            : paneHolding(layout, "agent", context.agentId);
        this.arrange(
          owner,
          layout === undefined || pane === undefined
            ? laidAt(layout, agentPane(context.agentId), {
                kind: "tab",
                focus: true,
              })
            : focusPane(layout, pane),
        );
        this.lastAgentByWorkspace.set(owner, context.agentId);
      }
    }
    const next: NavigationSelection = { context };
    const moved = !sameSelection(this.selectionValue, next);
    this.selectionValue = next;
    // Being at an Agent is reading it, because that is what makes it the
    // thing being looked at — asked of the new selection, and answered by
    // the same predicate the window's focus is answered by, so an arrival
    // while DevHub is behind another app reads nothing. Re-selecting what
    // is already selected still reads it: an Agent marked unread by hand while
    // it was on screen is read again by clicking it.
    // A Workspace's terminals are read by the same two events (see
    // `terminalActivity.ts`).
    const readAgent = this.readVisibleAgent();
    const readTerminals = this.readVisibleTerminals();
    return moved || readAgent || readTerminals;
  }

  /**
   * A place, and back again: Scratch (`Cmd+Q Shift+J`) or the Orchestrator
   * screen (`Cmd+Q Shift+O`).
   *
   * Off the place it writes down the whole selection and goes there; on the
   * place it goes back to what it wrote down. The way back is used once and
   * then forgotten, so a second jump out is what decides where the next jump
   * back lands.
   *
   * A remembered workspace or Agent that has been closed in the meantime is
   * not replaced by a guess: the way out has gone, the selection stays where
   * it is, and the chord is a no-op — which is what it is with nothing
   * remembered at all, and what it is after a restart.
   *
   * The Orchestrator is there whether or not an orchestrator is assigned
   * (without one, its screen offers Start). Going to either place is going
   * somewhere on purpose, the way its Sidebar row is: both directions enter
   * Back and Forward's history at once.
   */
  togglePlace(place: TogglePlace): void {
    const target: NavigationContext =
      place === "scratch"
        ? { kind: "workspace", workspaceId: this.scratchId }
        : { kind: "orchestrator" };
    // Both places are named by their key: going there, and back, is a
    // place in Back and Forward at once, as a digit is.
    const reason: NavigationReason = "explicit";
    if (!sameContext(this.selectionValue.context, target)) {
      this.placeReturns.set(place, this.selectionValue);
      this.selectContext(target, reason);
      return;
    }
    const back = this.placeReturns.get(place);
    if (back === undefined) return;
    this.placeReturns.delete(place);
    if (!this.contextExists(back.context)) return;
    this.selectContext(back.context, reason);
  }

  //#region the page host: the Workspace's terminal and browser

  /** The Workspace the selection is in (`selectedWorkspace`). */
  selectedWorkspaceId(): WorkspaceId | undefined {
    return selectedWorkspace({
      workspaces: this.workspaceList,
      orchestratorWorkspaceId: this.orchestratorWorkspaceId,
      selection: this.selectionValue,
    })?.id;
  }

  /** Whether the Keep awake switch is on. */
  get keepAwake(): boolean {
    return this.keepAwakeValue;
  }

  /** Turn the Keep awake switch on or off. Answers whether it changed. */
  setKeepAwake(on: boolean): boolean {
    if (this.keepAwakeValue === on) return false;
    this.keepAwakeValue = on;
    this.bumpRevision();
    return true;
  }

  /** A Workspace went: so does its layout. */
  private forgetLayout(workspaceId: WorkspaceId): void {
    for (const held of this.besideWorkspaces) held.delete(workspaceId);
  }

  /**
   * What each pane of `workspace` is called, by id: an Agent's by the Agent's
   * label as it is now (`Agent.name`), any other's as the pane layer said.
   */
  private paneLabelsIn(workspace: Workspace): Readonly<Record<string, string>> {
    const said = this.terminalLabelsValue.get(workspace.id) ?? NO_LABELS;
    const layout = this.terminalLayout(workspace.id);
    const agents = (layout === undefined ? [] : allPanes(layout)).flatMap(
      (pane) => {
        if (pane.of !== "agent") return [];
        const agent = workspace.agents.find((one) => one.id === pageHeld(pane));
        return agent === undefined ? [] : [[pane.id, agent.name] as const];
      },
    );
    return agents.length === 0
      ? said
      : { ...said, ...Object.fromEntries(agents) };
  }

  /**
   * What a Workspace's panes are called, by id, but its Agents'
   * (`paneLabelsIn`): main's pane layer is the one writer
   * (`main/pane/treeLayout.ts`).
   */
  setTerminalLabels(
    workspaceId: WorkspaceId,
    labels: ReadonlyMap<string, string>,
    looks: ReadonlyMap<string, PageLook>,
  ): void {
    if (!this.workspaceList.some((one) => one.id === workspaceId)) return;
    if (
      holds(this.terminalLabelsValue.get(workspaceId) ?? NO_LABELS, labels) &&
      holds(this.pageLooksValue.get(workspaceId) ?? NO_LOOKS, looks)
    )
      return;
    this.terminalLabelsValue.set(workspaceId, Object.fromEntries(labels));
    this.pageLooksValue.set(workspaceId, Object.fromEntries(looks));
    this.bumpRevision();
  }

  /**
   * Agent `agentId` acts on a page of its Workspace: a pane or a terminal by
   * `pane`/`term` (main's `PaneService`), a browser tab by its verbs,
   * scripts and CDP commands (`AgentBrowser.touch`). Kept until its turn
   * ends — its status next is one a turn ends in (`agentTurnEnded`), whatever the
   * reading said at the act (a round lags the turn's start) — or, for
   * a browser tab, until the person has the browser (`handOverPages`). An
   * Agent whose turns are not read (`unknown`: the person's own command)
   * keeps it until it ends or the person takes the page. The last Agent to
   * act on a page has it.
   */
  touchPage(
    workspaceId: WorkspaceId,
    of: PageKind,
    page: string,
    agentId: AgentId,
  ): void {
    if (this.agent(agentId) === undefined) return;
    const before = this.touchesValue.get(workspaceId) ?? NO_TOUCHES;
    const key = pageOfKind(of, page);
    if (before[key] === agentId) return;
    this.touchesValue.set(workspaceId, { ...before, [key]: agentId });
    this.bumpRevision();
  }

  /** The Agent acting on a page of a Workspace's, or nobody (`touchPage`). */
  toucherOf(
    workspaceId: WorkspaceId,
    of: PageKind,
    page: string,
  ): AgentId | undefined {
    return this.touchesValue.get(workspaceId)?.[pageOfKind(of, page)];
  }

  /** The person has a Workspace's pages of a kind (they took the browser): no Agent touches them. */
  handOverPages(workspaceId: WorkspaceId, of: PageKind): void {
    const before = this.touchesValue.get(workspaceId);
    if (before === undefined) return;
    const its = new Set(pagesTouched(before, of).map(([key]) => key));
    if (its.size === 0) return;
    this.touchesValue.set(
      workspaceId,
      Object.fromEntries(
        Object.entries(before).filter(([key]) => !its.has(key)),
      ),
    );
    this.bumpRevision();
  }

  /** Drop the touches of the Agents `which` says; whether any went. */
  private untouch(which: (agentId: AgentId) => boolean): boolean {
    let changed = false;
    for (const [workspaceId, touches] of this.touchesValue) {
      const kept = Object.entries(touches).filter(([, one]) => !which(one));
      if (kept.length === Object.keys(touches).length) continue;
      this.touchesValue.set(workspaceId, Object.fromEntries(kept));
      changed = true;
    }
    return changed;
  }

  /**
   * A Workspace's layout: as it was last arranged, with every Agent where it
   * is now (`seated`). Undefined: nothing is laid out in it.
   */
  terminalLayout(workspaceId: WorkspaceId): WorkspaceLayout | undefined {
    const workspace = this.workspace(workspaceId);
    if (workspace === undefined) return undefined;
    const of = this.arranged.get(workspaceId);
    const agents = new Map(
      workspace.agents.map((agent) => [agent.id, this.seatOf(agent)] as const),
    );
    const locked = this.lockedTabOf(workspaceId);
    const seats = JSON.stringify([[...agents], locked]);
    const last = this.seatedLayouts.get(workspace);
    if (last !== undefined && last.of === of && last.seats === seats)
      return last.layout;
    const layout = seated(of, agents, locked, ORCHESTRATOR_NAME);
    this.seatedLayouts.set(workspace, { of, seats, layout });
    return layout;
  }

  private seatOf(agent: Agent): AgentSeat {
    if (
      agent.id === this.orchestratorAgentId ||
      this.parentOfAgent(agent) !== undefined
    )
      return "none";
    return isOwnSession(agent.meta) || isClosing(agent) ? "may" : "pane";
  }

  /**
   * The Orchestrator row's Workspace has one locked tab, its first: the board
   * and the leader's pane (`docs/orchestrator.md`). With no leader the pane
   * holds no Agent, and its page offers Start. At a start of DevHub the saved
   * layout is there before main has said which Workspace that is: the tab
   * stays as it was saved, its widths with it.
   */
  private lockedTabOf(workspaceId: WorkspaceId): LockedTab {
    const leader = this.orchestratorAgentId;
    if (workspaceId === this.orchestratorWorkspaceId)
      return { kind: "own", leader };
    return leader === undefined && this.orchestratorRootValue === undefined
      ? { kind: "unsaid" }
      : { kind: "none" };
  }

  /** The one write of a Workspace's layout (undefined: nothing is left of it). */
  private arrange(
    workspaceId: WorkspaceId,
    layout: WorkspaceLayout | undefined,
  ): void {
    if (layout === undefined) this.arranged.delete(workspaceId);
    else {
      this.arranged.set(workspaceId, layout);
      this.terminalEndedValue.delete(workspaceId);
    }
  }

  /** Why a Workspace's terminal is gone, while it has none. */
  terminalEnded(workspaceId: WorkspaceId): string | undefined {
    return this.terminalLayout(workspaceId) === undefined
      ? this.terminalEndedValue.get(workspaceId)
      : undefined;
  }

  /**
   * The layout of a Workspace arranged by its pages' own layer
   * (`main/pane/treeLayout.ts`): what the person or an Agent did to its panes,
   * or a page that came or went. Undefined: it has none; `ended`: and it went
   * without its programs being seen to end, why.
   */
  setTerminalLayout(
    workspaceId: WorkspaceId,
    layout: WorkspaceLayout | undefined,
    ended?: string,
  ): void {
    if (!this.workspaceList.some((one) => one.id === workspaceId)) {
      fail(DomainErrorCode.InvalidId);
    }
    const why = layout === undefined ? ended : undefined;
    if (
      this.terminalLayout(workspaceId) === layout &&
      this.terminalEnded(workspaceId) === why
    )
      return;
    this.arrange(workspaceId, layout);
    if (why === undefined) this.terminalEndedValue.delete(workspaceId);
    else this.terminalEndedValue.set(workspaceId, why);
    this.followFocusedPlace(workspaceId);
    // A tab turned to, or a pane zoomed, while it is on screen is looked at.
    this.readVisibleTerminals();
    this.readVisibleAgent();
    this.bumpRevision();
  }

  /** Put the layouts back from the state file. */
  restoreTerminalLayouts(
    layouts: ReadonlyMap<WorkspaceId, WorkspaceLayout>,
  ): void {
    for (const [workspaceId, layout] of layouts) {
      if (this.workspaceList.some((one) => one.id === workspaceId))
        this.arrange(workspaceId, layout);
    }
  }

  /**
   * The Agent selected is shown somewhere else now (it leads, or another's
   * conversation shows it): the person is there. Asked where that changes.
   */
  private followShown(): void {
    const { context } = this.selectionValue;
    const shown = this.shownAs(context);
    if (!sameContext(shown, context)) this.arriveAt(shown);
  }

  /**
   * The selection is the Workspace on screen and its focused page: a
   * pane of its tree given the keys selects what it shows — its Agent, or
   * the Workspace itself for any other kind.
   */
  private followFocusedPlace(workspaceId: WorkspaceId): void {
    const context = this.selectionValue.context;
    if (this.selectedWorkspaceId() !== workspaceId) return;
    const layout = this.terminalLayout(workspaceId);
    const tab = layout?.tabs[layout.active];
    const pane =
      layout === undefined || tab === undefined
        ? undefined
        : allPanes(layout).find((one) => one.id === tab.focused);
    const agentId =
      pane?.of === "agent"
        ? this.workspace(workspaceId)?.agents.find(
            (one) => one.id === pageHeld(pane),
          )?.id
        : undefined;
    // The Orchestrator row's locked tab is the row itself.
    const next: NavigationContext =
      layout !== undefined && pane !== undefined && lockedAt(layout, pane.id)
        ? { kind: "orchestrator" }
        : agentId === undefined
          ? { kind: "workspace", workspaceId }
          : { kind: "agent", agentId };
    if (!sameContext(context, next)) {
      this.selectionValue = { context: next };
      if (agentId !== undefined)
        this.lastAgentByWorkspace.set(workspaceId, agentId);
    }
    // Another tab on screen is another place to come back to; another
    // pane of the same tab with the keys is the same place, written into
    // its entry (`NavigationPlace`, `samePlace`).
    this.recordSelection();
  }

  //#endregion

  /**
   * Whether there is anything worth drawing in this Workspace's content area.
   *
   * A folder that is not there has nothing to show, and neither has a Workspace
   * whose close is running: its workbench view is being taken down as part of
   * that close, so the pane says the close is happening rather than drawing a
   * workbench that is about to vanish under it. One being opened, or that did
   * not open, has the panes of its Agents, which say so themselves; with none
   * the content area does.
   */
  private showable(workspace: Workspace): boolean {
    return (
      !isClosing(workspace) &&
      (isWorkspaceAvailable(workspace.state) ||
        (!workspace.opened && this.terminalLayout(workspace.id) !== undefined))
    );
  }

  /**
   * The Workspace whose tree the content area holds: the selection's, one of
   * its Agents' selected or not, and the Orchestrator row's its own. None
   * where the selection has none (the Orchestrator's row with no Workspace at
   * its folder yet) or it is not `showable`, which its own state says why.
   */
  get showing(): WorkspaceId | undefined {
    const id = this.selectedWorkspaceId();
    const workspace = id === undefined ? undefined : this.workspace(id);
    return workspace !== undefined && this.showable(workspace) ? id : undefined;
  }

  /**
   * An Agent is gone. Where the selection goes when it was the Agent's is
   * decided inside its Workspace (`repairSelection`, handed only that
   * Workspace's rows), so it never leaves for another Workspace.
   */
  agentExited(id: AgentId): void {
    const position = this.findAgentPosition(id);
    const workspace = this.workspaceList[position.workspaceIndex];
    const before = tabOrder([this.rowsOf(workspace)]);
    workspace.removeAgent(id);
    this.untouch((agentId) => agentId === id);
    this.repairSelection(before);
    this.bumpRevision();
  }

  /**
   * Every row of the Sidebar, of both kinds, in the order it is drawn: each
   * Workspace followed by its Agents. The same list `Cmd+Q N` and `]` walk,
   * built by the same function (`tabOrder`).
   *
   * `drawn` is the Workspaces in the order the Sidebar draws them, Scratch
   * first. The model cannot work that out — the grouping is git's answer (see
   * `AppSnapshot.workspaceOrder`) — so it is told, and an order that does not
   * name exactly the Workspaces there are is a caller reading a list that no
   * longer exists.
   */
  private tabs(drawn: readonly WorkspaceId[]): readonly SidebarRow[] {
    if (
      drawn.length !== this.workspaceList.length ||
      new Set(drawn).size !== drawn.length ||
      drawn.some((id) => !this.workspace(id))
    ) {
      throw new Error(
        `the drawn order [${drawn.join(", ")}] does not name the open workspaces`,
      );
    }
    return tabOrder(drawn.map((id) => this.rowsOf(this.requireWorkspace(id))));
  }

  /** A Workspace as `tabOrder` reads it: its Agents, each with its parent. */
  private rowsOf(workspace: Workspace): {
    readonly id: WorkspaceId;
    readonly agents: readonly Pick<AgentSnapshot, "id" | "parent">[];
  } {
    return {
      id: workspace.id,
      agents: workspace.agents.map((agent) => ({
        id: agent.id,
        ...this.parentIn(agent),
      })),
    };
  }

  /** An Agent's `parent` as a snapshot carries it (`AgentSnapshot.parent`). */
  private parentIn(agent: Agent): Pick<AgentSnapshot, "parent"> {
    const parent = this.parentOfAgent(agent);
    return parent === undefined ? {} : { parent };
  }

  /**
   * The selection, after something was removed from under it: it lands by the
   * one rule (`landingTab`), and is left where it is when it did not go.
   *
   * `before` is the rows of the thing the removed row belonged to, as they
   * stood before the removal:
   *
   * - An Agent belongs to its Workspace, so `before` is that Workspace's own
   *   rows — its row, then its Agents (`agentExited`). Closing an Agent lands
   *   on the Agent under it; closing its Workspace's last Agent lands on the
   *   Agent above it; closing its only Agent lands on the Workspace's own
   *   row, the one row before it. The selection never leaves the Workspace,
   *   Scratch included.
   * - A Workspace belongs to the Sidebar, so `before` is every row as drawn
   *   (`tabs`, the list `Cmd+Q N` and `]` walk). A Workspace closes with no
   *   Agents left — they are removed first, each by the rule above — so
   *   closing one lands on the next Workspace's row, or on the row above it
   *   when it was drawn last.
   *
   * The tree's own answer to which tab or pane comes after the one that went
   * (`layoutTree.ts`, `remove`) is overruled by it: the row landed on is on
   * screen with the keys (`arriveAt`).
   */
  private repairSelection(before: readonly SidebarRow[]): void {
    const selected = this.selectionValue.context;
    if (selected.kind === "orchestrator" || this.contextExists(selected))
      return;
    const landed = landingTab(
      before,
      selected,
      (tab) => this.contextExists(tab),
      this,
    );
    // A Workspace's row outlives its Agents and Scratch cannot close, so
    // there is always a row left.
    if (landed === undefined) {
      throw new Error("a removal left no row to select");
    }
    this.arriveAt(landed);
  }

  /** Why Workspace `id` has no close, if it has none. */
  private rowStays(id: WorkspaceId): DomainErrorCode | undefined {
    // Today's folder is what Scratch *is*; it stops being Scratch at midnight,
    // not by being closed. Yesterday's is an ordinary Workspace and closes like
    // one.
    if (id === this.scratchId) return DomainErrorCode.ScratchCannotClose;
    // The Orchestrator row's Workspace is that row, and the row has no close.
    if (id === this.orchestratorWorkspaceId)
      return DomainErrorCode.OrchestratorCannotClose;
    return undefined;
  }

  /** Why a close of Workspace `id` would be refused now, before anything of it is read or asked. */
  closeRefusal(id: WorkspaceId): DomainErrorCode | undefined {
    return (
      this.rowStays(id) ??
      (isClosing(this.requireWorkspace(id))
        ? DomainErrorCode.WorkspaceClosing
        : undefined)
    );
  }

  closeWorkspace(id: WorkspaceId, drawn: readonly WorkspaceId[]): void {
    const index = this.workspaceList.findIndex(
      (workspace) => workspace.id === id,
    );
    if (index < 0) {
      fail(DomainErrorCode.UnknownWorkspace);
    }
    const stays = this.rowStays(id);
    if (stays !== undefined) {
      fail(stays);
    }
    if (this.workspaceList[index].agents.length > 0) {
      fail(DomainErrorCode.WorkspaceHasLiveAgents);
    }
    const before = this.tabs(drawn);
    this.forgetLayout(id);
    this.workspaceList.splice(index, 1);
    this.repairSelection(before);
    this.bumpRevision();
  }

  /** Close, but keep everything needed to put it back if the save fails. */
  closeWorkspaceForPersistence(
    id: WorkspaceId,
    drawn: readonly WorkspaceId[],
  ): WorkspaceCloseRollback {
    const index = this.workspaceList.findIndex(
      (workspace) => workspace.id === id,
    );
    if (index < 0) {
      fail(DomainErrorCode.UnknownWorkspace);
    }
    const workspace = this.workspaceList[index];
    const selectionBefore = this.selectionValue;
    const beside = this.besideWorkspaces.map((held) => held.get(id));
    this.closeWorkspace(id, drawn);
    return {
      workspace,
      index,
      selectionBefore,
      selectionAfter: this.selectionValue,
      beside,
    };
  }

  rollbackWorkspaceClose(rollback: WorkspaceCloseRollback): void {
    if (this.workspace(rollback.workspace.id)) {
      fail(DomainErrorCode.DuplicateWorkspaceRoot);
    }
    if (
      this.workspaceList.some(
        (workspace) => workspace.key === rollback.workspace.key,
      )
    ) {
      fail(DomainErrorCode.DuplicateWorkspaceRoot);
    }
    const index = Math.min(rollback.index, this.workspaceList.length);
    this.workspaceList.splice(index, 0, rollback.workspace);
    for (const [at, held] of this.besideWorkspaces.entries()) {
      const was = rollback.beside[at];
      if (was !== undefined) held.set(rollback.workspace.id, was);
    }
    if (sameSelection(this.selectionValue, rollback.selectionAfter)) {
      this.selectionValue = rollback.selectionBefore;
    }
    this.bumpRevision();
  }

  relocateWorkspace(id: WorkspaceId, location: WorkspaceLocation): void {
    const index = this.workspaceList.findIndex(
      (workspace) => workspace.id === id,
    );
    if (index < 0) {
      fail(DomainErrorCode.UnknownWorkspace);
    }
    const workspace = this.workspaceList[index];
    if (workspace.state.kind !== "unavailable") {
      fail(DomainErrorCode.WorkspaceNotUnavailable);
    }
    if (
      this.workspaceList.some(
        (candidate, candidateIndex) =>
          candidateIndex !== index && candidate.key === locationKey(location),
      )
    ) {
      fail(DomainErrorCode.DuplicateWorkspaceRoot);
    }
    if (workspace.key === locationKey(location)) {
      if (workspace.markAvailable()) {
        this.bumpRevision();
      }
      return;
    }
    workspace.relocate(location);
    this.bumpRevision();
  }

  /**
   * The folder of Workspace `id`, which was being opened, is `location`:
   * answers with the Workspace that has it, which is that one, unless another
   * row has the folder already (it was asked for by another of its names).
   * Then what was put in the new row goes to that one, and the new one goes.
   */
  workspaceOpened(id: WorkspaceId, location: WorkspaceLocation): WorkspaceId {
    const row = this.requireWorkspace(id);
    const key = locationKey(location);
    const there = this.workspaceList.find(
      (one) => one !== row && one.key === key,
    );
    if (there === undefined) {
      row.relocate(location);
      this.bumpRevision();
      return id;
    }
    if (!isWorkspaceAvailable(there.state)) there.relocate(location);
    if (row.pinned) there.setPinned(true);
    const { context } = this.selectionValue;
    const selected = this.selectedWorkspaceId() === id;
    this.forgetLayout(id);
    this.workspaceList.splice(this.workspaceList.indexOf(row), 1);
    for (const agent of row.agents) {
      agent.moveTo(there.id, this.freeOrdinal(there.id, agent.profile));
      there.restoreAgent(agent);
    }
    if (selected)
      this.selectContext(
        context.kind === "agent"
          ? context
          : { kind: "workspace", workspaceId: there.id },
      );
    this.bumpRevision();
    return there.id;
  }

  /** Workspace `id` could not be opened: its row stays, saying why. */
  workspaceOpeningFailed(id: WorkspaceId, detail: string): void {
    if (this.requireWorkspace(id).openingFailed(detail)) {
      this.bumpRevision();
    }
  }

  /** Workspace `id` is being opened, again when it could not be, at `step`. */
  workspaceOpeningAt(id: WorkspaceId, step?: WorktreeStep): void {
    if (this.requireWorkspace(id).openingAt(step)) {
      this.bumpRevision();
    }
  }

  markWorkspaceUnavailable(id: WorkspaceId, reason: DiagnosticCode): void {
    if (this.requireWorkspace(id).markUnavailable(reason)) {
      this.bumpRevision();
    }
  }

  beginWorkspaceClose(id: WorkspaceId): void {
    if (this.requireWorkspace(id).beginClose()) {
      this.bumpRevision();
    }
  }

  /** An operation on this Agent was refused. It shows in the Agent's own pane. */
  markAgentFailed(id: AgentId, failure: AgentFailure): void {
    if (this.requireAgent(id).fail(failure)) {
      this.bumpRevision();
    }
  }

  markWorkspaceCloseFailed(id: WorkspaceId, why: CloseFailure): void {
    if (this.requireWorkspace(id).closeFailed(why)) {
      this.bumpRevision();
    }
  }

  beginAgentClose(id: AgentId): void {
    if (this.requireAgent(id).beginClose()) {
      this.bumpRevision();
    }
  }

  markAgentCloseFailed(id: AgentId, why: CloseFailure): void {
    if (this.requireAgent(id).closeFailed(why)) {
      this.bumpRevision();
    }
  }

  agent(id: AgentId): Agent | undefined {
    for (const workspace of this.workspaceList) {
      const agent = workspace.agent(id);
      if (agent) {
        return agent;
      }
    }
    return undefined;
  }

  private requireAgent(id: AgentId): Agent {
    const agent = this.agent(id);
    if (!agent) {
      fail(DomainErrorCode.UnknownAgent);
    }
    return agent;
  }

  private requireWorkspace(id: WorkspaceId): Workspace {
    const workspace = this.workspace(id);
    if (!workspace) {
      fail(DomainErrorCode.UnknownWorkspace);
    }
    return workspace;
  }

  /** Whether this context still names something. `selectContext`'s gate, asked. */
  private contextExists(context: NavigationContext): boolean {
    if (context.kind === "orchestrator") return true;
    if (context.kind === "workspace") {
      return this.workspace(context.workspaceId) !== undefined;
    }
    return this.agent(context.agentId) !== undefined;
  }

  private ensureContextExists(context: NavigationContext): void {
    if (this.contextExists(context)) return;
    fail(
      context.kind === "workspace"
        ? DomainErrorCode.UnknownWorkspace
        : DomainErrorCode.UnknownAgent,
    );
  }

  private findAgentPosition(id: AgentId): {
    workspaceIndex: number;
    agentIndex: number;
  } {
    for (const [workspaceIndex, workspace] of this.workspaceList.entries()) {
      const agentIndex = workspace.agents.findIndex((agent) => agent.id === id);
      if (agentIndex >= 0) {
        return { workspaceIndex, agentIndex };
      }
    }
    return fail(DomainErrorCode.UnknownAgent);
  }

  private bumpRevision(): void {
    this.revision += 1;
  }

  /** Write the selection into the history, if it moved. */
  private recordSelection(): boolean {
    const next = this.place(this.selectionValue);
    const cursor = this.history.current;
    // The first tab laid out in a Workspace recorded with nothing in it
    // is that Workspace on screen (`samePlace`) and still an entry of its
    // own: once its panes are gone the Workspace with nothing laid out is
    // a place to come back to again, and it is the earlier entry.
    if (
      cursor.pane === undefined &&
      next.pane !== undefined &&
      this.samePlace(cursor, next)
    ) {
      this.history.add(next);
      return true;
    }
    return this.history.visit(next, false);
  }

  private workspaceSnapshots(): WorkspaceSnapshot[] {
    const labels = this.labels();
    return this.workspaceList.map((workspace) => ({
      ...said(workspace, SHOWN_OF_WORKSPACE),
      label: labels.get(workspace.id)!,
      lastAgentId: this.lastAgentIn(workspace.id),
      terminals: workspace.terminals.activity,
      ...laidOut(
        this.terminalLayout(workspace.id),
        this.terminalEnded(workspace.id),
      ),
      terminalLabels: this.paneLabelsIn(workspace),
      pageLooks: this.pageLooksValue.get(workspace.id) ?? NO_LOOKS,
      touches: this.touchesValue.get(workspace.id) ?? NO_TOUCHES,
      agents: workspace.agents.map((agent) => ({
        ...said(agent, SHOWN_OF_AGENT),
        ...said(agent.reading, SHOWN_OF_READING),
        ...this.parentIn(agent),
      })),
    }));
  }

  /**
   * Every Workspace's label, by id, in one pass: the shortest that tells it
   * apart — the folder name, and only as much of the path above it as the
   * collision needs.
   *
   * Scratch is called Scratch, and this is the one place that says so: the
   * Sidebar's entry 0, the window title and the pickers all read the label
   * (`Cmd+Q F`'s finds a Sidebar entry by it, beside its folder's name).
   * It is called that only while it is today's folder — the same Workspace
   * after midnight is labelled by its folder like any other row. It takes no
   * part in the collisions either way, since nothing else is called Scratch.
   * The Orchestrator row's Workspace is called Orchestrator by the same rule
   * (`orchestratorWorkspaceId`), while it is that.
   */
  private labels(
    orchestrator: WorkspaceId | undefined = this.orchestratorWorkspaceId,
  ): ReadonlyMap<WorkspaceId, string> {
    const out = new Map<WorkspaceId, string>();
    // One pass: the rows grouped by folder name; only a group of two or
    // more needs the path above it, and only among themselves.
    const byBasename = new Map<string, Workspace[]>();
    for (const workspace of this.workspaceList) {
      if (workspace.id === this.scratchId) out.set(workspace.id, SCRATCH_NAME);
      else if (workspace.id === orchestrator)
        out.set(workspace.id, ORCHESTRATOR_NAME);
      else {
        const basename = baseName(workspace.root);
        const group = byBasename.get(basename);
        if (group === undefined) byBasename.set(basename, [workspace]);
        else group.push(workspace);
      }
    }
    for (const [basename, collisions] of byBasename) {
      if (collisions.length === 1) {
        out.set(collisions[0]!.id, basename);
        continue;
      }
      const parentsOf = new Map(
        collisions.map((one) => [one.id, rootParentComponents(one.root)]),
      );
      for (const workspace of collisions)
        out.set(
          workspace.id,
          collisionLabel(workspace, basename, collisions, parentsOf),
        );
    }
    return out;
  }
}

/**
 * `workspace`'s label among the Workspaces sharing its folder name: as much
 * of the path above it as tells it apart, else its place spelled out.
 */
function collisionLabel(
  workspace: Workspace,
  basename: string,
  collisions: readonly Workspace[],
  parentsOf: ReadonlyMap<WorkspaceId, readonly string[]>,
): string {
  const parents = parentsOf.get(workspace.id)!;
  for (let depth = 1; depth <= parents.length; depth += 1) {
    const suffix = parents.slice(0, depth).join("/");
    const matching = collisions.filter((candidate) => {
      const candidateParents = parentsOf.get(candidate.id)!;
      return (
        candidateParents.length >= depth &&
        candidateParents.slice(0, depth).join("/") === suffix
      );
    }).length;
    if (matching === 1) {
      return `${basename} — ${parents.slice(0, depth).reverse().join("/")}`;
    }
  }
  // The last resort has to be *unique*, and a path stopped being unique when
  // a folder could be on another machine: `/src/api` on two hosts collides
  // through every depth above and arrives here twice. The place, spelled out,
  // is the thing that differs.
  return `${basename} — ${locationLabel(workspace.location)}`;
}

/** Where a launch in `workspace` begins: its machine reached, if that is another one. */
function firstLaunchStep(workspace: Workspace): AgentLaunchStep {
  return workspace.location.kind === "ssh" ? "connecting" : "starting";
}

/** The pane an Agent is given. */
function agentPane(id: AgentId): PageRef {
  return { id: agentPaneId(id), of: "agent", page: id };
}

/** What a Workspace's snapshot says of its layout: it, or why there is none. */
function laidOut(
  layout: WorkspaceLayout | undefined,
  ended: string | undefined,
): Pick<WorkspaceSnapshot, "terminalLayout" | "terminalEnded"> {
  if (layout !== undefined) return { terminalLayout: layout };
  return ended === undefined ? {} : { terminalEnded: ended };
}
