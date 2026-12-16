/**
 * The revision-numbered application model and its immutable projection.
 *
 * A port of `crates/devhub-app-core/src/snapshot.rs`. `AppModel` owns the
 * Workspaces, their Agents, the selection and the sidebar; `snapshot()` is the
 * only way anything else reads them. Every mutation that changes anything bumps
 * the revision, which is what lets the App Shell drop a projection it has
 * already seen.
 */

import {
  focus as focusPane,
  leaves,
  lockedAt,
  lockedPair,
  putInNewTab,
  remove as removePlace,
  paneIdsOf,
  pageOf,
  pageTouchKey,
  withoutLocked,
  type PageKind,
  type WorkspaceLayout,
} from "./layoutTree.js";
import { mintPageId } from "./paneCommands.js";
import type { IntentFocus, NavigationReason, TogglePlace } from "./intents.js";
import {
  Agent,
  AgentProfile,
  type AgentPresentation,
  AVAILABLE,
  DomainError,
  DomainErrorCode,
  isWorkspaceAvailable,
  locationKey,
  locationLabel,
  rootBasename,
  rootParentComponents,
  sameContext,
  Workspace,
  type AgentControlState,
  type AgentFailure,
  type AgentLimitStop,
  type AgentStop,
  type AgentId,
  type AgentInjection,
  type AgentProfileId,
  type AgentReconciliation,
  type AgentRestoreRecord,
  type AgentStatus,
  type CloseStep,
  type ContainerAttachment,
  type WorkspaceClose,
  type CloseInspection,
  type DiagnosticCode,
  type DisplayPath,
  type NavigationContext,
  type RepositoryId,
  type Repository,
  type RuntimeHealth,
  type SurfaceLayout,
  type UnreadReason,
  type WorkspaceId,
  type WorkspaceLocation,
  type WorkspaceRoot,
  type WorkspaceState,
  AGENT_PRESENTATIONS,
} from "./domain.js";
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
import { ORCHESTRATOR_NAME, SCRATCH_NAME } from "../ipc/windowTitles.js";
import {
  promptCacheWrittenAt,
  type PermissionAsk,
  type PromptCache,
  type TurnOutcome,
  type QuestionAsk,
  type SessionRuns,
} from "./conversation.js";
import type {
  TerminalActivity,
  WorkspaceTerminalObservation,
} from "./terminalActivity.js";
import { tabOrder, tabPosition } from "../ipc/appShell.js";
import {
  NavigationHistory,
  type NavigationDirection,
} from "./navigationHistory.js";
import {
  GRAPH_VIEW,
  placeView,
  parentView,
  sameOrchestratorView,
  samePage,
  type OrchestratorView,
} from "./orchestratorView.js";

export const APP_SNAPSHOT_SCHEMA_VERSION = 1;
export const SIDEBAR_MIN_WIDTH = 200;
export const SIDEBAR_MAX_WIDTH = 400;
export const SIDEBAR_DEFAULT_WIDTH = 248;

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

export interface AgentSnapshot {
  readonly id: AgentId;
  readonly workspaceId: WorkspaceId;
  readonly profile: AgentProfile;
  /** How it was launched to be shown. See `AgentPresentation`. */
  readonly presentation: AgentPresentation;
  readonly profileId: AgentProfileId;
  readonly profileKind: AgentProfile["kind"];
  readonly profileDisplayName: string;
  readonly displayName: string;
  /**
   * Whether a person gave it `displayName`, rather than DevHub. A name somebody
   * gave an Agent is what tells it apart, so it leads its row; a label DevHub
   * made up does not. See `Agent.named`.
   */
  readonly named: boolean;
  /** Its own key/value pairs (`agentMeta.ts`). */
  readonly meta: Readonly<Record<string, string>>;
  /** Under the orchestrator's management (`Agent.managed`). */
  readonly managed: boolean;
  readonly ordinal: number;
  readonly status: AgentStatus;
  readonly runtimeHealth: RuntimeHealth;
  readonly controlState: AgentControlState;
  /**
   * Why this Agent is owed a look, or nothing if it has been read.
   *
   * The reason is the status it went into while nobody was watching, so the
   * Sidebar's dot can be drawn in that status's own colour.
   */
  readonly unread: UnreadReason | undefined;
  /** What the Agent says it is doing, or nothing if it has not said. */
  readonly activity: string | undefined;
  /** Its prompt cache, for a GUI Claude Agent that has reported one. */
  readonly promptCache: PromptCache | undefined;
  /** The turn running is upkeep, not work (`isMaintenanceTurn`). */
  readonly maintenance?: boolean;
  /** The turn running answers the group chat (`isGroupTurn`). */
  readonly groupTurn?: true;
  /** Its idle CLI is stopped (`ConversationReading.asleep`); GUI only. */
  readonly asleep?: true;
  /** Which context a message sent now lands in (`contextKey`); GUI only. */
  readonly contextKey?: string;
  readonly injection: AgentInjection;
  /** The actions ticked as automatic for it. */
  readonly automaticActions: readonly string[];
  /** The refusal this Agent's pane is still showing, or nothing. */
  readonly failure: AgentFailure | undefined;
}

export interface WorkspaceSnapshot {
  readonly id: WorkspaceId;
  readonly label: string;
  /** Where the folder is, machine included. See `WorkspaceLocation`. */
  readonly location: WorkspaceLocation;
  /** The folder's path, whichever machine it is on. `location.path`. */
  readonly root: WorkspaceRoot;
  readonly selectedPath: DisplayPath;
  /** What makes this Workspace this one. See `locationKey`. */
  readonly key: string;
  readonly repositoryId: RepositoryId | undefined;
  readonly state: WorkspaceState;
  /** What its close has to say. See `WorkspaceClose`. */
  readonly close: WorkspaceClose;
  readonly agents: readonly AgentSnapshot[];
  readonly canCreateAgent: boolean;
  /** The Agent last selected here, if it is still running. */
  readonly lastAgentId: AgentId | undefined;
  /** What its own terminals are doing. See `terminalActivity.ts`. */
  readonly terminals: TerminalActivity;
  /** Whether the orchestrator manages it. See `Workspace.managed`. */
  readonly managed: boolean;
  /** Whether the person opened it. See `Workspace.pinned`. */
  readonly pinned: boolean;
  /** The container attached as its toolchain. See `Workspace.container`. */
  readonly container?: ContainerAttachment;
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
  /** The pages its Agents are acting on in their turns. See `AppModel.touchPage`. */
  readonly touches: PageTouches;
}

/**
 * The pages an Agent is acting on, by `pageTouchKey`: its id. An Agent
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

/**
 * Whether the app has an editor host to draw against.
 *
 * In the Tauri app this tracked a VS Code Server that had to be started and
 * could refuse to. The workbench is a native view here, so `ready` is the
 * normal state — the type is kept because the App Shell renders all three and
 * a future host failure has to have somewhere to land.
 */
export type EditorHostState =
  | { readonly kind: "starting" }
  | { readonly kind: "ready" }
  | {
      readonly kind: "failed";
      readonly summary: string;
      readonly detail?: string;
    };

export interface AppSnapshot {
  readonly schemaVersion: number;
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
  /** What the content area holds for that selection. */
  readonly layout: SurfaceLayout;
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
   * Where each presentation's Smart Buttons were dragged to, if anywhere. See
   * `model/smartButtons.ts`.
   */
  readonly smartButtons: SmartButtonsPlacement;
  readonly editorHost: EditorHostState;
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
   * The Orchestrator pane as the model has it. `seq` moves only when the
   * model moved it (Back, Forward, a link), never for the pane's own word.
   */
  readonly orchestratorView: {
    readonly view: OrchestratorView;
    readonly seq: number;
    readonly arrived: "back" | "forward" | "open";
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
  readonly pane?: string;
  readonly tab?: readonly string[];
  readonly view?: OrchestratorView;
}

/** What a rolled-back close has to put back, exactly where it was. */
export interface WorkspaceCloseRollback {
  readonly workspace: Workspace;
  readonly index: number;
  readonly selectionBefore: NavigationSelection;
  readonly selectionAfter: NavigationSelection;
}

function sameEditorHost(
  left: EditorHostState,
  right: EditorHostState,
): boolean {
  if (left.kind !== right.kind) {
    return false;
  }
  if (left.kind === "failed" && right.kind === "failed") {
    return left.summary === right.summary && left.detail === right.detail;
  }
  return true;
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
  return MOVING.has(previous) && YOUR_TURN.has(next);
}

/** Statuses in which an Agent gets somewhere without the person. */
const MOVING: ReadonlySet<AgentStatus> = new Set(["working", "background"]);

/** Statuses in which nothing moves until the person acts. */
const YOUR_TURN: ReadonlySet<AgentStatus> = new Set([
  "idle",
  "waiting",
  "error",
]);

/** One Agent as `AppModel.agentRoster` reads it. */
export interface RosterAgent {
  readonly id: AgentId;
  /** Its label among its Workspace's agents (the snapshot's). */
  readonly name: string;
  /** Its own name (`Agent.displayName`), as a task's record keeps it. */
  readonly displayName: string;
  readonly named: boolean;
  readonly profile: Agent["profile"];
  readonly workspaceId: WorkspaceId;
  readonly workspaceLabel: string;
  /** Its Workspace's folder, machine included. */
  readonly location: WorkspaceLocation;
  readonly status: AgentStatus;
  readonly stopping: boolean;
  readonly presentation: AgentPresentation;
  /** Under the orchestrator's management. */
  readonly managed: boolean;
  /** Its profile's CLI. */
  readonly kind: string;
  /** Messages waiting to be typed into it. */
  readonly queued: number;
  /** Its conversation's `written`, read with its status (`AgentInjection.written`); GUI only. */
  readonly written?: number;
  /** Since when DevHub's words have waited for it (`AgentInjection.silentSince`). */
  readonly silentSince?: number;
  /** DevHub's words written to it and not yet taken (`AgentInjection.inFlight`). */
  readonly inFlight?: true;
  /**
   * When a response of its main conversation last wrote or read its prompt
   * cache (`promptCacheWrittenAt`); absent while none has (a CLI that
   * reports no cache never does).
   */
  readonly cacheWrittenAt?: number;
  readonly maintenance: boolean;
  readonly contextKey?: string;
  /** The model and effort its session runs on (`sessionRuns`); GUI only. */
  readonly runs?: SessionRuns;
  /** The permission prompt it waits on (`permissionAsk`); GUI only. */
  readonly permission?: PermissionAsk;
  /** The question it asks through its CLI's question tool; GUI only. */
  readonly question?: QuestionAsk;
  /** The usage limit its conversation stands stopped at; GUI only. */
  readonly limitStop?: AgentLimitStop;
  /** The failure its conversation stands stopped by (`AgentStop`); GUI only. */
  readonly stop?: AgentStop;
  /** How its conversation's last turn ended (`lastTurnOutcome`); GUI only. */
  readonly lastTurn?: TurnOutcome;
}

/** No terminal on screen (`AppModel.terminalsOnScreen`). */
const NO_LABELS: Readonly<Record<string, string>> = Object.freeze({});
const NO_TOUCHES: PageTouches = Object.freeze({});

/**
 * The statuses an Agent's turn ends in: the prompt is the person's again
 * (`idle`), its turn is over with work of its own still going
 * (`background`), or it failed. `waiting` is inside a turn: it asked the
 * person and goes on with the answer.
 */
const TURN_ENDS: ReadonlySet<AgentStatus> = new Set<AgentStatus>([
  "idle",
  "background",
  "error",
]);
const NOTHING_ON_SCREEN: ReadonlySet<string> = new Set();

export class AppModel {
  private readonly workspaceList: Workspace[] = [];
  private readonly repositoryMap = new Map<RepositoryId, Repository>();
  private readonly nextAgentOrdinals = new Map<string, number>();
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
   * The Agent last selected in each workspace, by workspace id.
   *
   * What `toggle_workspace_agent` (`Cmd+Q Cmd+J`) comes back to. It is per
   * workspace because that is the question being asked — "the Agent I was in,
   * *here*" — and one global "last Agent" would send the chord to another
   * folder the first time you changed workspace.
   *
   * Recorded by `selectContext` and by nothing else, so an Agent the model
   * selected on its own (the successor to one that exited) does not become
   * somewhere you asked to be. An entry whose Agent has gone is dropped when it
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
   */
  private orchestratorRootValue: string | undefined;
  /**
   * The Keep awake switch. Not persisted: every launch starts with it off,
   * so a Mac never stays awake because of a switch flipped in an earlier
   * session and forgotten.
   */
  private keepAwakeValue = false;
  /**
   * Each Workspace's terminal layout (`layoutTree.ts`): its tabs and the
   * panes in them. Absent: it has no terminal yet, or its last pane closed.
   */
  private readonly terminalLayoutsValue = new Map<
    WorkspaceId,
    WorkspaceLayout
  >();
  /** Why a Workspace's terminal is gone, while it has none (`terminalEnded`). */
  private readonly terminalEndedValue = new Map<WorkspaceId, string>();
  /** The pages Agents act on in their turns (`touches`), not persisted. */
  private readonly touchesValue = new Map<WorkspaceId, PageTouches>();
  /** What each terminal pane is called (`terminalLabels`), not persisted. */
  private readonly terminalLabelsValue = new Map<
    WorkspaceId,
    Readonly<Record<string, string>>
  >();
  private terminalZoomPercentValue = TERMINAL_ZOOM_NONE;
  private smartButtonsValue: SmartButtonsPlacement = {};
  private editorHost: EditorHostState = { kind: "starting" };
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
  private orchestratorViewSeq = 0;
  private orchestratorViewArrived: "back" | "forward" | "open" = "open";
  /** Whether a view still names something (an escalation still on the board). */
  private orchestratorViewExists: (view: OrchestratorView) => boolean = () =>
    true;

  constructor(scratch: Workspace) {
    this.workspaceList.push(scratch);
    this.scratchId = scratch.id;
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
        : this.workspaceList.find(
            (workspace) =>
              workspace.location.kind === "local" && workspace.root === root,
          )?.id);
    return id === this.scratchId ? undefined : id;
  }

  /** The orchestrator's folder as main last said it (`setOrchestratorRoot`). */
  get orchestratorRoot(): string | undefined {
    return this.orchestratorRootValue;
  }

  /** Main's answer to where the orchestrator's folder is (undefined: none). */
  setOrchestratorRoot(root: string | undefined): void {
    if (root === this.orchestratorRootValue) return;
    this.orchestratorRootValue = root;
    this.bumpRevision();
  }

  /** Assign (or, with undefined, release) the Orchestrator row's agent. */
  setOrchestratorAgent(id: AgentId | undefined): void {
    if (id !== undefined && this.agent(id) === undefined)
      fail(DomainErrorCode.UnknownAgent);
    if (id === this.orchestratorAgentValue) return;
    const before = this.orchestratorAgentValue;
    this.orchestratorAgentValue = id;
    // Shown on its own row, the orchestrator agent has no place in a tree;
    // the one it was before is taken in by its Workspace's.
    if (id !== undefined) this.unplaceAgent(id);
    // The locked tab first: the leader's pane no longer shows the one
    // released, so its Workspace's tree takes it in as a pane of its own.
    this.keepOrchestratorTab();
    const was = before === undefined ? undefined : this.agent(before);
    if (was !== undefined) this.placeAgent(was.workspaceId, was.id, false);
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
    // Yesterday's Scratch stays in the Sidebar as an ordinary row.
    this.workspaceList
      .find((one) => one.id === this.scratchId)
      ?.setPinned(true);
    this.scratchId = id;
    this.bumpRevision();
    return true;
  }

  snapshot(): AppSnapshot {
    return {
      schemaVersion: APP_SNAPSHOT_SCHEMA_VERSION,
      revision: this.revision,
      selection: this.selectionValue,
      scratchWorkspaceId: this.scratchId,
      orchestratorAgentId: this.orchestratorAgentId,
      orchestratorWorkspaceId: this.orchestratorWorkspaceId,
      layout: this.resolveLayout(this.selectionValue),
      workspaces: this.workspaceSnapshots(),
      sidebar: {
        width: this.sidebarWidthValue,
        collapsed: this.sidebarCollapsedValue,
      },
      workspaceOrder: this.workspaceOrderValue,
      keepAwake: this.keepAwakeValue,
      terminalZoomPercent: this.terminalZoomPercentValue,
      smartButtons: this.smartButtonsValue,
      editorHost: this.editorHost,
      history: {
        canGoBack: this.canNavigate("back"),
        canGoForward: this.canNavigate("forward"),
      },
      ...(this.samePlace(this.history.current, this.place())
        ? { historyEntry: this.history.currentId }
        : {}),
      orchestratorView: {
        view: this.orchestratorViewValue,
        seq: this.orchestratorViewSeq,
        arrived: this.orchestratorViewArrived,
      },
    };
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
      workspaceId === undefined
        ? undefined
        : this.terminalLayoutsValue.get(workspaceId);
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
   * (a tab is the panes in it: it has no name of its own). An entry
   * recorded while nothing was laid out is the tab selecting it shows
   * now: its Agent's, else the one on screen in its Workspace.
   * Undefined: the tab is gone, every pane of it closed, or nothing is
   * laid out there.
   */
  private tabOf(
    entry: NavigationPlace,
  ): { readonly workspaceId: WorkspaceId; readonly index: number } | undefined {
    const context = entry.selection.context;
    const workspaceId = this.treeOf(context);
    const layout =
      workspaceId === undefined
        ? undefined
        : this.terminalLayoutsValue.get(workspaceId);
    if (workspaceId === undefined || layout === undefined) return undefined;
    if (entry.pane === undefined) {
      const own =
        context.kind === "agent"
          ? leaves(layout).find(
              (one) => one.of === "agent" && pageOf(one) === context.agentId,
            )?.id
          : undefined;
      const index =
        own === undefined
          ? -1
          : layout.tabs.findIndex((tab) => paneIdsOf(tab.root).includes(own));
      return { workspaceId, index: index >= 0 ? index : layout.active };
    }
    for (const pane of [entry.pane, ...(entry.tab ?? [])]) {
      const index = layout.tabs.findIndex((tab) =>
        paneIdsOf(tab.root).includes(pane),
      );
      if (index >= 0) return { workspaceId, index };
    }
    return undefined;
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
   * An entry is there to go back to while its selection is, and its tab
   * of the tree — a closed tab is passed over as a closed Agent is.
   */
  private placeExists = (entry: NavigationPlace): boolean =>
    this.contextExists(entry.selection.context) &&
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
   *
   * `drawn` is the pane saying it already shows it: `seq` stays, so the pane
   * is never told to draw what it drew. Everyone else (a link from the
   * conversation, Back) moves `seq`, and the pane follows it.
   */
  showOrchestratorView(
    view: OrchestratorView,
    reason?: NavigationReason,
    drawn = false,
  ): void {
    // A popover is the entry's state, not a place (`placeView`): opening,
    // moving or closing one on the diagram writes the entry on screen
    // (`NavigationHistory.keep`), so nothing is cut off and Back to it
    // later brings it back open. A `devhub:` link to a task's node from
    // elsewhere still selects the row and records it, with the popover open
    // over it.
    const moved = !sameOrchestratorView(this.orchestratorViewValue, view);
    this.orchestratorViewValue = view;
    if (moved && !drawn) {
      this.orchestratorViewSeq += 1;
      this.orchestratorViewArrived = "open";
    }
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
   * An escalation's own way back to the board — its ‹, Esc, an answer sent.
   *
   * It means "up to the page under". When Back leads to exactly that page
   * (the escalation was opened from this board) it *is* Back, so Forward
   * opens it again and the history holds no board twice. Otherwise — the
   * escalation came from a link in an Agent's conversation, or was where the
   * pane was left — it is a navigation to the board, recorded, so Back from
   * the board returns to the escalation and Back again to the Agent.
   */
  leaveOrchestratorView(drawn = false): void {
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
      this.showOrchestratorView(parent, undefined, drawn);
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
      this.navigateHistory("back", drawn);
      return;
    }
    this.showOrchestratorView(parent, "explicit", drawn);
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
  navigateHistory(direction: NavigationDirection, drawn = false): boolean {
    // Back with a popover open over the diagram closes it, and nothing else
    // moves — as a lightbox is closed (`closeLightboxInstead`): it is not a
    // place, so the cursor stays where it is, and its entry is left without
    // it.
    if (direction === "back" && this.popoverOnScreen()) {
      this.orchestratorViewValue = GRAPH_VIEW;
      this.history.keep(this.place());
      if (!drawn) {
        this.orchestratorViewSeq += 1;
        this.orchestratorViewArrived = direction;
      }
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
      if (!drawn) {
        this.orchestratorViewSeq += 1;
        this.orchestratorViewArrived = direction;
      }
    }
    // The place that had the keys has them again — given them before the
    // selection moves, so the place the selection arrives at is the entry's.
    // The pane that had them if it is still in the tab, else the one the
    // tab gives them to.
    const at = found.pane === undefined ? undefined : this.tabOf(found);
    if (at !== undefined) {
      const layout = this.terminalLayoutsValue.get(at.workspaceId)!;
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

  setEditorHostState(state: EditorHostState): boolean {
    if (sameEditorHost(this.editorHost, state)) {
      return false;
    }
    this.editorHost = state;
    return true;
  }

  get editorHostState(): EditorHostState {
    return this.editorHost;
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
   * The Agent beside a Workspace's pages: what an extension's page
   * (`agents.beside`) and the review's send go to. The Agent with the keys
   * when it is this Workspace's; else the one of it last with the keys,
   * since the page that asks is itself what has the keys while the person
   * acts in it; else the Workspace's only Agent. An Agent in another
   * Workspace is never beside, and with several and none ever selected
   * there is no telling which is meant: none.
   */
  agentBeside(workspaceId: WorkspaceId): AgentId | undefined {
    const context = this.selectionValue.context;
    if (
      context.kind === "agent" &&
      this.workspaceForAgent(context.agentId)?.id === workspaceId
    )
      return context.agentId;
    const last = this.lastAgentIn(workspaceId);
    if (last !== undefined) return last;
    const agents = this.workspace(workspaceId)?.agents ?? [];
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

  get workspaces(): readonly Workspace[] {
    return this.workspaceList;
  }

  /**
   * Every Agent's name, Workspace label and run facts, read off the model
   * directly: what the orchestrator reads on every projection, without
   * building the whole snapshot (layout, history, every Workspace's
   * fields) for it. The names and labels are the snapshot's own.
   */
  agentRoster(): readonly RosterAgent[] {
    const labels = this.labels();
    return this.workspaceList.flatMap((workspace) => {
      const label = labels.get(workspace.id)!;
      return workspace.agents.map((agent) => ({
        id: agent.id,
        name: agentLabelFor(agent, workspace.agents),
        displayName: agent.displayName,
        named: agent.named,
        profile: agent.profile,
        workspaceId: workspace.id,
        workspaceLabel: label,
        location: workspace.location,
        status: agent.status,
        stopping: agent.controlState.kind !== "running",
        presentation: agent.presentation,
        managed: agent.managed === true,
        kind: agent.profile.kind,
        queued: agent.injection.queued,
        ...(agent.injection.written === undefined
          ? {}
          : { written: agent.injection.written }),
        ...(agent.injection.silentSince === undefined
          ? {}
          : { silentSince: agent.injection.silentSince }),
        ...(agent.injection.inFlight === true ? { inFlight: true } : {}),
        ...cacheWrittenAtOf(agent.promptCache),
        maintenance: agent.maintenance,
        ...(agent.contextKey === undefined
          ? {}
          : { contextKey: agent.contextKey }),
        ...(agent.runs === undefined ? {} : { runs: agent.runs }),
        ...(agent.permission === undefined
          ? {}
          : { permission: agent.permission }),
        ...(agent.question === undefined ? {} : { question: agent.question }),
        ...(agent.limitStop === undefined
          ? {}
          : { limitStop: agent.limitStop }),
        ...(agent.stop === undefined ? {} : { stop: agent.stop }),
        ...(agent.lastTurn === undefined ? {} : { lastTurn: agent.lastTurn }),
      }));
    });
  }

  restoreSidebar(width: number, collapsed: boolean): boolean {
    if (width < SIDEBAR_MIN_WIDTH || width > SIDEBAR_MAX_WIDTH) {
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

  /** Restoring is setting, minus the revision bump on an unchanged value. */
  restoreWorkspaceOrder(order: readonly WorkspaceId[]): boolean {
    return this.setWorkspaceOrder(order);
  }

  /**
   * Put a workspace's Agents in the order a person arranged them.
   *
   * Straight through to the Workspace, because for Agents the list *is* the
   * order and there is nothing else to keep in step with it. Unknown workspace
   * or an order that does not name exactly the Agents it has is a failure and
   * not a silent partial rearrangement: both mean the caller was working from a
   * list that no longer exists, and guessing which half of it still holds would
   * put Agents somewhere nobody asked for.
   */
  setAgentOrder(workspaceId: WorkspaceId, order: readonly AgentId[]): boolean {
    const workspace = this.workspace(workspaceId);
    if (!workspace) {
      fail(DomainErrorCode.UnknownWorkspace);
    }
    const before = workspace.agents.map((agent) => agent.id);
    if (
      before.length === order.length &&
      before.every((id, at) => id === order[at])
    ) {
      return false;
    }
    workspace.reorderAgents(order);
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
    if (width < SIDEBAR_MIN_WIDTH || width > SIDEBAR_MAX_WIDTH) {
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
   * Put one presentation's Smart Buttons where they were dragged — anchored
   * or free — or back in their default spot (`spot` absent). A spot out of
   * range is a bug in the caller — the page clamps a drag to the pane before
   * it drops it.
   */
  placeSmartButtons(
    presentation: AgentPresentation,
    spot: SmartButtonsSpot | undefined,
  ): boolean {
    if (spot !== undefined && !isSmartButtonsSpot(spot)) {
      fail(DomainErrorCode.InvalidSmartButtonsOffset);
    }
    if (sameSpot(this.smartButtonsValue[presentation], spot)) return false;
    const { [presentation]: _dropped, ...others } = this.smartButtonsValue;
    this.smartButtonsValue =
      spot === undefined
        ? others
        : { ...others, [presentation]: copySpot(spot) };
    this.bumpRevision();
    return true;
  }

  /** Restoring is placing each, minus the revision bump on an unchanged value. */
  restoreSmartButtons(placement: SmartButtonsPlacement): void {
    for (const presentation of AGENT_PRESENTATIONS) {
      this.placeSmartButtons(presentation, placement[presentation]);
    }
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

  private setTerminalZoomPercent(percent: number): boolean {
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

  /** Restoring is setting, minus the revision bump on an unchanged value. */
  restoreTerminalZoom(percent: number): boolean {
    return this.setTerminalZoomPercent(percent);
  }

  registerRepository(repository: Repository): void {
    const existing = this.repositoryMap.get(repository.id);
    if (existing) {
      if (existing.equals(repository)) {
        return;
      }
      fail(DomainErrorCode.RepositoryIdentityConflict);
    }
    for (const candidate of this.repositoryMap.values()) {
      if (
        repository.aliases.some((remote) => candidate.matchesRemote(remote))
      ) {
        fail(DomainErrorCode.RepositoryRemoteConflict);
      }
    }
    this.repositoryMap.set(repository.id, repository);
  }

  repository(id: RepositoryId): Repository | undefined {
    return this.repositoryMap.get(id);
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
    if (
      workspace.repositoryId !== undefined &&
      !this.repositoryMap.has(workspace.repositoryId)
    ) {
      fail(DomainErrorCode.UnknownRepository);
    }
    this.workspaceList.push(workspace);
    this.bumpRevision();
  }

  associateRepository(
    id: WorkspaceId,
    repository: RepositoryId | undefined,
  ): void {
    if (repository !== undefined && !this.repositoryMap.has(repository)) {
      fail(DomainErrorCode.UnknownRepository);
    }
    const workspace = this.workspace(id);
    if (!workspace) {
      fail(DomainErrorCode.UnknownWorkspace);
    }
    if (workspace.setRepositoryId(repository)) {
      this.bumpRevision();
    }
  }

  /**
   * Add an Agent at a pane of its own in its Workspace's tree, and select
   * it. How the Agent itself is shown, `agentPresentation`, is the
   * launch's and has no default here — the launch has already decided it.
   */
  addAgent(
    owner: WorkspaceId,
    id: AgentId,
    profile: AgentProfile,
    agentPresentation: AgentPresentation,
    focus?: IntentFocus,
    /** The name it is started with, as a person's (`Agent.named`). */
    name?: string,
    /** Its pane is being made in the tree by whoever asked (`create_agent`'s `placed`). */
    placed = false,
  ): void {
    if (this.agent(id)) {
      fail(DomainErrorCode.DuplicateAgent);
    }
    const key = ordinalKey(owner, profile.id);
    const ordinal = this.nextAgentOrdinals.get(key) ?? 1;
    if (ordinal === Number.MAX_SAFE_INTEGER) {
      fail(DomainErrorCode.OrdinalExhausted);
    }
    const workspace = this.workspace(owner);
    if (!workspace) {
      fail(DomainErrorCode.UnknownWorkspace);
    }
    const agent = Agent.create(id, owner, profile, ordinal, agentPresentation);
    if (name !== undefined) agent.rename(name);
    workspace.addAgent(agent);
    this.nextAgentOrdinals.set(key, ordinal + 1);
    if (!placed) this.placeAgent(owner, id, focus !== "none");
    // A new Agent is somewhere the person went on purpose — unless it was
    // started from the command line (`IntentFocus`), which goes nowhere.
    if (focus !== "none") {
      this.selectionValue = { context: { kind: "agent", agentId: id } };
      this.lastAgentByWorkspace.set(owner, id);
      this.recordSelection();
    }
    this.bumpRevision();
  }

  /** The label Agent `id` is shown by (`agentLabelFor`), as the snapshot says it. */
  agentLabel(id: AgentId): string {
    const agent = this.requireAgent(id);
    const workspace = this.workspaceForAgent(id);
    if (!workspace) {
      fail(DomainErrorCode.UnknownWorkspace);
    }
    return agentLabelFor(agent, workspace.agents);
  }

  /**
   * The label an Agent of `profile` added to `owner` now would be shown by
   * (`agentLabelFor`): what its launch, which runs before it is added, calls
   * it — the trust question its start asks (`agent/folderTrust.ts`).
   */
  launchLabel(owner: WorkspaceId, profile: AgentProfile): string {
    const workspace = this.workspace(owner);
    if (!workspace) {
      fail(DomainErrorCode.UnknownWorkspace);
    }
    const ordinal =
      this.nextAgentOrdinals.get(ordinalKey(owner, profile.id)) ?? 1;
    const unnamedSiblings = workspace.agents.filter(
      (candidate) =>
        candidate.temporaryName === undefined &&
        candidate.profile.id === profile.id,
    );
    return unnamedSiblings.length === 0
      ? profile.displayName
      : `${profile.displayName} ${String(ordinal)}`;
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
    if (agent.ordinal === Number.MAX_SAFE_INTEGER) {
      fail(DomainErrorCode.OrdinalExhausted);
    }
    const key = ordinalKey(record.workspaceId, agent.profile.id);
    workspace.restoreAgent(agent);
    const next = agent.ordinal + 1;
    this.nextAgentOrdinals.set(
      key,
      Math.max(this.nextAgentOrdinals.get(key) ?? next, next),
    );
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

  renameAgent(id: AgentId, displayName: string): void {
    const agent = this.requireAgent(id);
    if (agent.rename(displayName)) {
      this.bumpRevision();
    }
  }

  /**
   * Agent `id` runs from `profile` from now on (a switch of profile, done
   * by its restart: `Coordinator`'s `restart_agent` with a profile). Another
   * profile numbers it as the next of that profile in its Workspace, as an
   * Agent started from it would be; the same profile (its arguments read
   * again) keeps its number.
   */
  switchAgentProfile(id: AgentId, profile: AgentProfile): void {
    const agent = this.requireAgent(id);
    if (agent.profile.id === profile.id) {
      agent.switchProfile(profile, agent.ordinal);
      this.bumpRevision();
      return;
    }
    const key = ordinalKey(agent.workspaceId, profile.id);
    const ordinal = this.nextAgentOrdinals.get(key) ?? 1;
    if (ordinal === Number.MAX_SAFE_INTEGER) {
      fail(DomainErrorCode.OrdinalExhausted);
    }
    agent.switchProfile(profile, ordinal);
    this.nextAgentOrdinals.set(key, ordinal + 1);
    this.bumpRevision();
  }

  resetAgentName(id: AgentId): void {
    if (this.requireAgent(id).resetName()) {
      this.bumpRevision();
    }
  }

  /** One of an Agent's own pairs set, or removed with no value. */
  setAgentMeta(id: AgentId, key: string, value: string | undefined): void {
    if (this.requireAgent(id).setMeta(key, value)) {
      this.bumpRevision();
    }
  }

  /**
   * Put an Agent under the orchestrator's management, or take it out.
   *
   * Managed is one flag, said of Agents and Workspaces alike: an Agent put
   * under management puts its Workspace there too (`Workspace.managed`), so
   * the Workspace stays under the Orchestrator row when that Agent has gone.
   * Only DevHub takes an Agent out (a terminal kept managed from before,
   * `releaseTerminalAgents`), and leaves its Workspace as it is. Scratch is
   * a row of its own and is never marked.
   */
  setAgentManaged(id: AgentId, managed: boolean): void {
    const agent = this.requireAgent(id);
    let changed = agent.setManaged(managed);
    if (managed && agent.workspaceId !== this.scratchId) {
      changed =
        this.requireWorkspace(agent.workspaceId).setManaged(true) || changed;
    }
    if (changed) this.bumpRevision();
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
    // before said so: `maintenance`) — ends owing nothing: the mark the
    // Agent had (kept in `state.json`) stays as it was.
    // So does a group turn: it is read in the group, whose tab says so
    // (`docs/group-chat.md`).
    const attention =
      wantsAttention(agent.status, status) &&
      !agent.maintenance &&
      !agent.groupTurn;
    // Reading the Agent is what retires its last refusal, and the only thing
    // that does. See `Agent.clearFailure`. A reading that itself says the
    // Agent is failing puts that failure in its pane instead.
    let changed =
      failure === undefined ? agent.clearFailure() : agent.fail(failure);
    const moved = agent.setStatus(status);
    if (moved) changed = true;
    // A turn that ended leaves what it touched: the status moving into one
    // that hands the prompt back (`TURN_ENDS`). Not a reading that says it
    // again, which would end a touch made before the reading caught up with
    // the turn.
    if (
      moved &&
      TURN_ENDS.has(status) &&
      this.untouch((agentId) => agentId === id)
    )
      changed = true;
    if (attention && !this.isAgentVisible(id) && agent.setUnread(status)) {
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
   * The Agents on screen while the window is in front: the orchestrator
   * agent on its row, and every Agent whose pane is on screen
   * (`placesOnScreen`).
   */
  private visibleAgentIds(): readonly AgentId[] {
    if (!this.windowFocusedValue) return [];
    const layout = this.resolveLayout(this.selectionValue);
    if (layout.kind === "orchestrator")
      return layout.agent?.kind === "agent" ? [layout.agent.agentId] : [];
    return this.workspaceList.flatMap((workspace) => {
      const tree = this.terminalLayoutsValue.get(workspace.id);
      const shown = this.placesOnScreen(workspace.id);
      return (tree === undefined ? [] : leaves(tree)).flatMap((pane) =>
        pane.of === "agent" && shown.has(pane.id)
          ? workspace.agents
              .filter((agent) => agent.id === pageOf(pane))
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
    const shown =
      this.selectedWorkspaceId() === workspaceId &&
      this.resolveLayout(this.selectionValue).kind === "editor";
    if (!shown) return NOTHING_ON_SCREEN;
    const layout = this.terminalLayoutsValue.get(workspaceId);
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

  /** What the Agent says it is doing, as of the round that read its pane. */
  setAgentInjection(id: AgentId, injection: AgentInjection): void {
    if (this.requireAgent(id).setInjection(injection)) {
      this.bumpRevision();
    }
  }

  setAgentActivity(id: AgentId, activity: string | undefined): void {
    if (this.requireAgent(id).setActivity(activity)) {
      this.bumpRevision();
    }
  }

  setAgentRuntimeHealth(id: AgentId, health: RuntimeHealth): void {
    if (this.requireAgent(id).setRuntimeHealth(health)) {
      this.bumpRevision();
    }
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
      if (exited.has(observation.agentId)) {
        continue;
      }
      this.setAgentStatus(
        observation.agentId,
        observation.status,
        observation.failure,
      );
      this.setAgentActivity(observation.agentId, observation.activity);
      if (
        this.requireAgent(observation.agentId).setPromptCache(
          observation.promptCache,
        )
      ) {
        this.bumpRevision();
      }
      if (
        this.requireAgent(observation.agentId).setMaintenance(
          observation.maintenance === true,
        )
      ) {
        this.bumpRevision();
      }
      if (
        this.requireAgent(observation.agentId).setGroupTurn(
          observation.groupTurn === true,
        )
      ) {
        this.bumpRevision();
      }
      if (
        this.requireAgent(observation.agentId).setAsleep(
          observation.asleep === true,
        )
      ) {
        this.bumpRevision();
      }
      // Read by main only (the orchestrator's deliveries): no revision.
      this.requireAgent(observation.agentId).setContextKey(
        observation.contextKey,
      );
      // The board names them on the Agent's pill: a change is news.
      if (this.requireAgent(observation.agentId).setRuns(observation.runs)) {
        this.bumpRevision();
      }
      // The orchestrator raises it on the board: a new prompt is news even
      // when the status stays `waiting`.
      if (
        this.requireAgent(observation.agentId).setPermission(
          observation.permission,
        )
      ) {
        this.bumpRevision();
      }
      if (
        this.requireAgent(observation.agentId).setQuestion(observation.question)
      ) {
        this.bumpRevision();
      }
      // Read by main only (the orchestrator's usage waits): no revision.
      this.requireAgent(observation.agentId).setLimitStop(
        observation.limitStop,
      );
      this.requireAgent(observation.agentId).setStop(observation.stop);
      this.requireAgent(observation.agentId).setLastTurn(observation.lastTurn);
      this.setAgentInjection(observation.agentId, observation.injection);
      this.setAgentRuntimeHealth(
        observation.agentId,
        observation.runtimeHealth,
      );
    }
    for (const id of [...exited].sort()) {
      this.agentExited(id);
    }
  }

  requestAgentStop(id: AgentId): void {
    if (this.requireAgent(id).requestStop()) {
      this.bumpRevision();
    }
  }

  retryAgentStop(id: AgentId): void {
    const agent = this.requireAgent(id);
    if (agent.controlState.kind === "stopping") {
      return;
    }
    if (!agent.canRetryStop) {
      fail(DomainErrorCode.InvalidAgentControlTransition);
    }
    if (agent.requestStop()) {
      this.bumpRevision();
    }
  }

  markAgentStopFailed(id: AgentId, diagnostic: DiagnosticCode): void {
    if (this.requireAgent(id).markStopFailed(diagnostic)) {
      this.bumpRevision();
    }
  }

  returnAgentToRunning(id: AgentId): void {
    if (this.requireAgent(id).returnToRunning()) {
      this.bumpRevision();
    }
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
    // The orchestrator agent is shown on its own row: selecting it is
    // selecting that row, however it was asked for.
    if (
      context.kind === "agent" &&
      context.agentId === this.orchestratorAgentId
    ) {
      context = { kind: "orchestrator" };
    }
    this.ensureContextExists(context);
    // The Orchestrator's row is its Workspace's locked tab, on screen.
    if (context.kind === "orchestrator") {
      const own = this.orchestratorWorkspaceId;
      const layout =
        own === undefined ? undefined : this.terminalLayoutsValue.get(own);
      const locked = layout?.tabs.findIndex((tab) => tab.locked === true);
      if (
        own !== undefined &&
        layout !== undefined &&
        locked !== undefined &&
        locked >= 0 &&
        layout.active !== locked
      )
        this.terminalLayoutsValue.set(own, { ...layout, active: locked });
    }
    // Selecting an Agent is giving its place the keys (`placeAgent`).
    if (context.kind === "agent") {
      const owner = this.agent(context.agentId)?.workspaceId;
      if (owner !== undefined) this.placeAgent(owner, context.agentId, true);
    }
    const next: NavigationSelection = { context };
    // Choosing an Agent is what makes it the one this workspace comes back to.
    // Recorded on the way in, whether or not the selection actually moves, so
    // re-selecting the Agent you are already in still answers the question.
    if (context.kind === "agent") {
      const owner = this.agent(context.agentId)?.workspaceId;
      if (owner !== undefined) {
        this.lastAgentByWorkspace.set(owner, context.agentId);
      }
    }
    const moved = !sameSelection(this.selectionValue, next);
    this.selectionValue = next;
    // Choosing something puts the keyboard in it, out of any terminal pane.
    // Selecting an Agent is reading it, because selecting it is what makes it
    // the thing being looked at — asked of the new selection, and answered by
    // the same predicate the window's focus is answered by, so a selection
    // made while DevHub is behind another app reads nothing. Re-selecting what
    // is already selected still reads it: an Agent marked unread by hand while
    // it was on screen is read again by clicking it.
    // A Workspace's terminals are read by the same two events (see
    // `terminalActivity.ts`).
    const readAgent = this.readVisibleAgent();
    const readTerminals = this.readVisibleTerminals();
    // Going there on purpose is being there: it enters Back and Forward's
    // history now, by the rule an interaction would record it by — so the
    // row of the place already recorded adds nothing.
    const recorded = reason === "explicit" && this.recordSelection();
    if (moved || readAgent || readTerminals || recorded) {
      this.bumpRevision();
    }
  }

  /**
   * Scratch, and back again. `togglePlace("scratch")`.
   */
  toggleScratch(): void {
    this.togglePlace("scratch");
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

  /** The Workspace the selection is in, whether its row or one of its Agents. */
  selectedWorkspaceId(): WorkspaceId | undefined {
    const context = this.selectionValue.context;
    if (context.kind === "workspace") return context.workspaceId;
    if (context.kind === "orchestrator") return this.orchestratorWorkspaceId;
    return this.agent(context.agentId)?.workspaceId;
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
    this.terminalLayoutsValue.delete(workspaceId);
    this.terminalEndedValue.delete(workspaceId);
    this.terminalLabelsValue.delete(workspaceId);
    this.touchesValue.delete(workspaceId);
  }

  /**
   * What a Workspace's terminal panes are called, by id: main's pane layer
   * is the one writer (`main/pane/treeLayout.ts`).
   */
  setTerminalLabels(
    workspaceId: WorkspaceId,
    labels: ReadonlyMap<string, string>,
  ): void {
    if (!this.workspaceList.some((one) => one.id === workspaceId)) return;
    const before = this.terminalLabelsValue.get(workspaceId) ?? NO_LABELS;
    const keys = Object.keys(before);
    if (
      keys.length === labels.size &&
      keys.every((id) => labels.get(id) === before[id])
    )
      return;
    this.terminalLabelsValue.set(workspaceId, Object.fromEntries(labels));
    this.bumpRevision();
  }

  /**
   * Agent `agentId` acts on a page of its Workspace: a pane or a terminal by
   * `pane`/`term` (main's `PaneService`), a browser tab by its verbs,
   * scripts and CDP commands (`AgentBrowser.touch`). Kept until its turn
   * ends — its status next moves into one of `TURN_ENDS`, whatever the
   * reading said at the act (a screen read lags the turn's start) — or, for
   * a browser tab, until the person has the browser (`handOverPages`). An
   * Agent whose turns are not read (`unknown`: no detector for its screen)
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
    const key = pageTouchKey(of, page);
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
    return this.touchesValue.get(workspaceId)?.[pageTouchKey(of, page)];
  }

  /** The person has a Workspace's pages of a kind (they took the browser): no Agent touches them. */
  handOverPages(workspaceId: WorkspaceId, of: PageKind): void {
    const before = this.touchesValue.get(workspaceId);
    if (before === undefined) return;
    const prefix = pageTouchKey(of, "");
    const keys = Object.keys(before);
    const kept = keys.filter((key) => !key.startsWith(prefix));
    if (kept.length === keys.length) return;
    this.touchesValue.set(
      workspaceId,
      Object.fromEntries(kept.map((key) => [key, before[key]!])),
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

  /** A Workspace's terminal layout; undefined when it has no terminal. */
  terminalLayout(workspaceId: WorkspaceId): WorkspaceLayout | undefined {
    return this.terminalLayoutsValue.get(workspaceId);
  }

  /** Why a Workspace's terminal is gone, while it has none. */
  terminalEnded(workspaceId: WorkspaceId): string | undefined {
    return this.terminalEndedValue.get(workspaceId);
  }

  /**
   * Set a Workspace's terminal layout (undefined: it has none; `ended`:
   * and it went without its programs being seen to end, why). Main's pane
   * layer is the one writer (`main/pane/treeLayout.ts`).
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
      this.terminalLayoutsValue.get(workspaceId) === layout &&
      this.terminalEndedValue.get(workspaceId) === why
    )
      return;
    if (layout === undefined) this.terminalLayoutsValue.delete(workspaceId);
    else this.terminalLayoutsValue.set(workspaceId, layout);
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
        this.terminalLayoutsValue.set(workspaceId, layout);
    }
    for (const workspace of this.workspaceList)
      for (const agent of workspace.agents)
        if (agent.id !== this.orchestratorAgentValue)
          this.placeAgent(workspace.id, agent.id, false);
    this.keepOrchestratorTab();
  }

  /**
   * An Agent is owned by its pane in its Workspace's tree
   * (`docs/decisions/layout.md`): every Agent has one, but the orchestrator
   * agent, shown on its own row. One with none is taken in as a tab of its
   * own; `focus` gives its pane the keys and its tab the screen.
   */
  private placeAgent(
    workspaceId: WorkspaceId,
    agentId: AgentId,
    focus: boolean,
  ): void {
    if (agentId === this.orchestratorAgentValue) return;
    const layout = this.terminalLayoutsValue.get(workspaceId);
    const pane = (layout === undefined ? [] : leaves(layout)).find(
      (one) => one.of === "agent" && pageOf(one) === agentId,
    );
    const next =
      pane === undefined
        ? putInNewTab(
            layout,
            { id: mintPageId(), of: "agent", page: agentId },
            focus,
          )
        : focus && layout !== undefined
          ? focusPane(layout, pane.id)
          : layout;
    if (next === undefined || next === layout) return;
    this.terminalLayoutsValue.set(workspaceId, next);
    this.terminalEndedValue.delete(workspaceId);
  }

  /**
   * The selection is the Workspace on screen and its focused page: a
   * pane of its tree given the keys selects what it shows — its Agent, or
   * the Workspace itself for any other kind.
   */
  private followFocusedPlace(workspaceId: WorkspaceId): void {
    const context = this.selectionValue.context;
    if (this.selectedWorkspaceId() !== workspaceId) return;
    const layout = this.terminalLayoutsValue.get(workspaceId);
    const tab = layout?.tabs[layout.active];
    const pane =
      layout === undefined || tab === undefined
        ? undefined
        : leaves(layout).find((one) => one.id === tab.focused);
    const agentId =
      pane?.of === "agent"
        ? this.workspace(workspaceId)?.agents.find(
            (one) => one.id === pageOf(pane),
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

  /** An Agent gone, or on the Orchestrator's row: its pane goes. */
  private unplaceAgent(agentId: AgentId): void {
    for (const [workspaceId, layout] of [...this.terminalLayoutsValue]) {
      let next: WorkspaceLayout | undefined = layout;
      for (const one of leaves(layout))
        if (
          one.of === "agent" &&
          pageOf(one) === agentId &&
          next &&
          // The leader's pane stays, whoever leads (`keepOrchestratorTab`).
          !lockedAt(next, one.id)
        )
          next = removePlace(next, one.id);
      if (next === layout) continue;
      if (next === undefined) this.terminalLayoutsValue.delete(workspaceId);
      else this.terminalLayoutsValue.set(workspaceId, next);
    }
  }

  //#endregion

  /**
   * The one pane that decides what the content area holds, and what it points
   * at. Everything the page draws in it comes from here.
   */
  resolveLayout(selection: NavigationSelection): SurfaceLayout {
    const context = selection.context;
    if (context.kind === "orchestrator") {
      // The row's Workspace on screen, its locked tab first
      // (`keepOrchestratorTab`); with no Workspace at its folder yet, the
      // board and Start alone.
      const own = this.orchestratorWorkspaceId;
      const workspace = own === undefined ? undefined : this.workspace(own);
      if (workspace !== undefined && showable(workspace))
        return {
          kind: "editor",
          editor: { kind: "workspace-editor", workspaceId: workspace.id },
        };
      const agent = this.orchestratorAgentId;
      return {
        kind: "orchestrator",
        agent:
          agent === undefined ? undefined : { kind: "agent", agentId: agent },
      };
    }
    if (context.kind === "workspace") {
      const workspace = this.workspace(context.workspaceId);
      if (!workspace || !showable(workspace)) {
        return { kind: "unavailable" };
      }
      return {
        kind: "editor",
        editor: { kind: "workspace-editor", workspaceId: workspace.id },
      };
    }

    // An Agent is a pane in its Workspace's tree: selecting it is the
    // Workspace's tree on screen with that pane given the keys
    // (`placeAgent`).
    const agent = this.agent(context.agentId);
    const workspace = agent ? this.workspace(agent.workspaceId) : undefined;
    if (!agent || !workspace || !showable(workspace)) {
      return { kind: "unavailable" };
    }
    return {
      kind: "editor",
      editor: { kind: "workspace-editor", workspaceId: workspace.id },
    };
  }

  /**
   * An Agent is gone. Where the selection goes when it was the Agent's is
   * decided inside its Workspace (`repairSelection`, handed only that
   * Workspace's rows), so it never leaves for another Workspace.
   */
  agentExited(id: AgentId): void {
    const position = this.findAgentPosition(id);
    const workspace = this.workspaceList[position.workspaceIndex];
    const before = tabOrder([workspace]);
    workspace.removeAgent(id);
    this.untouch((agentId) => agentId === id);
    this.unplaceAgent(id);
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
  private tabs(drawn: readonly WorkspaceId[]): readonly NavigationContext[] {
    if (
      drawn.length !== this.workspaceList.length ||
      new Set(drawn).size !== drawn.length ||
      drawn.some((id) => !this.workspace(id))
    ) {
      throw new Error(
        `the drawn order [${drawn.join(", ")}] does not name the open workspaces`,
      );
    }
    return tabOrder(drawn.map((id) => this.requireWorkspace(id)));
  }

  /**
   * The selection, after something was removed from under it.
   *
   * **A close lands on the next row of what held it, and on the previous one
   * when there is no next.** `before` is the rows of the thing the removed
   * row belonged to, as they stood before the removal:
   *
   * - An Agent belongs to its Workspace, so `before` is that Workspace's own
   *   rows — its row, then its Agents (`agentExited`). Closing an Agent lands
   *   on the Agent under it; closing its Workspace's last Agent lands on the
   *   Agent above it; closing its only Agent lands on the Workspace's own
   *   row, the one row before it. The selection never leaves the Workspace,
   *   Scratch included, and the last row on screen is only another last
   *   Agent.
   * - A Workspace belongs to the Sidebar, so `before` is every row as drawn
   *   (`tabs`, the list `Cmd+Q N` and `]` walk). A Workspace closes with no
   *   Agents left — they are removed first, each by the rule above — so
   *   closing one lands on the next Workspace's row, or on the row above it
   *   when it was drawn last.
   *
   * One method for every removal: an Agent stopped from its row, from the
   * chord or from the confirmation sheet, an Agent that exited on its own, a
   * Workspace closed any way it can be. Whatever the departed row was shown
   * as, the successor is shown on its own: `beside` was asked for about a row
   * that is gone. A selection that did not go is left where it is.
   */
  private repairSelection(before: readonly NavigationContext[]): void {
    const selected = this.selectionValue.context;
    if (this.contextExists(selected) || selected.kind === "orchestrator")
      return;
    const rows = before.filter(
      (tab): tab is Exclude<NavigationContext, { kind: "orchestrator" }> =>
        tab.kind !== "orchestrator",
    );
    const at = tabPosition(rows, selected);
    const successor =
      rows.slice(at + 1).find((tab) => this.contextExists(tab)) ??
      rows
        .slice(0, at)
        .reverse()
        .find((tab) => this.contextExists(tab));
    // A Workspace's row outlives its Agents and Scratch cannot close, so
    // there is always a row left.
    if (successor === undefined) {
      throw new Error("a removal left no row to select");
    }
    // The Orchestrator row's Workspace, and its agent, are drawn as that
    // row: a close under it that lands on either lands on the row.
    this.selectionValue = {
      context: this.isOrchestratorRow(successor)
        ? { kind: "orchestrator" }
        : successor,
    };
  }

  closeWorkspace(
    id: WorkspaceId,
    inspection: CloseInspection,
    drawn: readonly WorkspaceId[],
  ): void {
    if (inspection.kind !== "clean") {
      fail(DomainErrorCode.WorkspaceNotClean);
    }
    const index = this.workspaceList.findIndex(
      (workspace) => workspace.id === id,
    );
    if (index < 0) {
      fail(DomainErrorCode.UnknownWorkspace);
    }
    // Today's folder is what Scratch *is*; it stops being Scratch at midnight,
    // not by being closed. Yesterday's is an ordinary Workspace and closes like
    // one.
    if (id === this.scratchId) {
      fail(DomainErrorCode.ScratchCannotClose);
    }
    // The Orchestrator row's Workspace is that row, and the row has no close.
    if (id === this.orchestratorWorkspaceId) {
      fail(DomainErrorCode.OrchestratorCannotClose);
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
    inspection: CloseInspection,
    drawn: readonly WorkspaceId[],
  ): WorkspaceCloseRollback {
    const index = this.workspaceList.findIndex(
      (workspace) => workspace.id === id,
    );
    if (index < 0) {
      fail(DomainErrorCode.UnknownWorkspace);
    }
    const workspace = this.workspaceList[index].clone();
    const selectionBefore = this.selectionValue;
    this.closeWorkspace(id, inspection, drawn);
    return {
      workspace,
      index,
      selectionBefore,
      selectionAfter: this.selectionValue,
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
    if (sameSelection(this.selectionValue, rollback.selectionAfter)) {
      this.selectionValue = rollback.selectionBefore;
    }
    this.bumpRevision();
  }

  relocateWorkspace(
    id: WorkspaceId,
    location: WorkspaceLocation,
    selectedPath: DisplayPath,
  ): void {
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
    if (
      workspace.key === locationKey(location) &&
      workspace.selectedPath === selectedPath
    ) {
      if (workspace.markAvailable()) {
        this.bumpRevision();
      }
      return;
    }
    workspace.relocate(location, selectedPath);
    this.bumpRevision();
  }

  markWorkspaceUnavailable(id: WorkspaceId, reason: DiagnosticCode): void {
    if (this.requireWorkspace(id).markUnavailable(reason)) {
      this.bumpRevision();
    }
  }

  markWorkspaceAvailable(id: WorkspaceId): void {
    if (this.requireWorkspace(id).markAvailable()) {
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

  markWorkspaceCloseFailed(
    id: WorkspaceId,
    step: CloseStep,
    diagnostic: DiagnosticCode,
    detail?: string,
  ): void {
    if (this.requireWorkspace(id).closeFailed(step, diagnostic, detail)) {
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

  /** Whether this row is drawn as the Orchestrator row (`repairSelection`). */
  private isOrchestratorRow(context: NavigationContext): boolean {
    if (context.kind === "orchestrator") return true;
    if (context.kind === "agent")
      return context.agentId === this.orchestratorAgentId;
    return context.workspaceId === this.orchestratorWorkspaceId;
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
    this.keepOrchestratorTab();
    this.revision += 1;
  }

  /**
   * The Orchestrator row's Workspace has one locked tab, its first: the
   * board and the leader's pane (`lockedPair`, `docs/orchestrator.md`).
   * Kept as the Workspace, or the leader, becomes another; a Workspace
   * that is no longer the row's has none. With no leader the pane holds
   * no Agent, and its page offers Start.
   */
  private keepOrchestratorTab(): void {
    const own = this.orchestratorWorkspaceId;
    const leader = this.orchestratorAgentId;
    for (const workspace of this.workspaceList) {
      const layout = this.terminalLayoutsValue.get(workspace.id);
      if (workspace.id === own) {
        const next = lockedPair(
          layout,
          [
            { of: "board" },
            leader === undefined
              ? { of: "agent" }
              : { of: "agent", page: leader },
          ],
          mintPageId,
          ORCHESTRATOR_NAME,
        );
        if (next === layout) continue;
        this.terminalLayoutsValue.set(workspace.id, next);
        this.terminalEndedValue.delete(workspace.id);
      } else if (layout !== undefined) {
        const next = withoutLocked(layout);
        if (next === layout) continue;
        if (next === undefined) this.terminalLayoutsValue.delete(workspace.id);
        else this.terminalLayoutsValue.set(workspace.id, next);
      }
    }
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
      id: workspace.id,
      label: labels.get(workspace.id)!,
      location: workspace.location,
      root: workspace.root,
      key: workspace.key,
      selectedPath: workspace.selectedPath,
      repositoryId: workspace.repositoryId,
      state: workspace.state,
      close: workspace.close,
      canCreateAgent: workspace.canCreateAgent,
      lastAgentId: this.lastAgentIn(workspace.id),
      terminals: workspace.terminals.activity,
      managed: workspace.managed,
      pinned: workspace.pinned,
      ...(workspace.container === undefined
        ? {}
        : { container: workspace.container }),
      ...(this.terminalLayoutsValue.has(workspace.id)
        ? { terminalLayout: this.terminalLayoutsValue.get(workspace.id)! }
        : {}),
      ...(this.terminalEndedValue.has(workspace.id)
        ? { terminalEnded: this.terminalEndedValue.get(workspace.id)! }
        : {}),
      terminalLabels: this.terminalLabelsValue.get(workspace.id) ?? NO_LABELS,
      touches: this.touchesValue.get(workspace.id) ?? NO_TOUCHES,
      agents: workspace.agents.map((agent) => ({
        id: agent.id,
        workspaceId: agent.workspaceId,
        profile: agent.profile,
        presentation: agent.presentation,
        profileId: agent.profile.id,
        profileKind: agent.profile.kind,
        profileDisplayName: agent.profile.displayName,
        displayName: agentLabelFor(agent, workspace.agents),
        named: agent.named,
        meta: agent.meta,
        managed: agent.managed,
        ordinal: agent.ordinal,
        status: agent.status,
        runtimeHealth: agent.runtimeHealth,
        controlState: agent.controlState,
        unread: agent.unread,
        activity: agent.activity,
        promptCache: agent.promptCache,
        ...(agent.maintenance ? { maintenance: true } : {}),
        ...(agent.groupTurn ? { groupTurn: true as const } : {}),
        ...(agent.asleep ? { asleep: true as const } : {}),
        ...(agent.contextKey === undefined
          ? {}
          : { contextKey: agent.contextKey }),
        injection: agent.injection,
        automaticActions: agent.automaticActions,
        failure: agent.failure,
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
        const basename = rootBasename(workspace.root);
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

/**
 * The shortest name that tells two Agents in one Workspace apart.
 *
 * The same rule as `labels` one level down, and for the same reason: a name
 * is as long as the collision makes it and no longer. The ordinal exists to
 * separate siblings — "Codex 1" from "Codex 2" — so a Workspace holding one
 * Codex has nothing to separate, and the number is a character every row of
 * the Sidebar carries to say nothing.
 *
 * A name the person typed is theirs, and is neither shortened nor counted: an
 * Agent renamed "Investigator" is not a second Codex the remaining one has to
 * be numbered against.
 *
 * This is the name the whole application shows — the Sidebar row, the window
 * title, the rename sheet — because it is computed where the snapshot is, and
 * the snapshot is what every one of those reads. The Agent's own `displayName`
 * is untouched; it is what gets written down, and a name that shortened itself
 * on disk would come back different when a sibling arrived.
 */
/**
 * Whether there is anything worth drawing in this Workspace's content area.
 *
 * A folder that is not there has nothing to show, and neither has a Workspace
 * whose close is running: its workbench view is being taken down as part of
 * that close, so the pane says the close is happening rather than drawing a
 * workbench that is about to vanish under it.
 */
function showable(workspace: Workspace): boolean {
  return (
    isWorkspaceAvailable(workspace.state) && workspace.close.kind !== "running"
  );
}

function agentLabelFor(agent: Agent, siblings: readonly Agent[]): string {
  const chosen = agent.temporaryName;
  if (chosen !== undefined) return chosen;
  const collisions = siblings.filter(
    (candidate) =>
      candidate.temporaryName === undefined &&
      candidate.profile.id === agent.profile.id,
  );
  return collisions.length === 1
    ? agent.profile.displayName
    : agent.displayName;
}

function ordinalKey(owner: WorkspaceId, profile: AgentProfileId): string {
  return `${owner}\u0000${profile}`;
}

export { AVAILABLE };

function cacheWrittenAtOf(cache: PromptCache | undefined): {
  readonly cacheWrittenAt?: number;
} {
  const at = promptCacheWrittenAt(cache);
  return at === undefined ? {} : { cacheWrittenAt: at };
}
