/**
 * The application model: the Workspaces, their Agents, the selection and the
 * sidebar, and `snapshot()`, the only way anything else reads them. Every
 * mutation that changes anything bumps the revision, which is what lets the App
 * Shell drop a projection it has already seen.
 */

import { entriesIn } from "./record.js";
import { ordinaryWorkspace } from "./rowOffers.js";
import { sameList } from "./sameList.js";
import type { RequestId } from "./conversation.js";
import type {
  AgentId,
  PageId,
  PaneId,
  PtyId,
  SessionId,
  TabId,
  TaskId,
  WorkspaceId,
} from "./ids.js";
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
import {
  focus as focusPane,
  lockedAt,
  type PanePlace,
  lockedTab,
  selectTab,
} from "./layoutTree.js";
import {
  paneHolding,
  placeOfTab,
  type LayoutTab,
  type PaneNode,
  type WorkspaceLayout,
  focusedPane,
  panesSeen,
  tabOnScreen,
  tabWith,
} from "./layoutShape.js";
import {
  agentIn,
  type AgentSeat,
  type LockedTab,
  laidOut,
  newPage,
  NO_PAGES,
  openPage,
  pageOf,
  pageOfAgent,
  pagesOf,
  seated,
  type WorkspacePages,
  pageOfPty,
} from "./workspacePages.js";
import type { PageFace, PageKind, PageOf } from "./page.js";
import { type PageFaces, sameFaces } from "./tabNames.js";
import { NO_META, type AgentMeta } from "./agentMeta.js";
import { turnReadable } from "./turns.js";
import {
  isChildAgent,
  isOwnSession,
  isSideAgent,
  PARENT_KEY,
} from "./ownSessions.js";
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
  type ZoomStep,
} from "./terminalZoom.js";
import { ORCHESTRATOR_NAME, SCRATCH_NAME } from "./windowTitles.js";
import { isSidebarWidth, SIDEBAR_DEFAULT_WIDTH } from "./sidebarWidth.js";
import type {
  TerminalActivity,
  WorkspaceTerminalObservation,
} from "./terminalActivity.js";
import {
  landingTab,
  type TabbedWorkspace,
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
  popoverOf,
} from "./orchestratorView.js";
import { baseName } from "./pathNames.js";
import { isThisMachine, THIS_MACHINE } from "./machineId.js";

function fail(code: DomainErrorCode): never {
  throw new DomainError(code);
}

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
  readonly collapsed: boolean;
}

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
  /** The Agent whose conversation this one is shown in (`AppModel.parentOf`). */
  readonly parentId?: AgentId;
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

export interface WorkspaceSnapshot
  extends Readonly<Pick<Workspace, (typeof SHOWN_OF_WORKSPACE)[number]>>,
    WorkspacePages {
  readonly label: string;
  readonly agents: readonly AgentSnapshot[];
  readonly lastAgentId: AgentId | undefined;
  readonly terminals: TerminalActivity;
  /**
   * Its pages are gone without their programs being seen to end (their tmux
   * server died, or they were not there when DevHub started): why, in a
   * sentence. Present only while it has no layout; nothing is started there
   * until the person starts a terminal.
   */
  readonly layoutEnded?: string;
  /** What each of its pages is drawn with, whether on screen or not. */
  readonly faces: PageFaces;
  readonly touches: PageTouches;
}

/**
 * The pages Agents are acting on, each with its Agent (`AppModel.touchPage`
 * says from when until when). The tab and every pane showing the page wear that
 * Agent's colour.
 *
 * A browser's tab touched is a page the Agent **operates** (`docs/browser.md`,
 * "Operated pages"): the one fact the browser reads for everything an Agent at
 * work there changes.
 */
export type PageTouches = Readonly<Partial<Record<PageId, AgentId>>>;

export interface NavigationReach {
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
}

export interface OpenAgent {
  readonly agent: Agent;
  readonly workspace: Workspace;
}

export interface AppSnapshot
  extends Pick<
    AppModel,
    | "selection"
    | "scratchWorkspaceId"
    | "orchestratorAgentId"
    | "orchestratorWorkspaceId"
    | "showing"
    | "workspaceOrder"
    | "keepAwake"
    | "terminalZoomPercent"
  > {
  readonly revision: number;
  readonly workspaces: readonly WorkspaceSnapshot[];
  readonly sidebar: SidebarSnapshot;
  readonly smartButtons: SmartButtonsPlacement;
  readonly history: NavigationReach;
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
  readonly orchestratorView: {
    readonly view: OrchestratorView;
    readonly arrived: NavigationDirection | "open";
  };
}

/**
 * One entry in Back and Forward: the selection, and with it the tab of its
 * Workspace's tree that was on screen (`tab`: the panes it held, which is what
 * names a tab; absent while the tree has none); on the Orchestrator row, what
 * its pane shows.
 *
 * How the place was left is the entry's state, not its place
 * (`AppModel.samePlace`): the pane of the tab that had the keys (`pane`), and a
 * node's popover over the diagram.
 */
export interface NavigationPlace {
  readonly selection: NavigationSelection;
  /** The tab on screen; undefined: nothing was laid out. */
  readonly tabId?: TabId;
  /** The pane that had the keys. */
  readonly paneId?: PaneId;
  readonly view?: OrchestratorView;
}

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
 * **One predicate, and this is it.**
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
 * - `working` → `background`. The turn is over but things are still moving
 *   (`AGENT_STATUSES`).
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

const NO_FACES: PageFaces = Object.freeze({});
const NO_TOUCHES: PageTouches = Object.freeze({});

/**
 * Where the Orchestrator row is, and who leads there. One fact: either half
 * said alone would name another Workspace as the row's until the other came.
 */
export interface OrchestratorPlace {
  /**
   * The folder as main resolved it (`[orchestrator] root`, or the `--root` of
   * one being started), canonical, on this Mac.
   */
  readonly root: string;
  /** Absent: none is assigned. One that has gone reads as none. */
  readonly agentId?: AgentId;
}

export class AppModel {
  private readonly workspaceList: Workspace[] = [];
  /**
   * A model is made *with* its Scratch, so there is never a moment when nothing
   * is selectable and nothing is Scratch; `adoptScratchDay` is the only thing
   * that moves it afterwards.
   */
  private scratchId: WorkspaceId;
  private selectionValue: NavigationSelection;
  private sidebarWidthValue = SIDEBAR_DEFAULT_WIDTH;
  /**
   * Kept beside the width and not instead of it: coming back out of the rail
   * comes back to the width the person set rather than to the default.
   */
  private sidebarCollapsedValue = false;
  /**
   * The order the person put the top-level rows in, empty until somebody
   * arranges something (`model/workspaceOrder.ts`).
   *
   * Ids rather than the list's own order, because the list's order is *not*
   * what the sidebar draws: the projection groups worktrees under their
   * repositories, and a model that tried to hold the drawn order would have to
   * know about git to do it.
   *
   * Ids of workspaces that are no longer open stay: dropping an id the moment
   * the row left would make closing a workspace a way of forgetting where its
   * neighbours went.
   */
  private workspaceOrderValue: readonly WorkspaceId[] = [];
  /**
   * Whether the DevHub window has the person in front of it. `true` from the
   * start because the window is created and shown focused, and main republishes
   * it on the first blur; starting `false` would make everything on screen at
   * startup unread the moment it stopped working.
   */
  private windowFocusedValue = true;
  /**
   * The Agent the person was last in, in each workspace: what
   * `toggle_workspace_agent` comes back to. One global "last Agent" would send
   * the chord to another folder the first time you changed workspace. Read by
   * `lastAgentIn`, which drops one that has gone.
   */
  private readonly lastAgentByWorkspace = new Map<WorkspaceId, AgentId>();
  /**
   * Where each toggle jumped out of, whole, by the place it jumped to. Written
   * by `togglePlace` and by nothing else. One per place, so jumping from
   * Scratch to the Orchestrator and back again does not forget where the jump
   * to Scratch started.
   *
   * In memory only, and deliberately: it is one gesture's undo, not a fact
   * about the workspace.
   */
  private readonly placeReturns = new Map<TogglePlace, NavigationSelection>();
  /** Never persisted. Undefined: main has not said it yet, at a start. */
  private orchestratorValue: OrchestratorPlace | undefined;
  /**
   * The Keep awake switch. Not persisted: every launch starts with it off,
   * so a Mac never stays awake because of a switch flipped in an earlier
   * session and forgotten.
   */
  private keepAwakeValue = false;
  private readonly pagesValue = new Map<WorkspaceId, WorkspacePages>();
  private readonly layoutEndedValue = new Map<WorkspaceId, string>();
  private readonly touchesValue = new Map<WorkspaceId, PageTouches>();
  /** But of the Agents' pages, which are called as the Agent is now. */
  private readonly facesValue = new Map<WorkspaceId, PageFaces>();
  /**
   * What is held for a Workspace under its id and goes when it closes: its
   * pages, their layout and what is said of them. A close taken back brings
   * all of it back.
   */
  private readonly besideWorkspaces: readonly Map<WorkspaceId, unknown>[] = [
    this.pagesValue,
    this.layoutEndedValue,
    this.facesValue,
    this.touchesValue,
  ];
  private terminalZoomPercentValue = TERMINAL_ZOOM_NONE;
  private smartButtonsValue: SmartButtonsPlacement = {};
  private revision = 0;
  /**
   * The places this window has shown *and the person did something in*
   * (`model/navigationHistory.ts`).
   */
  private readonly history: NavigationHistory<NavigationPlace>;
  /**
   * What the Orchestrator pane shows, as its page last said or as Back last
   * put it. Kept while the row is not selected: coming back to the row comes
   * back to it, as the pane's own memory does.
   */
  private orchestratorViewValue: OrchestratorView = GRAPH_VIEW;
  private orchestratorViewArrived: NavigationDirection | "open" = "open";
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

  /**
   * The Workspace that is Scratch: today's daily folder. An ordinary Workspace
   * in every other respect: this id is the whole of what makes the Sidebar draw
   * it as Scratch, and of what `toggle_scratch` and entry 0 select.
   */
  get scratchWorkspaceId(): WorkspaceId {
    return this.scratchId;
  }

  get orchestratorAgentId(): AgentId | undefined {
    const id = this.orchestratorValue?.agentId;
    return id !== undefined && this.agent(id) !== undefined ? id : undefined;
  }

  /**
   * The Workspace that is the Orchestrator row's: the orchestrator agent's
   * while one is assigned, else the open local one at the orchestrator's root.
   * Never Scratch.
   *
   * Read, not stored, so a Workspace opened at the root by hand is the
   * Orchestrator's as soon as it is there, and the Workspace at a root the
   * person moved away from is an ordinary row again once its orchestrator has
   * stopped.
   */
  get orchestratorWorkspaceId(): WorkspaceId | undefined {
    const agentId = this.orchestratorAgentId;
    const own =
      agentId === undefined ? undefined : this.agent(agentId)?.workspaceId;
    const root = this.orchestratorRoot;
    const id =
      own ??
      (root === undefined
        ? undefined
        : workspaceAt(this.workspaceList, { machine: THIS_MACHINE, root })?.id);
    return id === this.scratchId ? undefined : id;
  }

  get orchestratorRoot(): string | undefined {
    return this.orchestratorValue?.root;
  }

  setOrchestrator({ root, agentId }: OrchestratorPlace): void {
    if (agentId !== undefined && this.agent(agentId) === undefined)
      fail(DomainErrorCode.UnknownAgent);
    const was = this.orchestratorValue;
    if (was?.root === root && was.agentId === agentId) return;
    this.orchestratorValue = {
      root,
      ...(agentId === undefined ? {} : { agentId }),
    };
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
   */
  adoptScratchDay(day: Workspace): boolean {
    const existing = workspaceAt(this.workspaceList, day);
    if (existing === undefined) {
      this.addWorkspace(day);
    }
    const id = existing?.id ?? day.id;
    if (id === this.scratchId) return false;
    const before = this.workspace(this.scratchId);
    this.scratchId = id;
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
      ...(this.placeRecorded() ? { historyEntry: this.history.currentId } : {}),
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
    if (workspaceId === undefined || place.paneId === undefined) return context;
    const agentId = agentIn(this.pages(workspaceId), place.paneId, undefined);
    return agentId === undefined ? context : { kind: "agent", agentId };
  }

  private place(
    selection: NavigationSelection = this.selectionValue,
  ): NavigationPlace {
    if (selection.context.kind === "orchestrator")
      return { selection, view: this.orchestratorViewValue };
    const tab = tabOnScreen(this.layoutOf(selection.context));
    return tab === undefined
      ? { selection }
      : { selection, tabId: tab.id, paneId: tab.focusedId };
  }

  private treeOf(context: NavigationContext): WorkspaceId | undefined {
    return context.kind === "workspace"
      ? context.workspaceId
      : context.kind === "agent"
        ? this.agent(context.agentId)?.workspaceId
        : undefined;
  }

  private layoutOf(context: NavigationContext): WorkspaceLayout | undefined {
    const workspaceId = this.treeOf(context);
    return workspaceId === undefined ? undefined : this.layout(workspaceId);
  }

  /**
   * The tab an entry is of, as its Workspace has it now. An Agent's is the tab
   * its own pane is in, wherever that is: selecting it shows that one
   * (`arriveAt`). Any other's is the tab it was, or the one its pane was moved
   * to. An entry recorded while nothing was laid out is the tab on screen in
   * its Workspace. Undefined: the tab is gone, or nothing is laid out there.
   */
  private tabOf(
    entry: NavigationPlace,
  ):
    | { readonly workspaceId: WorkspaceId; readonly tab: LayoutTab }
    | undefined {
    const context = entry.selection.context;
    const workspaceId = this.treeOf(context);
    if (workspaceId === undefined) return undefined;
    const pages = this.pages(workspaceId);
    const { layout } = pages;
    const page =
      context.kind === "agent"
        ? pageOfAgent(pages, context.agentId)
        : undefined;
    const own = page && paneHolding(layout, page.id);
    const tab =
      (own && tabWith(layout, own.id)) ??
      (entry.tabId === undefined
        ? tabOnScreen(layout)
        : (layout?.tabs.find((one) => one.id === entry.tabId) ??
          (entry.paneId && tabWith(layout, entry.paneId))));
    return tab ? { workspaceId, tab } : undefined;
  }

  /**
   * Whether two entries are the same place **on screen now**: the same tab of
   * the same Workspace's tree; where no tree is shown, the same selection (and,
   * on the Orchestrator row, the same view under any popover). Which pane of
   * the tab has the keys is not the place, and neither is how the entry was
   * recorded.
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
        one.tab.id !== other.tab.id
      )
        return false;
    } else if (left.tabId !== undefined || right.tabId !== undefined) {
      if (left.tabId !== right.tabId) return false;
    } else if (!sameSelection(left.selection, right.selection)) return false;
    if (left.view === undefined || right.view === undefined)
      return left.view === right.view;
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
    (entry.tabId === undefined || this.tabOf(entry) !== undefined) &&
    (entry.view === undefined || this.orchestratorViewExists(entry.view));

  /**
   * Main's answer to whether a view still names something: an escalation
   * deleted from the board does not.
   */
  setOrchestratorViewExists(exists: (view: OrchestratorView) => boolean): void {
    this.orchestratorViewExists = exists;
  }

  get orchestratorView(): OrchestratorView {
    return this.orchestratorViewValue;
  }

  private onOrchestrator(): boolean {
    return this.selectionValue.context.kind === "orchestrator";
  }

  /**
   * The Orchestrator pane shows `view`, and the Orchestrator row is selected
   * with it.
   *
   * `"explicit"` is going there, and records the place at once, as a click on a
   * Sidebar row does. Absent is the pane changing under the same place (a tab
   * chosen, an escalation that left the board): the entry on screen is written
   * over and nothing is selected that was not.
   */
  showOrchestratorView(
    view: OrchestratorView,
    reason?: NavigationReason,
  ): void {
    const moved = !sameOrchestratorView(this.orchestratorViewValue, view);
    this.orchestratorViewValue = view;
    if (moved) this.orchestratorViewArrived = "open";
    const onIt = this.onOrchestrator();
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
   * An escalation's own way back to the board: its button, Esc, an answer sent
   * (`docs/window-and-pages.md`, "The Orchestrator pane and the model").
   */
  leaveOrchestratorView(): void {
    if (!this.onOrchestrator()) return;
    const parent = parentView(this.orchestratorViewValue);
    if (sameOrchestratorView(parent, this.orchestratorViewValue)) return;
    const up: NavigationPlace = {
      selection: { context: { kind: "orchestrator" } },
      view: parent,
    };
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

  /**
   * The history's entries of an Agent that is not open name the one it went
   * on as (`now`: `DevhubLinks.agentNow`), so Back and Forward lead to it
   * where it is now. Answers whether one did.
   */
  followAgents(now: (gone: AgentId) => AgentId | undefined): boolean {
    const moved = this.history.rewrite((entry) => {
      const { context } = entry.selection;
      if (context.kind !== "agent" || this.contextExists(context)) return entry;
      const agentId = now(context.agentId);
      return agentId === undefined
        ? entry
        : { ...entry, selection: { context: { kind: "agent", agentId } } };
    });
    if (moved) this.bumpRevision();
    return moved;
  }

  canNavigate(direction: NavigationDirection): boolean {
    if (this.closesPopover(direction)) return true;
    return this.history.can(direction, this.placeExists, this.place());
  }

  /**
   * Back or Forward: select the nearest earlier (or later) place that still
   * exists.
   *
   * Selected through `selectContext` like any other move; the place of its
   * Workspace's tree that had the keys has them again (`NavigationPlace.paneId`).
   */
  navigateHistory(direction: NavigationDirection): boolean {
    // As a lightbox is closed (`closeLightboxInstead`): a popover is not a
    // place, so the cursor stays where it is, and its entry is left without it.
    if (this.closesPopover(direction)) {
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
        tabId: found.tabId,
        paneId: found.paneId,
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
    // The pane that had the keys if it is still in the tab, else the one the
    // tab gives them to.
    const at = found.tabId === undefined ? undefined : this.tabOf(found);
    if (at !== undefined) {
      const layout = this.layout(at.workspaceId)!;
      const { tab } = at;
      this.setLayout(
        at.workspaceId,
        found.paneId !== undefined &&
          tabWith(layout, found.paneId)?.id === tab.id
          ? focusPane(layout, found.paneId)
          : selectTab(layout, tab.id),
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

  private closesPopover(direction: NavigationDirection): boolean {
    return direction === "back" && this.popoverOnScreen();
  }

  private popoverOnScreen(): boolean {
    return (
      this.onOrchestrator() &&
      popoverOf(this.orchestratorViewValue) !== undefined
    );
  }

  resetHistory(): void {
    this.history.reset(this.place());
  }

  /**
   * The person did something in the place on screen. Answers whether the
   * history changed.
   */
  noteInteraction(): boolean {
    if (!this.recordSelection()) return false;
    this.bumpRevision();
    return true;
  }

  private placeRecorded(): boolean {
    return this.samePlace(this.history.current, this.place());
  }

  /** Whether `noteInteraction` would record anything: main asks it first. */
  interactionIsNew(): boolean {
    return !this.placeRecorded();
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
   * Put back the Agent a workspace was last in, from the state file: unchecked,
   * since `lastAgentIn` checks.
   */
  restoreLastAgent(workspaceId: WorkspaceId, agentId: AgentId): void {
    this.lastAgentByWorkspace.set(workspaceId, agentId);
  }

  /**
   * The open Workspaces: the folders there are to read, watch and run in.
   * Nothing goes to a folder that has not been found, so one being opened
   * (`Workspace.opened`) is only one of the `rows`.
   */
  get workspaces(): readonly Workspace[] {
    return this.workspaceList.every((one) => one.opened)
      ? this.workspaceList
      : this.workspaceList.filter((one) => one.opened);
  }

  get rows(): readonly Workspace[] {
    return this.workspaceList;
  }

  workspaceLabel(id: WorkspaceId): string {
    return this.labels().get(this.requireWorkspace(id).id)!;
  }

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
   * Write down where the rows go: the whole list, unchecked. The order is read
   * as a permutation request over whatever is there (`orderWorkspaces`), so
   * there is no order this can be given that produces a sidebar that is wrong.
   */
  setWorkspaceOrder(order: readonly WorkspaceId[]): boolean {
    if (sameList(this.workspaceOrderValue, order)) {
      return false;
    }
    this.workspaceOrderValue = [...order];
    this.bumpRevision();
    return true;
  }

  /**
   * Put a workspace's Agents in the order a person arranged them
   * (`Workspace.reorderAgents`). Those shown in a parent's conversation have no
   * row to arrange: they go last.
   */
  setAgentOrder(workspaceId: WorkspaceId, order: readonly AgentId[]): boolean {
    const workspace = this.requireWorkspace(workspaceId);
    const before = workspace.agents.map((agent) => agent.id);
    const next = [
      ...order,
      ...before.filter(
        (id) => this.parentOf(id) !== undefined && !order.includes(id),
      ),
    ];
    if (sameList(before, next)) {
      return false;
    }
    workspace.reorderAgents(next);
    this.bumpRevision();
    return true;
  }

  /**
   * How wide the rail is is not a fact about this model: it is what the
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
   * A spot out of range is a bug in the caller: the page clamps a drag to the
   * pane before it drops it.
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

  zoomTerminal(direction: ZoomStep): boolean {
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

  agentPlace(id: AgentId): OpenAgent | undefined {
    const workspace = this.workspaceForAgent(id);
    const agent = workspace?.agent(id);
    return workspace && agent && { agent, workspace };
  }

  addWorkspace(workspace: Workspace): void {
    this.refuseDuplicate(workspace);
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
    const seen = new Set<AgentId>();
    for (let at = this.agent(id); at !== undefined && !seen.has(at.id); ) {
      if (leads && at.managed) return true;
      seen.add(at.id);
      if (at.meta[PARENT_KEY] === caller) return true;
      at = this.namedParent(at);
    }
    return false;
  }

  namedParent(agent: Agent): Agent | undefined {
    const named = agent.meta[PARENT_KEY];
    return this.agents.find((one) => one.id === named);
  }

  private parentOfAgent(agent: Agent): AgentId | undefined {
    if (!isOwnSession(agent.meta)) return undefined;
    const parent = this.namedParent(agent);
    if (isChildAgent(agent.meta) || isSideAgent(agent.meta)) return parent?.id;
    return parent === undefined || isOwnSession(parent.meta)
      ? this.orchestratorAgentId
      : parent.id;
  }

  addAgent(
    owner: WorkspaceId,
    id: AgentId,
    profile: AgentProfile,
    focus?: IntentFocus,
    name?: string,
    place?: PanePlace,
    meta: AgentMeta = NO_META,
    ask: AgentAsk = PLAIN_ASK,
    at: AgentSpot = {},
  ): void {
    if (this.agent(id)) {
      fail(DomainErrorCode.DuplicateAgent);
    }
    const workspace = this.requireWorkspace(owner);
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
    const opened =
      place === undefined && isOwnSession(meta)
        ? undefined
        : openPage(
            this.pages(owner),
            newPage({ kind: "agent", agentId: id }),
            place ?? {
              kind: "tab",
              focus: focus !== "none",
              ...(at.tab === undefined ? {} : { at: at.tab }),
            },
          );
    workspace.addAgent(agent, at.row);
    if (opened !== undefined) this.arrange(owner, opened.now);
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
    const pages = this.pages(workspace.id);
    const page = pageOfAgent(pages, id);
    const pane = page && paneHolding(pages.layout, page.id);
    const tab = pane && tabWith(pages.layout, pane.id);
    return {
      row: workspace.agents.findIndex((one) => one.id === id),
      ...(tab === undefined ? {} : { tab: placeOfTab(pages.layout!, tab.id) }),
    };
  }

  agentLabelIfOpen(id: AgentId): string | undefined {
    return this.agent(id) === undefined ? undefined : this.agentLabel(id);
  }

  /** The same for who names one either way: one that has gone, by its id. */
  agentCalled(id: AgentId): string {
    return this.agentLabelIfOpen(id) ?? id;
  }

  setAgentSession(id: AgentId, sessionId: SessionId): void {
    this.requireAgent(id).setSession(sessionId);
  }

  setAgentsWritten(ids: ReadonlySet<AgentId>): void {
    const changed = this.agents.filter((agent) =>
      agent.setWritten(ids.has(agent.id)),
    );
    if (changed.length > 0) this.bumpRevision();
  }

  declineAgentQuestion(id: AgentId, requestId: RequestId | undefined): void {
    this.agent(id)?.declineQuestion(requestId);
  }

  agentLaunchAt(id: AgentId, step?: AgentLaunchStep): void {
    const agent = this.requireAgent(id);
    if (agent.launchAt(step ?? firstLaunchStep(this.workspaceForAgent(id)!)))
      this.bumpRevision();
  }

  agentLaunchFailed(id: AgentId, failure: AgentFailure): void {
    this.requireAgent(id).launchFailed(failure);
    this.bumpRevision();
  }

  agentLaunchStays(id: AgentId): void {
    this.requireAgent(id).launchStays();
    this.bumpRevision();
  }

  agentLaunched(id: AgentId, profile: AgentProfile): void {
    this.requireAgent(id).launched(profile);
    this.bumpRevision();
  }

  restoreAgent(record: AgentRestoreRecord): void {
    const workspace = this.requireWorkspace(record.workspaceId);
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
   * Another profile numbers it as an Agent started from it would be; the same
   * profile (its arguments read again) keeps its number.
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

  setAgentMeta(id: AgentId, key: string, value: string | undefined): void {
    if (this.requireAgent(id).setMeta(key, value)) {
      this.followShown();
      this.bumpRevision();
    }
  }

  /**
   * Only DevHub takes an Agent out (`releaseTerminalAgents`), and leaves its
   * Workspace as it is.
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
   * What already runs in the old container is the next task's to let go of
   * (`toolchainFor` answers the new one from its next call).
   */
  setWorkspaceContainer(
    id: WorkspaceId,
    container: ContainerAttachment | undefined,
  ): void {
    if (this.requireWorkspace(id).setContainer(container)) this.bumpRevision();
  }

  /**
   * Put a Workspace under the orchestrator's management (`workspace manage`,
   * the Sidebar's Manage with Orchestrator), or take it out
   * (`AutoClosePorts.release`). Taking it out takes its Agents out too: a
   * Workspace holding a managed Agent is a managed Workspace
   * (`managedWithItsAgents`), so leaving them managed would leave it there.
   * Putting it under management leaves its Agents as they are: which of them
   * the orchestrator is held to watch is said of each Agent.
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
   * Set an Agent's status, and raise its unread mark if it wanted you: the one
   * place that does, since both the status and the selection live here. The
   * reason recorded is the status it moved into, so the Sidebar can say *why*
   * without a second vocabulary.
   */
  setAgentStatus(
    id: AgentId,
    status: AgentStatus,
    failure: AgentFailure | undefined = undefined,
  ): void {
    const agent = this.requireAgent(id);
    // A working spell that was not work (`turnFor`) ends owing nothing: the
    // mark the Agent had stays as it was. A group turn is read in the group,
    // whose tab says so (`docs/group-chat.md`).
    const attention =
      wantsAttention(agent.status, status) && agent.turnFor === undefined;
    // Reading the Agent is what retires its last refusal. A reading that itself
    // says the Agent is failing puts that failure in its pane instead.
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
   * Put an Agent back in the unread pile by hand: having looked at something is
   * a decision, and so is deciding you have not finished with it. The reason is
   * whatever the Agent is doing now, because that is what you are choosing to
   * be reminded of.
   */
  markAgentUnread(id: AgentId): void {
    const agent = this.requireAgent(id);
    if (agent.setUnread(agent.status)) {
      this.bumpRevision();
    }
  }

  /**
   * Whether the person can see this Agent right now: its pane is on screen,
   * *and* the window is in front, which is why an Agent that finishes while
   * DevHub is behind the browser is still owed a look.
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
    return this.taskInView() === id;
  }

  /**
   * The task open over the board while the Orchestrator row is selected: its
   * page, or its node's popover.
   */
  taskInView(): TaskId | undefined {
    if (!this.onOrchestrator()) return undefined;
    const view = this.orchestratorViewValue;
    if (view.kind === "task") return view.id;
    const node = popoverOf(view);
    return node?.kind === "task" ? node.id : undefined;
  }

  private visibleAgentIds(): readonly AgentId[] {
    if (!this.windowFocusedValue) return [];
    return this.workspaceList.flatMap((workspace) => {
      const pages = this.pages(workspace.id);
      return this.panesOnScreen(workspace.id).flatMap(
        (pane) => agentIn(pages, pane.id, this.orchestratorAgentId) ?? [],
      );
    });
  }

  /**
   * Coming back to a visible Agent is reading it: the same event as opening
   * one, arriving the other way round.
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
   * Clear the unread mark on whatever is being looked at. Returns whether
   * anything actually changed.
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
      const workspace = this.workspace(observation.workspaceId);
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

  terminalsOnScreen(workspaceId: WorkspaceId): ReadonlySet<PtyId> {
    const pages = this.pages(workspaceId);
    return new Set(
      this.panesOnScreen(workspaceId).flatMap(({ pageId }) => {
        const { content } = pageOf(pages, pageId);
        return content.kind === "terminal" ? [content.ptyId] : [];
      }),
    );
  }

  /**
   * The panes of a Workspace's tree being looked at: DevHub is in front,
   * the tree is on screen (the Workspace selected) — and they are its
   * current tab, the zoomed one alone while one is.
   */
  private panesOnScreen(workspaceId: WorkspaceId): readonly PaneNode[] {
    if (!this.windowFocusedValue || this.showing !== workspaceId) return [];
    const tab = tabOnScreen(this.layout(workspaceId));
    return tab === undefined ? [] : panesSeen(tab);
  }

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

  /** `reason` is for Back and Forward. */
  selectContext(context: NavigationContext, reason?: NavigationReason): void {
    context = this.shownAs(context);
    this.ensureContextExists(context);
    const changed = this.arriveAt(context);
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
    if (context.kind === "orchestrator") {
      const own = this.orchestratorWorkspaceId;
      const layout = own === undefined ? undefined : this.layout(own);
      const locked = lockedTab(layout);
      if (own !== undefined && layout !== undefined && locked !== undefined)
        this.arrangeLayout(own, selectTab(layout, locked.id));
    }
    // Being at an Agent is its place having the keys, and it is the one this
    // Workspace comes back to. Recorded whether or not the selection moves, so
    // re-selecting the Agent you are already in still answers the question.
    if (context.kind === "agent") {
      const owner = this.agent(context.agentId)?.workspaceId;
      if (owner !== undefined) {
        const pages = this.pages(owner);
        const page = pageOfAgent(pages, context.agentId);
        const pane = page && paneHolding(pages.layout, page.id);
        if (pages.layout !== undefined && pane !== undefined)
          this.arrangeLayout(owner, focusPane(pages.layout, pane.id));
        else
          this.arrange(
            owner,
            openPage(
              pages,
              newPage({ kind: "agent", agentId: context.agentId }),
              { kind: "tab", focus: true },
            ).now,
          );
        this.lastAgentByWorkspace.set(owner, context.agentId);
      }
    }
    const next: NavigationSelection = { context };
    const moved = !sameSelection(this.selectionValue, next);
    this.selectionValue = next;
    // Re-selecting what is already selected still reads it: an Agent marked
    // unread by hand while it was on screen is read again by clicking it.
    const readAgent = this.readVisibleAgent();
    const readTerminals = this.readVisibleTerminals();
    return moved || readAgent || readTerminals;
  }

  /**
   * A place, and back again: Scratch or the Orchestrator screen
   * (`TogglePlace`).
   *
   * Off the place it writes down the whole selection and goes there; on the
   * place it goes back to what it wrote down. The way back is used once and
   * then forgotten, so a second jump out is what decides where the next jump
   * back lands.
   *
   * A way back whose workspace or Agent has been closed is not replaced by a
   * guess: the chord does nothing.
   */
  togglePlace(place: TogglePlace): void {
    const target: NavigationContext =
      place === "scratch"
        ? { kind: "workspace", workspaceId: this.scratchId }
        : { kind: "orchestrator" };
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

  selectedWorkspace(): Workspace | undefined {
    return selectedWorkspace({
      workspaces: this.workspaceList,
      orchestratorWorkspaceId: this.orchestratorWorkspaceId,
      selection: this.selectionValue,
    });
  }

  selectedWorkspaceId(): WorkspaceId | undefined {
    return this.selectedWorkspace()?.id;
  }

  get keepAwake(): boolean {
    return this.keepAwakeValue;
  }

  setKeepAwake(on: boolean): boolean {
    if (this.keepAwakeValue === on) return false;
    this.keepAwakeValue = on;
    this.bumpRevision();
    return true;
  }

  private forgetLayout(workspaceId: WorkspaceId): void {
    for (const held of this.besideWorkspaces) held.delete(workspaceId);
  }

  private facesIn(workspace: Workspace): PageFaces {
    const said = this.faces(workspace.id);
    const faces = pagesOf(this.pages(workspace.id)).map(
      ({ id, content }): readonly [PageId, PageFace] => {
        const agentId =
          content.kind === "agent"
            ? content.agentId
            : content.kind === "leader"
              ? this.orchestratorAgentId
              : undefined;
        const label =
          (agentId && this.agent(agentId)?.name) ??
          (content.kind === "leader"
            ? ORCHESTRATOR_NAME
            : (said[id]?.label ?? ""));
        return [id, { label, glyph: said[id]?.glyph ?? content.kind }];
      },
    );
    return Object.fromEntries(faces);
  }

  /** But of its Agents' pages (`WorkspaceSnapshot.faces` has all). */
  faces(workspaceId: WorkspaceId): PageFaces {
    return this.facesValue.get(workspaceId) ?? NO_FACES;
  }

  /** As main's pane layer says them, their one writer. */
  setFaces(workspaceId: WorkspaceId, faces: PageFaces): void {
    if (this.workspace(workspaceId) === undefined) return;
    if (sameFaces(this.faces(workspaceId), faces)) return;
    this.facesValue.set(workspaceId, faces);
    this.bumpRevision();
  }

  private touchesOf(workspaceId: WorkspaceId) {
    return this.touchesValue.get(workspaceId) ?? NO_TOUCHES;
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
  touchPage(workspaceId: WorkspaceId, pageId: PageId, agentId: AgentId): void {
    if (this.agent(agentId) === undefined) return;
    const before = this.touchesOf(workspaceId);
    if (before[pageId] === agentId) return;
    this.touchesValue.set(workspaceId, { ...before, [pageId]: agentId });
    this.bumpRevision();
  }

  toucherOf(workspaceId: WorkspaceId, pageId: PageId): AgentId | undefined {
    return this.touchesOf(workspaceId)[pageId];
  }

  /** The person has a Workspace's pages of a kind (they took the browser): no Agent touches them. */
  handOverPages(workspaceId: WorkspaceId, kind: PageKind): void {
    const { pages } = this.pages(workspaceId);
    if (
      this.keepTouches(
        workspaceId,
        (pageId) => pages[pageId]?.content.kind !== kind,
      )
    )
      this.bumpRevision();
  }

  /** Whether any is gone. */
  private keepTouches(
    workspaceId: WorkspaceId,
    stays: (pageId: PageId, agentId: AgentId) => boolean,
  ): boolean {
    const before = entriesIn(this.touchesOf(workspaceId));
    const kept = before.filter(([pageId, agentId]) => stays(pageId, agentId));
    if (kept.length === before.length) return false;
    this.touchesValue.set(workspaceId, Object.fromEntries(kept));
    return true;
  }

  private untouch(which: (agentId: AgentId) => boolean): boolean {
    let changed = false;
    for (const workspaceId of this.touchesValue.keys())
      if (this.keepTouches(workspaceId, (_page, agentId) => !which(agentId)))
        changed = true;
    return changed;
  }

  /** The page that shows the terminal. */
  terminalPage(ptyId: PtyId): PageOf<"terminal"> | undefined {
    for (const { id } of this.workspaces) {
      const page = pageOfPty(this.pages(id), ptyId);
      if (page !== undefined) return page;
    }
    return undefined;
  }

  /** The Workspace whose page it is. */
  workspaceWithPage(pageId: PageId): Workspace | undefined {
    return this.workspaces.find(
      ({ id }) => this.pages(id).pages[pageId] !== undefined,
    );
  }

  /**
   * A Workspace's pages and their layout, with every Agent where it is now
   * (`seated`): an Agent that came, went or is shown elsewhere is seated as
   * they are read.
   */
  pages(workspaceId: WorkspaceId): WorkspacePages {
    const workspace = this.workspace(workspaceId);
    if (workspace === undefined) return NO_PAGES;
    const was = this.pagesValue.get(workspaceId) ?? NO_PAGES;
    const now = seated(
      was,
      new Map(
        workspace.agents.map(
          (agent) => [agent.id, this.seatOf(agent)] as const,
        ),
      ),
      this.lockedTabOf(workspaceId),
    );
    if (now !== was) this.pagesValue.set(workspaceId, now);
    return now;
  }

  layout(workspaceId: WorkspaceId): WorkspaceLayout | undefined {
    return this.pages(workspaceId).layout;
  }

  /**
   * Whether Agent `agent` is a page of its Workspace's tree: the leader is in
   * its locked tab, and one with a parent is in its parent's conversation.
   */
  isPage(agent: Agent): boolean {
    return (
      agent.id !== this.orchestratorAgentId &&
      this.parentOfAgent(agent) === undefined
    );
  }

  private seatOf(agent: Agent): AgentSeat {
    if (!this.isPage(agent)) return "elsewhere";
    return isOwnSession(agent.meta) || isClosing(agent) ? "may" : "pane";
  }

  /**
   * The Orchestrator row's Workspace has one locked tab, its first: the board
   * and whoever leads (`docs/orchestrator.md`). At a start of DevHub the saved
   * layout is there before main has said which Workspace that is: the tab
   * stays as it was saved, its widths with it.
   */
  private lockedTabOf(workspaceId: WorkspaceId): LockedTab {
    if (workspaceId === this.orchestratorWorkspaceId)
      return { kind: "own", name: ORCHESTRATOR_NAME };
    return { kind: this.orchestratorValue === undefined ? "unsaid" : "none" };
  }

  /** The one write of a Workspace's pages. */
  private arrange(workspaceId: WorkspaceId, pages: WorkspacePages): void {
    this.pagesValue.set(workspaceId, pages);
    if (pages.layout !== undefined) this.layoutEndedValue.delete(workspaceId);
    this.keepTouches(
      workspaceId,
      (pageId) => pages.pages[pageId] !== undefined,
    );
  }

  private arrangeLayout(
    workspaceId: WorkspaceId,
    layout: WorkspaceLayout,
  ): void {
    this.arrange(workspaceId, laidOut(this.pages(workspaceId), layout));
  }

  private setLayout(workspaceId: WorkspaceId, layout: WorkspaceLayout): void {
    this.setPages(workspaceId, laidOut(this.pages(workspaceId), layout));
  }

  layoutEnded(workspaceId: WorkspaceId): string | undefined {
    return this.layout(workspaceId) === undefined
      ? this.layoutEndedValue.get(workspaceId)
      : undefined;
  }

  /**
   * A Workspace's pages arranged by their own layer: what the person or an
   * Agent did to its panes, or a page that came or went. `ended`: why nothing is
   * laid out, where its programs were not seen to end.
   */
  setPages(
    workspaceId: WorkspaceId,
    pages: WorkspacePages,
    ended?: string,
  ): void {
    if (this.workspace(workspaceId) === undefined) {
      fail(DomainErrorCode.InvalidId);
    }
    const why = pages.layout === undefined ? ended : undefined;
    const was = this.pages(workspaceId);
    if (
      was.layout === pages.layout &&
      was.pages === pages.pages &&
      this.layoutEnded(workspaceId) === why
    )
      return;
    this.arrange(workspaceId, pages);
    if (why === undefined) this.layoutEndedValue.delete(workspaceId);
    else this.layoutEndedValue.set(workspaceId, why);
    this.followFocusedPlace(workspaceId);
    // A tab turned to, or a pane zoomed, while it is on screen is looked at.
    this.readVisibleTerminals();
    this.readVisibleAgent();
    this.bumpRevision();
  }

  restorePages(pages: ReadonlyMap<WorkspaceId, WorkspacePages>): void {
    for (const [workspaceId, one] of pages) {
      if (this.workspace(workspaceId) !== undefined)
        this.arrange(workspaceId, one);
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
   * The selection is the Workspace on screen and its focused page: its Agent,
   * or the Workspace itself for any other kind.
   */
  private followFocusedPlace(workspaceId: WorkspaceId): void {
    const context = this.selectionValue.context;
    if (this.selectedWorkspaceId() !== workspaceId) return;
    const pages = this.pages(workspaceId);
    const { layout } = pages;
    const pane = focusedPane(layout);
    const agentId = pane && agentIn(pages, pane.id, undefined);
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
    // Another tab on screen is another place to come back to.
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
        (!workspace.opened && this.layout(workspace.id) !== undefined))
    );
  }

  /**
   * The Workspace whose tree the content area holds: none where the selection
   * has none (the Orchestrator's row with no Workspace at its folder yet) or it
   * is not `showable`, and its own state says why.
   */
  get showing(): WorkspaceId | undefined {
    const id = this.selectedWorkspaceId();
    const workspace = id === undefined ? undefined : this.workspace(id);
    return workspace !== undefined && this.showable(workspace) ? id : undefined;
  }

  agentExited(id: AgentId): void {
    const workspace = this.requireWorkspace(this.requireAgent(id).workspaceId);
    const before = tabOrder([this.rowsOf(workspace.id)]);
    workspace.removeAgent(id);
    this.untouch((agentId) => agentId === id);
    this.repairSelection(before);
    this.bumpRevision();
  }

  /**
   * Every row of the Sidebar, in the order it is drawn (`tabOrder`).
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
    return tabOrder(drawn.map((id) => this.rowsOf(id)));
  }

  rowsOf(id: WorkspaceId): TabbedWorkspace {
    return {
      id,
      agents: this.requireWorkspace(id).agents.map((agent) => ({
        id: agent.id,
        ...this.parentIn(agent),
      })),
    };
  }

  private parentIn(agent: Agent): Pick<AgentSnapshot, "parentId"> {
    const parentId = this.parentOfAgent(agent);
    return parentId === undefined ? {} : { parentId };
  }

  /**
   * The selection, after something was removed from under it: it lands by the
   * one rule (`landingTab`; `docs/window-and-pages.md`, "A close asks once,
   * then acts"), and is left where it is when it did not go.
   *
   * `before` is the rows of the thing the removed row belonged to, as they
   * stood before the removal: an Agent's Workspace's own (`agentExited`), or,
   * for a Workspace, every row as drawn (`tabs`). A Workspace closes with no
   * Agents left: they are removed first, each by the same rule.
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
    if (ordinaryWorkspace(id, this)) return undefined;
    // Today's folder is what Scratch *is*; it stops being Scratch at midnight,
    // not by being closed. The Orchestrator row's Workspace is that row, and
    // the row has no close.
    return id === this.scratchId
      ? DomainErrorCode.ScratchCannotClose
      : DomainErrorCode.OrchestratorCannotClose;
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
    const index = this.indexOf(id);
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

  closeWorkspaceForPersistence(
    id: WorkspaceId,
    drawn: readonly WorkspaceId[],
  ): WorkspaceCloseRollback {
    const index = this.indexOf(id);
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
    this.refuseDuplicate(rollback.workspace);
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

  /** One row for each id and each folder: `workspace`, about to be a row, may be neither's again. */
  private refuseDuplicate(workspace: Workspace): void {
    if (this.workspace(workspace.id)) fail(DomainErrorCode.DuplicateWorkspace);
    if (workspaceAt(this.workspaceList, workspace) !== undefined)
      fail(DomainErrorCode.DuplicateWorkspaceRoot);
  }

  private indexOf(id: WorkspaceId): number {
    const index = this.workspaceList.findIndex(
      (workspace) => workspace.id === id,
    );
    if (index < 0) fail(DomainErrorCode.UnknownWorkspace);
    return index;
  }

  relocateWorkspace(id: WorkspaceId, location: WorkspaceLocation): void {
    const workspace = this.requireWorkspace(id);
    if (workspace.state.kind !== "unavailable") {
      fail(DomainErrorCode.WorkspaceNotUnavailable);
    }
    if (this.otherAt(id, location) !== undefined) {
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

  /** The row, not `id`'s, that has the folder `location` already. */
  otherAt(id: WorkspaceId, location: WorkspaceLocation): Workspace | undefined {
    const key = locationKey(location);
    return this.workspaceList.find((one) => one.id !== id && one.key === key);
  }

  /**
   * The folder of Workspace `id`, which was being opened, is `location`:
   * answers with the Workspace that has it, which is that one, unless another
   * row has the folder already (it was asked for by another of its names).
   * Then what was put in the new row goes to that one, and the new one goes.
   */
  workspaceOpened(id: WorkspaceId, location: WorkspaceLocation): WorkspaceId {
    const row = this.requireWorkspace(id);
    const there = this.otherAt(id, location);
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
    this.managedWithItsAgents(there);
    if (selected)
      this.selectContext(
        context.kind === "agent"
          ? context
          : { kind: "workspace", workspaceId: there.id },
      );
    this.bumpRevision();
    return there.id;
  }

  workspaceOpeningFailed(id: WorkspaceId, detail: string): void {
    if (this.requireWorkspace(id).openingFailed(detail)) {
      this.bumpRevision();
    }
  }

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

  contextExists(context: NavigationContext): boolean {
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

  private bumpRevision(): void {
    this.revision += 1;
  }

  private recordSelection(): boolean {
    const next = this.place(this.selectionValue);
    const cursor = this.history.current;
    // The first tab laid out in a Workspace recorded with nothing in it
    // is that Workspace on screen (`samePlace`) and still an entry of its
    // own: once its panes are gone the Workspace with nothing laid out is
    // a place to come back to again, and it is the earlier entry.
    if (
      cursor.tabId === undefined &&
      next.tabId !== undefined &&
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
      ...this.pages(workspace.id),
      layoutEnded: this.layoutEnded(workspace.id),
      faces: this.facesIn(workspace),
      touches: this.touchesOf(workspace.id),
      agents: workspace.agents.map((agent) => ({
        ...said(agent, SHOWN_OF_AGENT),
        ...said(agent.reading, SHOWN_OF_READING),
        ...this.parentIn(agent),
      })),
    }));
  }

  /**
   * Every Workspace's label, by id, in one pass: the shortest that tells it
   * apart.
   *
   * Scratch is called Scratch, and this is the one place that says so. It is
   * called that only while it is today's folder, and takes no part in the
   * collisions either way, since nothing else is called Scratch. The
   * Orchestrator row's Workspace is called Orchestrator by the same rule.
   */
  private labels(
    orchestratorId: WorkspaceId | undefined = this.orchestratorWorkspaceId,
  ): ReadonlyMap<WorkspaceId, string> {
    const out = new Map<WorkspaceId, string>();
    // Only a group of two or more needs the path above it, and only among
    // themselves.
    const byBasename = new Map<string, Workspace[]>();
    for (const workspace of this.workspaceList) {
      if (workspace.id === this.scratchId) out.set(workspace.id, SCRATCH_NAME);
      else if (workspace.id === orchestratorId)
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

function firstLaunchStep(workspace: Workspace): AgentLaunchStep {
  return isThisMachine(workspace.machine) ? "starting" : "connecting";
}
