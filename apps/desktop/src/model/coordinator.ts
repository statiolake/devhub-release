/**
 * The application coordinator: the only place domain transitions are combined
 * with adapter-facing operations.
 *
 * **Nothing here performs an effect**, which is the reason this is a state
 * machine and not a pile of async functions. It emits one, tagged with a
 * token, and waits for a completion carrying that exact token. A stale answer
 * to a superseded operation is rejected rather than applied to whatever is
 * current. A new id is not an effect: making one changes nothing outside the
 * model, so the coordinator asks its `Mint` and has it at once.
 *
 * What it emits waits, in order, until main takes it (`take`), which it does
 * after each dispatch and each completion (`Operations`).
 */

import type { RootUnreadable } from "./close.js";
import type { MachineId } from "./machineId.js";
import type { SessionId, AgentId, AgentProfileId, WorkspaceId } from "./ids.js";
import {
  agentRestart,
  closingInterruptsNothing,
  interruptsNothing,
  type Agent,
  type AgentReconciliation,
} from "./agent.js";
import { DomainError, DomainErrorCode } from "./domainError.js";
import {
  locationKey,
  relocatedOnSameMachine,
  workspaceLocation,
  type WorkspaceLocation,
} from "./location.js";
import { Workspace } from "./workspace.js";
import type { AgentFailureCode } from "./agentFailure.js";
import type { AgentProfile } from "./agentProfile.js";
import type { AgentStatus } from "./agentStatus.js";
import { isClosing } from "./close.js";
import { obstacleSaid } from "./resumeObstacle.js";
import {
  closeInspectionProjection,
  asksBeforeClose,
  type CloseInspectionInputs,
  type CloseInspectionProjection,
  type ResourceInspection,
} from "./closeInspection.js";
import { agentFailureSummary } from "./agentFailureWords.js";
import { closeFailureLabel } from "./closeFailureWords.js";
import type { AppErrorWire } from "../ipc/failure.js";
import type { StartModel } from "./agentModel.js";
import {
  errorWireAt,
  failureText,
  NamedFailure,
  namedFailureAt,
  stateNotSaved,
  withDetail,
  withSummary,
} from "./failure.js";
import { agentRefusal, domainRefusal } from "./wire.js";
import {
  AppModel,
  type AppSnapshot,
  type WorkspaceCloseRollback,
} from "./appModel.js";
import {
  StaleCompletion,
  requestedLocation,
  requestedPath,
  type AgentLaunchResult,
  type AgentCloseResult,
  type AppReadiness,
  type ConfirmationId,
  type ConfirmationOutcomePurpose,
  type DetachReason,
  type IntentOutcome,
  type OperationId,
  type OperationToken,
  type ProviderEvent,
  type RequestedPath,
  type RequestedWorkspaceLocation,
  type UserIntent,
  type WorkspaceCloseResult,
  type WorktreeDisposition,
} from "./intents.js";
import {
  OperationLedger,
  Remembered,
  type CloseRequest,
  type Launch,
  type OpenAsk,
  type Operation,
} from "./operationLedger.js";
import type { WorktreeWanted } from "./worktrees.js";
import { bothRead, type Reason } from "./refusal.js";

/** What the coordinator asks an adapter to do. It never does it itself. */
export type Effect =
  | { readonly kind: "detach"; readonly reason: DetachReason }
  | {
      readonly kind: "resolve_workspace_path";
      readonly token: OperationToken;
      /**
       * The place as it was asked for, machine and all.
       *
       * It is resolved on that machine, so the root a Workspace has is
       * canonical where the Workspace is.
       */
      readonly location: RequestedWorkspaceLocation;
      /** The worktree the place is, to be found or made first (`open_folder`). */
      readonly worktree?: WorktreeWanted;
    }
  /**
   * A Workspace was closed before it was open: what was under way for it
   * ends, and so do the launches of the Agents it had.
   */
  | {
      readonly kind: "leave_opening";
      readonly agentIds: readonly AgentId[];
      /** Its opening, if it is under way: to be ended, whatever it comes to. */
      readonly resolving: OperationToken | undefined;
    }
  | {
      readonly kind: "resolve_agent_profile";
      readonly token: OperationToken;
      readonly workspaceId: WorkspaceId;
      readonly profileId: AgentProfileId;
      /** Appended to the resolved profile's arguments, for this Agent only. */
      readonly extraArgs: readonly string[];
      /**
       * The session this Agent resumes, if it resumes one. Main spells it the
       * way the profile's CLI is told, after `extraArgs`.
       */
      readonly resume: SessionId | undefined;
      /** The model over the profile's own, if the start names one (`agentModel.ts`). */
      readonly model?: StartModel;
    }
  | {
      readonly kind: "launch_agent";
      readonly token: OperationToken;
      readonly workspaceId: WorkspaceId;
      readonly agentId: AgentId;
      readonly profile: AgentProfile;
    }
  | {
      readonly kind: "inspect_workspace";
      readonly token: OperationToken;
      readonly workspaceId: WorkspaceId;
      /** What the close does with its folder: what goes with it is read too. */
      readonly worktree: WorktreeDisposition;
    }
  | {
      /** Also of what is left of an Agent the model no longer has. */
      readonly kind: "close_agent";
      readonly token: OperationToken;
      readonly agentId: AgentId;
    }
  /** Start an Agent's CLI again on its session, under its host (`restart_agent`). */
  | {
      readonly kind: "restart_agent";
      readonly token: OperationToken;
      readonly agentId: AgentId;
      /**
       * A switch of profile (`restart_agent` with one): the Agent's profile
       * in the model is the new one already, and what it was on besides its
       * profile (an account it was moved to) is the old one's.
       */
      readonly switchesProfile?: true;
    }
  | {
      readonly kind: "reconcile_agents";
      readonly token: OperationToken;
      /** The machine this round is about. One round, one tmux server. */
      readonly machine: MachineId;
    }
  | {
      readonly kind: "reconcile_agent";
      readonly token: OperationToken;
      readonly agentId: AgentId;
    }
  | {
      readonly kind: "close_workspace";
      readonly token: OperationToken;
      readonly workspaceId: WorkspaceId;
      readonly worktree: WorktreeDisposition;
      /** The commits no branch has that whoever closes it was told go with it. */
      readonly looseCommits: ResourceInspection;
      /** Write the Editor's unsaved files before anything is stopped. */
      readonly save: boolean;
    }
  | { readonly kind: "persist_state"; readonly token: OperationToken };

/** The effect of one kind: what whoever carries it out is handed, whole. */
export type EffectOf<Kind extends Effect["kind"]> = Extract<
  Effect,
  { kind: Kind }
>;

export type CoordinatorEvent =
  | { readonly kind: "snapshot"; readonly snapshot: AppSnapshot }
  | { readonly kind: "effect"; readonly effect: Effect }
  | { readonly kind: "error"; readonly error: NamedFailure }
  | { readonly kind: "operation_completed"; readonly token: OperationToken };

/**
 * What an Agent is asked about before it is done to it, because it stops the
 * Agent's CLI where it stands: closing it, and restarting it (which starts
 * it again on the same session). Both are asked about on the one rule,
 * `interruptsNothing`.
 */
type AgentEffect =
  | { readonly kind: "close" }
  /** With `profile`: a switch of profile (`restart_agent`'s). */
  | { readonly kind: "restart"; readonly profile?: AgentProfile };

/** The question the sheet asks about `act` on `agentId`. */
function confirmationOf(
  agentId: AgentId,
  act: AgentEffect,
): ConfirmationOutcomePurpose {
  switch (act.kind) {
    case "close":
      return { kind: "agent_close", agentId };
    case "restart":
      return { kind: "agent_restart", agentId };
  }
}

/** What is done once the person says yes (`AppCoordinator.ask`). */
type Question =
  | {
      readonly kind: "agent";
      readonly agentId: AgentId;
      readonly act: AgentEffect;
    }
  | {
      readonly kind: "workspace_close";
      readonly workspaceId: WorkspaceId;
      readonly worktree: WorktreeDisposition;
      readonly inspection: CloseInspectionProjection;
    };

/** A question the person has been asked and has not answered. */
type OpenQuestion = Question & {
  readonly confirmationId: ConfirmationId;
};

/**
 * The one error a close that did not finish becomes: which step gave up and
 * why, in the words the Workspace's row and pane say it in.
 */
function closeFailedError(
  failed: Extract<WorkspaceCloseResult, { kind: "failed" }>,
): NamedFailure {
  return domainRefusal(
    DomainErrorCode.WorkspaceClosingFailed,
    closeFailureLabel(failed),
  );
}

/**
 * What a request the coordinator refused is thrown as: the refusal itself, or
 * a `DomainError` its model threw in the words it is shown in. Anything else
 * is not a refusal and is thrown on untouched.
 */
function refusal(raw: unknown): NamedFailure | StaleCompletion {
  if (raw instanceof NamedFailure || raw instanceof StaleCompletion) return raw;
  if (raw instanceof DomainError) return domainRefusal(raw.code);
  throw raw;
}

/**
 * What whoever waits for a Workspace is told when the person closed it before
 * it was open: they know, so it is drawn nowhere.
 */
function closedUnopened(): NamedFailure {
  return new NamedFailure({
    ...withSummary(
      errorWireAt("request_refused"),
      "開き終わる前に閉じられたため、ワークスペースは開いていません。必要なら、もう一度開いてください。",
    ),
    reported: true,
  });
}

/**
 * The Workspaces in the order the Sidebar draws them, Scratch first.
 *
 * Read by the model whenever a Workspace is removed, because where the
 * selection lands after a Workspace's close is the row that followed it on
 * screen (`AppModel.repairSelection`; an Agent's close lands inside its own
 * Workspace and needs no order). The order is git's grouping laid under the
 * person's arrangement, which the model does not know, so the projection
 * hands it in: `drawnWorkspaceOrder` in `wire.ts`, read with main's
 * repository status — the same order every page and every chord reads.
 */
export type DrawnOrder = (snapshot: AppSnapshot) => readonly WorkspaceId[];

/**
 * Where a new id comes from: a random one in main, a known one in a test.
 * Every call gives one nothing has had.
 */
export interface Mint {
  workspaceId(): WorkspaceId;
  agentId(): AgentId;
  confirmationId(): ConfirmationId;
}

export class AppCoordinator {
  /** What was emitted since the last `take`, oldest first. */
  private emitted: CoordinatorEvent[] = [];
  private readonly operations = new OperationLedger();
  private confirmations: OpenQuestion[] = [];
  /**
   * The closes whose Agent went by itself, by the generation each was begun
   * in: its answer, when it comes, is of an Agent that is gone, as it asked.
   */
  private readonly exitedCloses = new Remembered<number, AgentId>();
  private readinessValue: AppReadiness = "starting";
  private detached: DetachReason | undefined;

  constructor(
    readonly model: AppModel,
    private readonly drawnOrder: DrawnOrder,
    private readonly mint: Mint,
  ) {
    this.emit({ kind: "snapshot", snapshot: model.snapshot() });
  }

  /** The Workspaces as the Sidebar draws them now. See `DrawnOrder`. */
  private drawn(): readonly WorkspaceId[] {
    return this.drawnOrder(this.model.snapshot());
  }

  snapshot(): AppSnapshot {
    return this.model.snapshot();
  }

  get readiness(): AppReadiness {
    return this.readinessValue;
  }

  markReady(): void {
    this.readinessValue = "ready";
  }

  /**
   * Everything emitted since the last call, oldest first. Taking empties it:
   * there is one reader (`Operations`), and a page that needs where
   * things stand reads the snapshot.
   */
  take(): readonly CoordinatorEvent[] {
    const events = this.emitted;
    this.emitted = [];
    return events;
  }

  // ---------------------------------------------------------------- dispatch

  /** Do `intent` as operation `id`, an identity of its own, or refuse it. */
  dispatchUser(intent: UserIntent, id: OperationId): IntentOutcome {
    if (this.detached !== undefined) {
      return { kind: "detached", snapshot: this.snapshot() };
    }
    try {
      return this.dispatchNewIntent(intent, id);
    } catch (raw) {
      // Thrown and not also emitted: whoever catches it decides where it is
      // drawn, and an `error` event as well was a second route to the screen.
      // The event is for failures nobody is waiting on (a close that failed
      // a step, a save that degraded).
      throw refusal(raw);
    }
  }

  /** Take what an effect came to, against the operation it is for. */
  acceptProviderEvent(event: ProviderEvent): IntentOutcome {
    try {
      return this.applyProviderEvent(event);
    } catch (raw) {
      // Thrown and not also emitted, as in `dispatchUser`.
      throw refusal(raw);
    }
  }

  private dispatchNewIntent(
    intent: UserIntent,
    id: OperationId,
  ): IntentOutcome {
    const beforeRevision = this.model.snapshot().revision;
    switch (intent.type) {
      case "select_context":
        this.model.selectContext(intent.context, intent.reason);
        break;
      case "navigate_history":
        this.model.navigateHistory(intent.direction);
        break;
      case "show_orchestrator_view":
        this.model.showOrchestratorView(intent.view, intent.reason);
        break;
      case "leave_orchestrator_view":
        this.model.leaveOrchestratorView();
        break;
      case "toggle_place":
        this.model.togglePlace(intent.place);
        break;
      case "note_interaction":
        this.model.noteInteraction();
        break;
      case "adopt_scratch_day":
        this.model.adoptScratchDay(
          new Workspace(intent.workspaceId, intent.location),
        );
        break;
      case "place_smart_buttons":
        this.model.placeSmartButtons(intent.spot);
        break;
      case "resize_sidebar":
        this.model.setSidebarWidth(intent.width);
        break;
      case "reorder_workspaces":
        this.model.setWorkspaceOrder(intent.order);
        break;
      case "reorder_agents":
        this.model.setAgentOrder(intent.workspaceId, intent.order);
        break;
      case "toggle_sidebar":
        this.model.toggleSidebar();
        break;
      case "terminal_zoom":
        this.model.zoomTerminal(intent.direction);
        break;
      case "open_folder":
        return this.openFolder(intent, beforeRevision, id);
      case "new_window": {
        if (intent.path !== undefined) {
          // A path given to a new window is the person's own open.
          return this.resolveFolder(
            { kind: "local", path: intent.path },
            undefined,
            {
              kind: "folder",
              ask: {
                select: { reason: undefined },
                managed: false,
                byPerson: true,
              },
              worktree: false,
            },
            id,
          );
        }
        this.model.selectContext({
          kind: "workspace",
          workspaceId: this.model.scratchWorkspaceId,
        });
        break;
      }
      case "retry_workspace":
        return this.beginWorkspaceRetry(intent.workspaceId, id);
      case "workspace_root_unreadable":
        return this.markWorkspaceRootUnreadable(
          intent.workspaceId,
          intent.reason,
          beforeRevision,
          id,
        );
      case "locate_workspace":
        return this.beginWorkspaceRelocation(
          intent.workspaceId,
          intent.path,
          id,
        );
      case "create_agent":
        return this.beginLaunch(
          {
            workspaceId: intent.workspaceId,
            profileId: intent.profileId,
            ask: {
              extraArgs: intent.extraArgs ?? [],
              ...(intent.resume === undefined ? {} : { resume: intent.resume }),
              ...(intent.model === undefined ? {} : { model: intent.model }),
              stays: intent.focus !== "none",
            },
            name: intent.name,
            meta: intent.meta,
            unfocused: intent.focus === "none",
            place: intent.place,
            at: intent.at,
          },
          id,
        );
      case "retry_agent_launch":
        return this.retryLaunch(intent.agentId, id);
      case "workspace_opening_step": {
        // A step of an opening that is over, or of a Workspace closed meanwhile.
        const { workspaceId, step } = intent;
        if (this.model.workspace(workspaceId)?.state.kind === "under_way")
          this.model.workspaceOpeningAt(workspaceId, step);
        return this.unsavedOutcome(beforeRevision);
      }
      case "agent_launch_step": {
        // A step of a launch that is over, or of an Agent closed meanwhile.
        if (this.model.agent(intent.agentId)?.launch?.kind === "under_way")
          this.model.agentLaunchAt(intent.agentId, intent.step);
        return this.unsavedOutcome(beforeRevision);
      }
      case "rename_agent":
        this.model.renameAgent(intent.agentId, intent.name);
        break;
      case "reset_agent_name":
        this.model.resetAgentName(intent.agentId);
        break;
      case "set_agent_profile":
        this.model.switchAgentProfile(intent.agentId, intent.profile);
        break;
      case "set_agent_meta":
        this.model.setAgentMeta(intent.agentId, intent.key, intent.value);
        break;
      case "set_agent_managed":
        this.model.setAgentManaged(intent.agentId, intent.managed);
        break;
      case "set_workspace_container":
        this.model.setWorkspaceContainer(intent.workspaceId, intent.container);
        break;
      case "set_workspace_managed":
        this.model.setWorkspaceManaged(intent.workspaceId, intent.managed);
        break;
      case "set_automatic_action":
        this.model.setAgentAutomaticAction(
          intent.agentId,
          intent.actionId,
          intent.automatic,
        );
        break;
      case "request_close_agent":
        return intent.force === true
          ? this.forceAgentAct(intent.agentId, { kind: "close" }, id)
          : this.askAbout(intent.agentId, { kind: "close" }, id);
      case "confirm_close_agent":
        return this.confirmAgentAct(intent.confirmationId, "close", id);
      case "restart_agent":
        // Refused before anything is asked: a question about a restart that
        // cannot happen is one nobody can answer.
        this.restartable(intent.agentId, intent.profile);
        return this.askAbout(
          intent.agentId,
          intent.profile === undefined
            ? { kind: "restart" }
            : { kind: "restart", profile: intent.profile },
          id,
        );
      case "confirm_restart_agent":
        return this.confirmAgentAct(intent.confirmationId, "restart", id);
      case "mark_agent_unread":
        this.model.markAgentUnread(intent.agentId);
        break;
      case "reconcile_agent":
        return this.requestAgentReconcile(id, intent.agentId);
      case "reconcile_agents":
        return this.requestAgentsReconcile(id, intent.machine);
      case "request_close_workspace":
        return this.closeWorkspace(
          intent.workspaceId,
          intent.worktree,
          intent.byPerson === true,
          id,
        );
      case "confirm_close_workspace":
        return this.confirmWorkspaceClose(
          intent.confirmationId,
          intent.save === true,
          id,
        );
      case "window_focus_changed":
        this.model.setWindowFocused(intent.focused);
        break;
      case "orchestrator_assigned":
        this.model.setOrchestratorAgent(intent.agentId);
        break;
      case "orchestrator_root_resolved":
        this.model.setOrchestratorRoot(intent.root);
        break;
      case "agents_observed": {
        const { observations } = intent;
        // Written down is what a start of DevHub reads back: what an Agent
        // does from call to call is a snapshot and never a save.
        const kept = () =>
          observations.map(({ agentId }) => this.model.agent(agentId)?.unread);
        const before = kept();
        this.model.reconcileAgents({ observations, exited: [] });
        const after = kept();
        if (after.every((each, index) => each === before[index]))
          return this.unsavedOutcome(beforeRevision);
        break;
      }
      case "agents_written":
        this.model.setAgentsWritten(intent.agentIds);
        return this.unsavedOutcome(beforeRevision);
      case "terminal_activity_observed": {
        this.model.observeTerminalActivity(intent.workspaces);
        // Not persisted: the reading is live tmux state, rebuilt by the first
        // round after a launch (`terminalActivity.ts`), so a change to it is
        // a snapshot and never a save.
        return this.unsavedOutcome(beforeRevision);
      }
      case "page_touched":
      case "pages_handed_over": {
        if (intent.type === "page_touched")
          this.model.touchPage(
            intent.workspaceId,
            intent.of,
            intent.page,
            intent.agentId,
          );
        else this.model.handOverPages(intent.workspaceId, intent.of);
        // Not persisted: a touch lasts a turn.
        return this.unsavedOutcome(beforeRevision);
      }
      case "terminal_labels_set": {
        this.model.setTerminalLabels(
          intent.workspaceId,
          intent.labels,
          intent.looks,
        );
        // Not persisted: the facts are the PTY server's, read again after a
        // launch, so a change is a snapshot and never a save.
        return this.unsavedOutcome(beforeRevision);
      }
      case "terminal_layout_set":
        this.model.setTerminalLayout(
          intent.workspaceId,
          intent.layout,
          intent.ended,
        );
        break;
      case "keep_awake": {
        this.model.setKeepAwake(intent.on);
        // Not persisted (`AppModel.keepAwakeValue`): a snapshot, never a save.
        return this.unsavedOutcome(beforeRevision);
      }
      case "window_closed":
        return this.detach("window_closed");
      case "quit":
        return this.detach("quit");
    }
    // The cases that end here changed the model, and that is all they do.
    return this.transitionOutcome(beforeRevision, id);
  }

  private transitionOutcome(
    beforeRevision: number,
    id: OperationId,
  ): Extract<IntentOutcome, { kind: "noop" | "updated" }> {
    const outcome = this.unsavedOutcome(beforeRevision);
    if (outcome.kind === "updated") this.queuePersist(id);
    return outcome;
  }

  /**
   * The outcome of a change that is not written down: how far something on
   * its way is, what is read again after a start, what lasts a turn.
   */
  private unsavedOutcome(
    beforeRevision: number,
  ): Extract<IntentOutcome, { kind: "noop" | "updated" }> {
    const snapshot = this.snapshot();
    if (snapshot.revision === beforeRevision) {
      return { kind: "noop", snapshot };
    }
    this.emit({ kind: "snapshot", snapshot });
    return { kind: "updated", snapshot };
  }

  // ------------------------------------------------------------- reconcile

  requestAgentReconcile(id: OperationId, agentId: AgentId): IntentOutcome {
    this.operations.refuseSecond(id);
    this.agentNamed(agentId);
    this.supersede(
      this.operations.filter(
        "reconcile_agent",
        (one) => one.agentId === agentId,
      ),
    );
    const token = this.operations.begin(
      { kind: "reconcile_agent", agentId },
      id,
    );
    this.emitEffect({ kind: "reconcile_agent", token, agentId });
    return this.deferred(id);
  }

  requestAgentsReconcile(id: OperationId, machine: MachineId): IntentOutcome {
    this.operations.refuseSecond(id);
    this.supersede(
      this.operations.filter(
        "reconcile_agents",
        (one) => one.machine === machine,
      ),
    );
    const token = this.operations.begin(
      { kind: "reconcile_agents", machine },
      id,
    );
    this.emitEffect({ kind: "reconcile_agents", token, machine });
    return this.deferred(id);
  }

  /**
   * Drop the rounds whose answers no longer describe the model.
   *
   * Each is announced as completed: something asked for it and is waiting on
   * the answer, and would otherwise wait its whole deadline to be told that
   * time ran out.
   */
  private supersede(rounds: readonly OperationToken[]): void {
    for (const token of rounds) {
      this.operations.end(token);
      this.emit({ kind: "operation_completed", token });
    }
  }

  /** Every machine's round and every Agent's: the model under them has moved. */
  private supersedeRounds(ofAgent?: AgentId): void {
    this.supersede([
      ...this.operations.filter("reconcile_agents", () => true),
      ...this.operations.filter(
        "reconcile_agent",
        (one) => ofAgent === undefined || one.agentId === ofAgent,
      ),
    ]);
  }

  // ------------------------------------------------------------- beginnings

  /**
   * Open a place, whichever machine it is on.
   *
   * There is one door because there is one act, and one path through it.
   * A place is resolved on the machine it is on: `realpath`ed and stat'ed
   * there, so the root a Workspace carries is that machine's canonical name
   * for the folder.
   *
   * That is so of an ssh place too: `$HOME` on a NAS is `/home/x` and
   * canonically `/volume1/home/x`, and by the rule that a root which
   * canonicalises elsewhere is a different directory, every session created
   * there under the path as typed would be refused as a conflict.
   *
   * An ssh place asked for by its whole path has its row from here on
   * (`openRow`): its machine may be long in answering. So has a worktree,
   * which may be made first, under the path it is expected at. One that is
   * open, or has its row already, is that one, but not for a worktree: which
   * branch is in the folder is git's to say. For any other, everything after
   * the place is known — duplicate detection, selection, persistence — is
   * written once, in `openResolved`.
   */
  private openFolder(
    intent: Extract<UserIntent, { type: "open_folder" }>,
    beforeRevision: number,
    id: OperationId,
  ): IntentOutcome {
    const { location, worktree } = intent;
    const place =
      (location.kind === "ssh" || worktree !== undefined) &&
      location.path.startsWith("/")
        ? workspaceLocation(location)
        : undefined;
    const there =
      place === undefined
        ? undefined
        : this.model.rows.find((one) => one.key === locationKey(place));
    if (
      place === undefined ||
      there?.state.kind === "unavailable" ||
      (there !== undefined &&
        worktree !== undefined &&
        there.ask?.worktree?.branch !== worktree.branch)
    ) {
      return this.resolveFolder(
        location,
        worktree,
        {
          kind: "folder",
          ask: {
            select: intent.focus === "none" ? "no" : { reason: intent.reason },
            managed: intent.managed === true,
            byPerson: intent.byPerson === true,
          },
          worktree: worktree !== undefined,
        },
        id,
      );
    }
    if (this.isClosingAt(locationKey(place))) {
      throw domainRefusal(DomainErrorCode.DuplicateWorkspaceRoot);
    }
    const workspaceId = there?.id ?? this.mint.workspaceId();
    const ask = {
      ...(worktree === undefined ? {} : { worktree }),
      stays: intent.focus !== "none",
    };
    if (there === undefined) {
      const added = new Workspace(workspaceId, place, ask);
      // Only a Workspace this open adds is managed.
      added.setManaged(intent.managed === true);
      this.model.addWorkspace(added);
    } else there.askedAgain(ask);
    // Opened by the person explicitly: listed among their rows until closed.
    if (intent.byPerson === true) this.model.pinWorkspace(workspaceId);
    if (intent.focus !== "none")
      this.model.selectContext(
        { kind: "workspace", workspaceId },
        intent.reason,
      );
    return there === undefined || there.state.kind === "failed"
      ? this.openRow(workspaceId, id)
      : { ...this.transitionOutcome(beforeRevision, id), workspaceId };
  }

  /** Open the Workspace that has its row, for the first time or again. */
  private openRow(workspaceId: WorkspaceId, id: OperationId): IntentOutcome {
    const { location, ask } = this.workspaceNamed(workspaceId);
    this.model.workspaceOpeningAt(workspaceId);
    this.emit({ kind: "snapshot", snapshot: this.snapshot() });
    return this.resolveFolder(
      requestedLocation(location),
      ask?.worktree,
      { kind: "row", workspaceId },
      id,
    );
  }

  private resolveFolder(
    location: RequestedWorkspaceLocation,
    worktree: WorktreeWanted | undefined,
    of: Extract<Operation, { kind: "resolve_workspace_path" }>["of"],
    id: OperationId,
  ): IntentOutcome {
    const token = this.operations.begin(
      { kind: "resolve_workspace_path", of },
      id,
    );
    this.emitEffect({
      kind: "resolve_workspace_path",
      token,
      location,
      ...(worktree === undefined ? {} : { worktree }),
    });
    return this.deferred(id);
  }

  /**
   * Whether a Workspace at the place `key` (`locationKey`: two hosts'
   * `/src/api` are two places) is closed and its save not answered yet: it
   * may be put back there.
   */
  private isClosingAt(key: string): boolean {
    return (
      this.operations.filter(
        "persist_state",
        ({ closed }) => closed?.workspace.key === key,
      ).length > 0
    );
  }

  /**
   * The folder is not there. The workspace becomes `unavailable`, which is
   * the state the content area already draws with Retry, Locate… and Close.
   *
   * A workspace on its way out is left alone: `closing` is a state the model
   * refuses operations in, and a close that has already failed keeps its own
   * diagnostic — "the folder is missing" is not a better answer than "this
   * step did not finish" to the question of what to do next.
   */
  private markWorkspaceRootUnreadable(
    workspaceId: WorkspaceId,
    reason: RootUnreadable,
    beforeRevision: number,
    id: OperationId,
  ): IntentOutcome {
    const workspace = this.workspaceNamed(workspaceId);
    if (
      workspace.state.kind === "available" ||
      workspace.state.kind === "unavailable"
    ) {
      this.model.markWorkspaceUnavailable(workspaceId, reason);
    }
    return this.transitionOutcome(beforeRevision, id);
  }

  private beginWorkspaceRetry(
    workspaceId: WorkspaceId,
    id: OperationId,
  ): IntentOutcome {
    const workspace = this.workspaceNamed(workspaceId);
    switch (workspace.state.kind) {
      case "available":
        throw domainRefusal(DomainErrorCode.WorkspaceNotUnavailable);
      case "unavailable":
        return this.beginWorkspaceRelocation(
          workspaceId,
          requestedPath(workspace.root),
          id,
        );
      // Pressed twice: it is being tried.
      case "under_way":
        return { kind: "noop", snapshot: this.snapshot(), workspaceId };
      case "failed":
        return this.openRow(workspaceId, id);
    }
  }

  private beginWorkspaceRelocation(
    workspaceId: WorkspaceId,
    path: RequestedPath,
    id: OperationId,
  ): IntentOutcome {
    const workspace = this.workspaceNamed(workspaceId);
    if (workspace.state.kind !== "unavailable") {
      throw domainRefusal(DomainErrorCode.WorkspaceNotUnavailable);
    }
    // On the machine the Workspace is already on. Re-pointing a Workspace at a
    // folder cannot move it to another computer, and a relocation resolved
    // here would be this Mac answering about a path that is a host's.
    return this.resolveFolder(
      requestedLocation(relocatedOnSameMachine(workspace.location, path)),
      undefined,
      { kind: "relocation", workspaceId },
      id,
    );
  }

  /**
   * Launch an Agent: its id is made here, and the Agent is in the model once
   * its profile is known, which main answers from the settings at once.
   */
  private beginLaunch(launch: Launch, id: OperationId): IntentOutcome {
    const workspace = this.workspaceNamed(launch.workspaceId);
    if (!workspace.canCreateAgent) {
      throw domainRefusal(DomainErrorCode.WorkspaceUnavailable);
    }
    return this.resolveLaunch(this.mint.agentId(), launch, id, launch);
  }

  /**
   * Launch again an Agent whose launch failed, in this run or before it. Its
   * profile is read again: what the person changed in the settings since is
   * what they try.
   */
  private retryLaunch(agentId: AgentId, id: OperationId): IntentOutcome {
    const agent = this.agentNamed(agentId);
    // Pressed twice, or it has started since: there is nothing to try again.
    if (agent.ask === undefined || agent.launch?.kind !== "failed") {
      return { kind: "noop", snapshot: this.snapshot() };
    }
    if (!this.workspaceAllowsAgentCreation(agent.workspaceId)) {
      throw domainRefusal(DomainErrorCode.WorkspaceUnavailable);
    }
    const outcome = this.resolveLaunch(
      agentId,
      {
        workspaceId: agent.workspaceId,
        profileId: agent.profile.id,
        ask: agent.ask,
      },
      id,
    );
    this.model.agentLaunchAt(agentId);
    this.emit({ kind: "snapshot", snapshot: this.snapshot() });
    return outcome;
  }

  private resolveLaunch(
    agentId: AgentId,
    {
      workspaceId,
      profileId,
      ask,
    }: Pick<Launch, "workspaceId" | "profileId" | "ask">,
    id: OperationId,
    launch?: Launch,
  ): IntentOutcome {
    const token = this.operations.begin(
      {
        kind: "resolve_agent_profile",
        workspaceId,
        agentId,
        ...(launch === undefined ? {} : { launch }),
      },
      id,
    );
    this.emitEffect({
      kind: "resolve_agent_profile",
      token,
      workspaceId,
      profileId,
      extraArgs: ask.extraArgs,
      resume: ask.resume,
      ...(ask.model === undefined ? {} : { model: ask.model }),
    });
    return this.deferred(id);
  }

  /**
   * Close an Agent, or restart it, asking first only if that would interrupt
   * anything: both stop its CLI where it stands, and the turn it is in, the
   * question it is holding and the subagents and background tasks it started
   * stop with it.
   *
   * `interruptsNothing` is the whole of the rule and it lives in one place — the
   * same one the workspace close reads, so "this Agent is busy" cannot mean
   * two things. An Agent sitting at its prompt is closed, or restarted,
   * where it stands: a question whose answer is always yes is what teaches
   * people to dismiss the ones that matter. A close also ends its loop and its
   * goal, a message not delivered and a draft with no session to go on with,
   * which a restart leaves (`closingInterruptsNothing`).
   */
  private askAbout(
    agent: AgentId,
    act: AgentEffect,
    id: OperationId,
  ): IntentOutcome {
    const free =
      act.kind === "close" ? closingInterruptsNothing : interruptsNothing;
    if (free(this.agentNamed(agent))) {
      return this.doAgentAct(agent, act, id);
    }
    return this.ask({ kind: "agent", agentId: agent, act });
  }

  /**
   * Ask the person before `question` is done. The intent that carries the
   * id given here is the yes; no is never being answered.
   *
   * One open question per subject: a newer one about the same Agent or
   * Workspace replaces the one before it.
   */
  private ask(question: Question): IntentOutcome {
    const confirmationId = this.mint.confirmationId();
    this.confirmations = this.confirmations.filter((open) =>
      question.kind === "agent"
        ? !(open.kind === "agent" && open.agentId === question.agentId)
        : !(
            open.kind === "workspace_close" &&
            open.workspaceId === question.workspaceId
          ),
    );
    this.confirmations.push({ ...question, confirmationId });
    return {
      kind: "confirmation_required",
      confirmationId,
      snapshot: this.snapshot(),
      purpose:
        question.kind === "agent"
          ? confirmationOf(question.agentId, question.act)
          : {
              kind: "workspace_close",
              inspection: question.inspection,
              worktree: question.worktree,
            },
    };
  }

  /** `act` done without `askAbout`'s question, which was asked elsewhere. */
  private forceAgentAct(
    agent: AgentId,
    act: AgentEffect,
    id: OperationId,
  ): IntentOutcome {
    this.agentNamed(agent);
    return this.doAgentAct(agent, act, id);
  }

  /** The answer to `askAbout`'s question: `act` is the one it asked about. */
  private confirmAgentAct(
    confirmation: ConfirmationId,
    act: AgentEffect["kind"],
    id: OperationId,
  ): IntentOutcome {
    const index = this.confirmations.findIndex(
      (pending) =>
        pending.kind === "agent" &&
        pending.act.kind === act &&
        pending.confirmationId === confirmation,
    );
    if (index < 0) {
      throw namedFailureAt("invalid_intent");
    }
    const [state] = this.confirmations.splice(index, 1);
    if (state.kind !== "agent") {
      throw namedFailureAt("invalid_intent");
    }
    return this.doAgentAct(state.agentId, state.act, id);
  }

  private doAgentAct(
    agent: AgentId,
    act: AgentEffect,
    id: OperationId,
  ): IntentOutcome {
    switch (act.kind) {
      case "close":
        return this.startAgentClose(agent, id);
      case "restart":
        return this.startAgentRestart(agent, id, act.profile);
    }
  }

  /**
   * Agent `agentId`, when it can be restarted: it is there, and `agentRestart`
   * says so — the one rule, which the pane and the Sidebar offer by too. A
   * refusal says why.
   */
  private restartable(agentId: AgentId, profile?: AgentProfile): void {
    const agent = this.agentNamed(agentId);
    // A switch of profile stays on its CLI: the session is that CLI's.
    if (profile !== undefined && profile.kind !== agent.profile.kind) {
      throw domainRefusal(
        DomainErrorCode.InvalidAgentControlTransition,
        obstacleSaid({
          kind: "profile_cli_mismatch",
          profile: profile.displayName,
          ran: agent.profile.kind,
          runs: profile.kind,
        }),
      );
    }
    const restart = agentRestart(agent);
    if (restart.kind === "refused") {
      throw domainRefusal(
        DomainErrorCode.InvalidAgentControlTransition,
        restart.reason,
      );
    }
  }

  /**
   * Actually restart it. The one second half, whether or not anything was
   * asked. A switch of profile is the model's first, so the CLI started
   * again is started from it (the host reads the Agent's profile at each
   * start); it is written down with the restart's
   * completion, and a restart that failed leaves it switched, its next
   * Restart Session starting the new profile again.
   */
  private startAgentRestart(
    agent: AgentId,
    id: OperationId,
    profile?: AgentProfile,
  ): IntentOutcome {
    const token = this.operations.begin(
      {
        kind: "restart_agent",
        agentId: agent,
        switched: profile !== undefined,
      },
      id,
    );
    if (profile !== undefined) {
      this.model.switchAgentProfile(agent, profile);
      this.emit({ kind: "snapshot", snapshot: this.snapshot() });
    }
    this.emitEffect({
      kind: "restart_agent",
      token,
      agentId: agent,
      ...(profile === undefined ? {} : { switchesProfile: true }),
    });
    return this.deferred(id);
  }

  /**
   * Actually close it. The one second half, whether or not anything was asked,
   * and whether or not the close before it failed.
   */
  private startAgentClose(agentId: AgentId, id: OperationId): IntentOutcome {
    this.model.beginAgentClose(agentId);
    this.closeAgent(agentId, id);
    this.emit({ kind: "snapshot", snapshot: this.snapshot() });
    return this.deferred(id);
  }

  /**
   * Ask the Agent's host to end whatever there is of it: of one the model has,
   * whose close is running, or of one it no longer has.
   */
  private closeAgent(agentId: AgentId, id: OperationId): void {
    this.emitEffect({
      kind: "close_agent",
      token: this.operations.begin({ kind: "close_agent", agentId }, id),
      agentId,
    });
  }

  private beginWorkspaceInspection(
    request: CloseRequest,
    id: OperationId,
  ): IntentOutcome {
    const token = this.operations.begin(
      { kind: "inspect_workspace", request },
      id,
    );
    this.emitEffect({
      kind: "inspect_workspace",
      token,
      workspaceId: request.workspaceId,
      worktree: request.worktree,
    });
    return this.deferred(id);
  }

  private confirmWorkspaceClose(
    confirmation: ConfirmationId,
    save: boolean,
    id: OperationId,
  ): IntentOutcome {
    const index = this.confirmations.findIndex(
      (pending) =>
        pending.kind === "workspace_close" &&
        pending.confirmationId === confirmation,
    );
    if (index < 0) {
      throw namedFailureAt("invalid_intent");
    }
    const [state] = this.confirmations.splice(index, 1);
    if (state.kind !== "workspace_close") {
      throw namedFailureAt("invalid_intent");
    }
    return this.startClose(
      { workspaceId: state.workspaceId, worktree: state.worktree },
      state.inspection,
      id,
      save,
    );
  }

  /**
   * Close a Workspace. One function, one act, first attempt or fifth.
   *
   * **1. Ask everything first; do nothing until it is answered.** The busy-Agent
   * confirmation, the dirty-worktree three-way (answered before the close is
   * asked for at all, and carried here as `worktree`) and what becomes of the
   * Editor's unsaved files are all resolved before the first destructive
   * step. Cancel any of them and nothing has changed.
   *
   * **2. Then run a fixed sequence of idempotent steps**, each of which treats
   * "already gone" as success: write the Editor's unsaved files where the
   * person said so (not all written: nothing closes), stop the Workspace's Agent sessions, close its
   * own tmux session, dispose its workbench view, remove the worktree if it is
   * one and the answer was delete, forget the Workspace in the model, persist
   * once. A `kill-session` on a session somebody killed from outside is done,
   * not failed; so is a view whose renderer already died, and a worktree
   * folder that is not there.
   *
   * **3. Nothing about a close is persisted while it runs.** There is no
   * progress record, no resumable midpoint and no persisted `closing` state —
   * resuming a close from a persisted midpoint was itself the source of the
   * errors. A state file written by an older build that names a close comes
   * back as an ordinary open Workspace: it was never closed.
   *
   * **4. Failure is visible and final for that attempt.** A step that fails —
   * an unreachable tmux socket, a `git worktree remove` that errors, an unload
   * ask that runs out of time — stops the close there. The row stays, and one
   * failure names the step and the cause. The steps already done stay done;
   * because they are idempotent, the next attempt repeats them and finds them
   * done. There is no "resume" and no separate failed state: a Workspace is
   * either open — possibly with a last-failure note on it — or gone.
   *
   * **5. One deadline per external call**, so a hung process cannot hang the
   * close forever. A deadline that is hit is a step failure like any other.
   */
  private closeWorkspace(
    workspaceId: WorkspaceId,
    worktree: WorktreeDisposition,
    byPerson: boolean,
    id: OperationId,
  ): IntentOutcome {
    const workspace = this.workspaceNamed(workspaceId);
    const refused = this.model.closeRefusal(workspaceId);
    if (refused !== undefined) {
      throw domainRefusal(refused);
    }
    // Two references hold a Workspace open: the person's (`pinned`) and the
    // orchestrator's (`managed`). The person closing it in the window lets
    // go of theirs; it is closed for real only when nothing else holds it,
    // and until then it stays under the Orchestrator row.
    if (byPerson && workspace.pinned && workspace.managed) {
      const beforeRevision = this.model.snapshot().revision;
      this.model.unpinWorkspace(workspaceId);
      return this.transitionOutcome(beforeRevision, id);
    }
    return workspace.opened
      ? this.beginWorkspaceInspection({ workspaceId, worktree }, id)
      : this.leaveOpening(workspace, id);
  }

  /**
   * Close a Workspace that is not open: nothing of it runs, so there is
   * nothing to ask, and it goes at once. What was under
   * way for it, and for its Agents, ends behind it (`leave_opening`).
   */
  private leaveOpening(workspace: Workspace, id: OperationId): IntentOutcome {
    const beforeRevision = this.model.snapshot().revision;
    const agentIds = workspace.agents.map((agent) => agent.id);
    this.dropWorkspaceQuestions(workspace.id);
    for (const agentId of agentIds) this.model.agentExited(agentId);
    this.forgetRow(workspace.id);
    this.emitEffect({
      kind: "leave_opening",
      agentIds,
      resolving: this.operations.filter(
        "resolve_workspace_path",
        ({ of }) => of.kind === "row" && of.workspaceId === workspace.id,
      )[0],
    });
    return this.transitionOutcome(beforeRevision, id);
  }

  /** The row of a Workspace that is not open, and has no Agent, goes. */
  private forgetRow(workspaceId: WorkspaceId): void {
    this.model.closeWorkspace(workspaceId, this.drawn());
  }

  /**
   * A Workspace that could not be opened goes where nobody is to look at it:
   * a program asked for it, which was told why, nothing is in it, and it is
   * not on screen.
   */
  private forgetUnopened(workspaceId: WorkspaceId): boolean {
    const workspace = this.model.workspace(workspaceId);
    if (
      workspace?.state.kind !== "failed" ||
      workspace.ask?.stays === true ||
      workspace.agents.length > 0 ||
      this.model.selectedWorkspaceId() === workspaceId
    )
      return false;
    this.forgetRow(workspaceId);
    return true;
  }

  // ------------------------------------------------------------ completions

  private applyProviderEvent(event: ProviderEvent): IntentOutcome {
    switch (event.type) {
      case "workspace_path_resolved":
        return this.completeWorkspacePath(event.token, event.location);
      case "workspace_path_unresolved":
        return this.completeWorkspacePathUnresolved(event);
      case "workspace_inspection_completed":
        return this.completeWorkspaceInspection(
          event.token,
          event.workspaceId,
          event.inspection,
        );
      case "agent_close_completed":
        return this.completeAgentClose(
          event.token,
          event.agentId,
          event.result,
        );
      case "agent_restart_completed":
        return this.completeAgentRestart(event.token, event.agentId);
      case "workspace_close_completed":
        return this.completeWorkspaceClose(
          event.token,
          event.workspaceId,
          event.result,
        );
      case "profile_resolution_completed":
        return event.result.kind === "resolved"
          ? this.completeProfileResolved(
              event.token,
              event.workspaceId,
              event.result.profile,
            )
          : this.completeProfileUnresolved(
              event.token,
              event.workspaceId,
              event.result.code,
              event.result.reason,
            );
      case "agent_launch_completed":
        return this.completeAgentLaunch(
          event.token,
          event.agentId,
          event.result,
        );
      case "agents_reconciled":
        return this.completeAgentsReconcile(event.token, event.reconciliation);
      case "agent_status_changed":
        return this.reconcileAgent(event.token, event.agentId, event.status);
      case "agent_exited":
        return this.handleAgentExited(event.token, event.agentId);
      case "state_persisted":
        return this.completePersist(event.token);
      case "state_persistence_failed":
        return this.completePersistFailed(event.token, event.reason);
      case "operation_failed":
        return this.completeOperationFailed(event.token, event.failure);
    }
  }

  private completeAgentRestart(
    token: OperationToken,
    agentId: AgentId,
  ): IntentOutcome {
    const { switched } = this.operations.take(
      token,
      "restart_agent",
      (one) => one.agentId === agentId,
    );
    const snapshot = this.snapshot();
    this.emit({ kind: "operation_completed", token });
    // A switch of profile is written down once the CLI runs from it.
    if (switched) {
      this.queuePersist(token.operationId);
      return { kind: "updated", snapshot };
    }
    return { kind: "noop", snapshot };
  }

  private completeOperationFailed(
    token: OperationToken,
    failure: AppErrorWire,
  ): IntentOutcome {
    this.operations.end(token);
    throw new NamedFailure(failure);
  }

  private completeWorkspacePath(
    token: OperationToken,
    location: WorkspaceLocation,
  ): IntentOutcome {
    const { of } = this.operations.take(token, "resolve_workspace_path");
    switch (of.kind) {
      case "row":
        return this.rowOpened(token, of.workspaceId, location);
      case "relocation": {
        const { workspaceId } = of;
        this.model.relocateWorkspace(workspaceId, location);
        this.model.selectContext({ kind: "workspace", workspaceId });
        return this.changed(token);
      }
      case "folder":
        return this.openResolved(token, of.ask, location);
    }
  }

  /**
   * The folder of a Workspace that has its row is known: it is open, or the
   * one that has that folder already is what was asked for.
   */
  private rowOpened(
    token: OperationToken,
    row: WorkspaceId,
    location: WorkspaceLocation,
  ): IntentOutcome {
    if (this.model.workspace(row) === undefined) throw closedUnopened();
    const key = locationKey(location);
    const there = this.model.rows.find(
      (one) => one.id !== row && one.key === key,
    );
    if (this.isClosingAt(key) || isClosing(there)) {
      const refusal = domainRefusal(DomainErrorCode.DuplicateWorkspaceRoot);
      this.refuseRow(row, refusal, failureText(refusal), token.operationId);
    }
    const workspaceId = this.model.workspaceOpened(row, location);
    return { ...this.changed(token), workspaceId };
  }

  private completeWorkspacePathUnresolved({
    token,
    failure: wire,
    reason,
  }: Extract<
    ProviderEvent,
    { type: "workspace_path_unresolved" }
  >): IntentOutcome {
    const { of } = this.operations.take(token, "resolve_workspace_path");
    const failure = new NamedFailure(wire);
    if (of.kind !== "row") throw failure;
    const { workspaceId } = of;
    const workspace = this.model.workspace(workspaceId);
    if (workspace === undefined) throw closedUnopened();
    // By another of its folder's names, meanwhile (`openResolved`).
    if (workspace.opened) {
      this.emit({ kind: "operation_completed", token });
      return { kind: "noop", snapshot: this.snapshot(), workspaceId };
    }
    this.refuseRow(workspaceId, failure, reason, token.operationId);
  }

  /**
   * A Workspace that could not be opened says `reason` on its row, and so to
   * whoever asked; or its row goes, and `failure` is the asker's alone.
   */
  private refuseRow(
    workspaceId: WorkspaceId,
    failure: NamedFailure,
    reason: string,
    id: OperationId,
  ): never {
    this.model.workspaceOpeningFailed(workspaceId, reason);
    const gone = this.forgetUnopened(workspaceId);
    // It is kept from here, as an Agent whose launch failed is.
    if (!gone) this.queuePersist(id);
    this.emit({ kind: "snapshot", snapshot: this.snapshot() });
    if (gone) throw failure;
    const { summary } = errorWireAt("workspace_unavailable");
    throw new NamedFailure({
      ...withDetail(withSummary(failure.wire, summary), reason),
      reported: true,
    });
  }

  /** The place is known: select the Workspace on it, or make one. */
  private openResolved(
    token: OperationToken,
    ask: OpenAsk,
    location: WorkspaceLocation,
  ): IntentOutcome {
    const key = locationKey(location);
    if (this.isClosingAt(key)) {
      throw domainRefusal(DomainErrorCode.DuplicateWorkspaceRoot);
    }
    const existing = this.model.rows.find(
      (workspace) =>
        workspace.state.kind !== "unavailable" && workspace.key === key,
    );
    const beforeRevision = this.model.snapshot().revision;
    if (existing !== undefined && ask.byPerson)
      this.model.pinWorkspace(existing.id);
    const workspaceId = existing?.id ?? this.mint.workspaceId();
    if (existing === undefined) {
      const added = new Workspace(workspaceId, location);
      // Only a Workspace this open adds is managed: one that was open already
      // stays as it was.
      added.setManaged(ask.managed);
      // Opened by the person explicitly: listed among their rows until closed.
      added.setPinned(ask.byPerson);
      this.model.addWorkspace(added);
    } else if (!existing.opened) {
      this.model.workspaceOpened(existing.id, location);
    }
    // Opening a folder is choosing it, new or not. Unless a program asked:
    // then it is in the Sidebar, and nothing moves.
    if (ask.select !== "no")
      this.model.selectContext(
        { kind: "workspace", workspaceId },
        ask.select.reason,
      );
    return { ...this.settled([token], beforeRevision), workspaceId };
  }

  /**
   * The profile is known, so the Agent is made: in the model, on its row and
   * in its pane, and selected when the person asked for it. Its launch starts
   * (`launch_agent`) and says there how far it is. A launch tried again has
   * its Agent already.
   */
  private completeProfileResolved(
    token: OperationToken,
    workspaceId: WorkspaceId,
    profile: AgentProfile,
  ): IntentOutcome {
    const { agentId, launch } = this.takeResolution(token, workspaceId);
    const id = token.operationId;
    const made = this.model.agent(agentId);
    if (made === undefined) {
      // Closed meanwhile, or its Workspace began to close before there was an
      // Agent to end with it.
      if (
        launch === undefined ||
        !this.workspaceAllowsAgentCreation(workspaceId)
      )
        throw new StaleCompletion(id);
      this.model.addAgent(
        workspaceId,
        agentId,
        profile,
        launch.unfocused ? "none" : undefined,
        launch.name,
        launch.place,
        launch.meta,
        launch.ask,
        launch.at,
      );
      if (!launch.unfocused)
        this.model.selectContext({ kind: "agent", agentId });
    } else {
      if (profile.kind !== made.profile.kind) {
        this.refuseLaunch(
          agentId,
          "agent_profile_unavailable",
          bothRead(
            `「${profile.displayName}」はこのエージェントを作ったときと別の CLI のプロファイルになっています。閉じて、新しいエージェントを作ってください。`,
          ),
          id,
        );
      }
    }
    this.emit({ kind: "snapshot", snapshot: this.snapshot() });
    this.emitEffect({
      kind: "launch_agent",
      token: this.operations.begin({ kind: "launch_agent", agentId }, id),
      workspaceId,
      agentId,
      profile,
    });
    return this.deferred(id);
  }

  /**
   * A launch whose profile is not to be had, refused as the Agent port's
   * `agent_profile_unavailable` with its own sentence — and nothing else: the
   * Workspace is as available as it was, and no Agent was made. One tried
   * again keeps its Agent, saying this.
   */
  private completeProfileUnresolved(
    token: OperationToken,
    workspaceId: WorkspaceId,
    code: AgentFailureCode,
    reason: Reason,
  ): never {
    const { agentId, launch } = this.takeResolution(token, workspaceId);
    if (this.model.agent(agentId) !== undefined)
      this.refuseLaunch(agentId, code, reason, token.operationId);
    // Closed meanwhile: nobody waits for it.
    if (launch === undefined) throw new StaleCompletion(token.operationId);
    throw agentRefusal(code, reason);
  }

  /** The launch `token` asked for the profile of. */
  private takeResolution(
    token: OperationToken,
    workspaceId: WorkspaceId,
  ): Extract<Operation, { kind: "resolve_agent_profile" }> {
    return this.operations.take(
      token,
      "resolve_agent_profile",
      (one) => one.workspaceId === workspaceId,
    );
  }

  /**
   * A launch that failed: its Agent says why where it is, so the refusal its
   * asker is given is said there already; or it goes (`AgentAsk.stays`).
   */
  private refuseLaunch(
    agentId: AgentId,
    code: AgentFailureCode,
    reason: Reason | undefined,
    id: OperationId,
    /** What it was refused for the want of (`AppErrorWire.secret`). */
    secret?: string,
  ): never {
    if (this.model.agent(agentId)?.ask?.stays === true) {
      // Not with `secret`: it is this Agent that goes on once that is
      // registered, never the request made again.
      const error = agentRefusal(code, reason);
      this.model.agentLaunchFailed(agentId, {
        code,
        ...(reason === undefined ? {} : { reason }),
      });
      this.emit({ kind: "snapshot", snapshot: this.snapshot() });
      // It is kept from here, as an Agent that has started is.
      this.queuePersist(id);
      throw new NamedFailure({ ...error.wire, reported: true });
    }
    const workspace = this.model.workspaceForAgent(agentId);
    this.model.agentExited(agentId);
    this.supersedeRounds(agentId);
    if (workspace !== undefined) this.forgetUnopened(workspace.id);
    this.emit({ kind: "snapshot", snapshot: this.snapshot() });
    this.closeAgent(agentId, id);
    throw agentRefusal(code, reason, secret);
  }

  private completeAgentLaunch(
    token: OperationToken,
    agentId: AgentId,
    result: AgentLaunchResult,
  ): IntentOutcome {
    this.operations.take(
      token,
      "launch_agent",
      (one) => one.agentId === agentId,
    );
    const id = token.operationId;
    if (result.kind === "closed") {
      // By the person, or with its Workspace: they know, and whoever else
      // waits for it is told.
      throw new NamedFailure({
        ...withSummary(
          errorWireAt("request_refused"),
          `起動が終わる前に閉じられたため、エージェントは起動していません（エージェント ${agentId}）。必要なら、新しいエージェントを作ってください。`,
        ),
        reported: true,
      });
    }
    if (this.model.agent(agentId) === undefined) {
      // Gone some other way while it started: what there is of it is nobody's.
      this.closeAgent(agentId, id);
      throw new StaleCompletion(id);
    }
    if (result.kind === "failed")
      this.refuseLaunch(agentId, result.code, result.reason, id, result.secret);
    this.model.agentLaunched(agentId, result.profile);
    return { ...this.changed(token), agentId };
  }

  private completeAgentsReconcile(
    token: OperationToken,
    reconciliation: AgentReconciliation,
  ): IntentOutcome {
    this.takeRound(token, "reconcile_agents");
    for (const { agentId } of reconciliation.observations)
      this.agentNamed(agentId);
    for (const agentId of reconciliation.exited) this.agentNamed(agentId);
    const canceledCloses = reconciliation.exited.flatMap((agentId) =>
      this.cancelAgentCloseAfterExit(agentId),
    );
    const beforeRevision = this.model.snapshot().revision;
    this.model.reconcileAgents(reconciliation);
    return this.settled([...canceledCloses, token], beforeRevision);
  }

  private completeWorkspaceInspection(
    token: OperationToken,
    workspaceId: WorkspaceId,
    inspection: CloseInspectionInputs,
  ): IntentOutcome {
    const { request } = this.operations.take(
      token,
      "inspect_workspace",
      (one) => one.request.workspaceId === workspaceId,
    );
    if (!asksBeforeClose(inspection)) {
      return this.startClose(request, inspection, token.operationId);
    }

    const outcome = this.ask({
      kind: "workspace_close",
      workspaceId,
      worktree: request.worktree,
      inspection: closeInspectionProjection(
        workspaceId,
        this.model.workspaceLabel(workspaceId),
        inspection,
      ),
    });
    this.emit({ kind: "operation_completed", token });
    return outcome;
  }

  /**
   * Every question is answered. Hand the whole close to the environment.
   *
   * One effect, not one per step: the steps are fixed, ordered and idempotent,
   * so there is nothing for the model to decide between them and nothing worth
   * writing down while they run. `told` is what the answer was given to.
   */
  private startClose(
    request: CloseRequest,
    told: CloseInspectionInputs,
    id: OperationId,
    save = false,
  ): IntentOutcome {
    this.workspaceNamed(request.workspaceId);
    const token = this.operations.begin(
      { kind: "close_workspace", workspaceId: request.workspaceId },
      id,
    );
    try {
      this.model.beginWorkspaceClose(request.workspaceId);
    } catch (raw) {
      this.operations.end(token);
      throw refusal(raw);
    }
    this.dropWorkspaceQuestions(request.workspaceId);
    this.supersedeRounds();
    this.emit({ kind: "snapshot", snapshot: this.snapshot() });
    this.emitEffect({
      kind: "close_workspace",
      token,
      workspaceId: request.workspaceId,
      worktree: request.worktree,
      looseCommits: told.looseCommits,
      save,
    });
    return this.deferred(id);
  }

  /**
   * The close ended. Either the Agent goes, or its row says what stopped it
   * and the request is refused with what the port said.
   */
  private completeAgentClose(
    token: OperationToken,
    agentId: AgentId,
    result: AgentCloseResult,
  ): IntentOutcome {
    const naturalExit = this.exitedCloses.get(token.generation);
    if (naturalExit !== undefined) {
      if (naturalExit !== agentId || this.model.workspaceForAgent(agentId)) {
        throw new StaleCompletion(token.operationId);
      }
      this.emit({ kind: "operation_completed", token });
      return { kind: "noop", snapshot: this.snapshot() };
    }
    this.operations.take(
      token,
      "close_agent",
      (one) => one.agentId === agentId,
    );
    const outcome = this.agentCloseEnded(token, agentId, result);
    if (result.kind === "failed") {
      throw agentRefusal(result.code, result.reason);
    }
    return outcome;
  }

  /** What the end of a close changes of the Agent; nothing of one already gone. */
  private agentCloseEnded(
    token: OperationToken,
    agentId: AgentId,
    result: AgentCloseResult,
  ): IntentOutcome {
    if (this.model.agent(agentId) === undefined) {
      this.emit({ kind: "operation_completed", token });
      return { kind: "noop", snapshot: this.snapshot() };
    }
    if (result.kind === "closed") {
      this.model.agentExited(agentId);
      this.supersedeRounds(agentId);
    } else {
      this.model.markAgentCloseFailed(agentId, {
        step: "agents",
        diagnostic: "cleanup_failed",
        detail: result.reason?.shown ?? agentFailureSummary(result.code),
      });
    }
    return this.changed(token);
  }

  /**
   * The close ended. Either the Workspace goes, or one step is named.
   *
   * The last two steps are the model's own — forget the Workspace, persist
   * once — and they are here rather than in the environment because only the
   * model can do them. The Workspace is taken out with a rollback kept, so a
   * save that fails puts it back and says so rather than losing a row that is
   * still in the file.
   */
  private completeWorkspaceClose(
    token: OperationToken,
    workspaceId: WorkspaceId,
    result: WorkspaceCloseResult,
  ): IntentOutcome {
    this.operations.take(
      token,
      "close_workspace",
      (one) => one.workspaceId === workspaceId,
    );

    if (result.kind === "failed") {
      const { kind: _, ...why } = result;
      this.model.markWorkspaceCloseFailed(workspaceId, why);
      const snapshot = this.snapshot();
      this.emit({ kind: "snapshot", snapshot });
      this.emit({ kind: "operation_completed", token });
      this.emit({ kind: "error", error: closeFailedError(result) });
      // Not close bookkeeping: the steps that did run changed the model — the
      // Agents they stopped are gone from it — and that is what is saved.
      this.queuePersist(token.operationId);
      return { kind: "updated", snapshot };
    }

    const workspace = this.model.workspace(workspaceId);
    if (!workspace) {
      throw new StaleCompletion(token.operationId);
    }
    for (const agent of [...workspace.agents]) {
      this.model.agentExited(agent.id);
    }
    const closed = this.model.closeWorkspaceForPersistence(
      workspaceId,
      this.drawn(),
    );
    const snapshot = this.snapshot();
    this.emit({ kind: "snapshot", snapshot });
    this.emit({ kind: "operation_completed", token });
    this.queuePersist(token.operationId, closed);
    return { kind: "deferred", operationId: token.operationId, snapshot };
  }

  private completePersist(token: OperationToken): IntentOutcome {
    this.operations.take(token, "persist_state");
    this.emit({ kind: "operation_completed", token });
    return { kind: "noop", snapshot: this.snapshot() };
  }

  /**
   * The save that was to make the close final did not happen.
   *
   * The Workspace comes back, and the close is a failure at its last step —
   * the same shape every other step's failure has. Nothing is remembered about
   * the steps that did run: they are idempotent, and the next attempt repeats
   * them.
   */
  private completePersistFailed(
    token: OperationToken,
    reason: string,
  ): IntentOutcome {
    const { closed } = this.operations.take(token, "persist_state");
    if (closed !== undefined) {
      this.model.rollbackWorkspaceClose(closed);
      this.model.markWorkspaceCloseFailed(closed.workspace.id, {
        step: "state",
        diagnostic: "cleanup_failed",
        detail: reason,
      });
    }
    const error = new NamedFailure(stateNotSaved(reason));
    this.emit({ kind: "snapshot", snapshot: this.snapshot() });
    this.emit({ kind: "error", error });
    this.emit({ kind: "operation_completed", token });
    return { kind: "persistence_degraded", snapshot: this.snapshot() };
  }

  private reconcileAgent(
    token: OperationToken,
    agentId: AgentId,
    status: AgentStatus,
  ): IntentOutcome {
    this.takeRound(token, "reconcile_agent", (one) => one.agentId === agentId);
    const beforeRevision = this.model.snapshot().revision;
    this.model.setAgentStatus(agentId, status);
    return this.settled([token], beforeRevision);
  }

  private handleAgentExited(
    token: OperationToken,
    agentId: AgentId,
  ): IntentOutcome {
    this.takeRound(token, "reconcile_agent", (one) => one.agentId === agentId);
    const canceledCloses = this.cancelAgentCloseAfterExit(agentId);
    const removed = this.model.workspaceForAgent(agentId) !== undefined;
    if (removed) {
      this.model.agentExited(agentId);
    }
    const snapshot = this.snapshot();
    if (removed) {
      this.emit({ kind: "snapshot", snapshot });
    }
    for (const close of canceledCloses) {
      this.emit({ kind: "operation_completed", token: close });
    }
    this.emit({ kind: "operation_completed", token });
    this.queuePersist(token.operationId);
    return removed ? { kind: "updated", snapshot } : { kind: "noop", snapshot };
  }

  // ------------------------------------------------------------- bookkeeping

  private cancelAgentCloseAfterExit(agentId: AgentId): OperationToken[] {
    const closes = this.operations.filter(
      "close_agent",
      (one) => one.agentId === agentId,
    );
    for (const token of closes) {
      this.operations.end(token);
      this.exitedCloses.set(token.generation, agentId);
    }
    this.confirmations = this.confirmations.filter(
      (pending) => !(pending.kind === "agent" && pending.agentId === agentId),
    );
    return closes;
  }

  /**
   * `take`, of a round. One something newer superseded is stale however long
   * ago that was: rounds are begun for as long as DevHub runs.
   */
  private takeRound<K extends "reconcile_agent" | "reconcile_agents">(
    token: OperationToken,
    kind: K,
    is?: (round: Extract<Operation, { kind: K }>) => boolean,
  ): void {
    if (!this.operations.holds(token))
      throw new StaleCompletion(token.operationId);
    this.operations.take(token, kind, is);
  }

  private deferred(
    id: OperationId,
  ): Extract<IntentOutcome, { kind: "deferred" }> {
    return { kind: "deferred", operationId: id, snapshot: this.snapshot() };
  }

  /** The end of `token`, which changed the model: said, and written down. */
  private changed(
    token: OperationToken,
  ): Extract<IntentOutcome, { kind: "updated" }> {
    const snapshot = this.snapshot();
    this.emit({ kind: "snapshot", snapshot });
    this.emit({ kind: "operation_completed", token });
    this.queuePersist(token.operationId);
    return { kind: "updated", snapshot };
  }

  /**
   * The end of `ended`, the last of them the one that was answered: said, and
   * written down where the model has changed since `beforeRevision`.
   */
  private settled(
    ended: readonly OperationToken[],
    beforeRevision: number,
  ): Extract<IntentOutcome, { kind: "noop" | "updated" }> {
    const snapshot = this.snapshot();
    const changed = snapshot.revision !== beforeRevision;
    if (changed) this.emit({ kind: "snapshot", snapshot });
    for (const token of ended)
      this.emit({ kind: "operation_completed", token });
    if (changed) this.queuePersist(ended[ended.length - 1]!.operationId);
    return { kind: changed ? "updated" : "noop", snapshot };
  }

  private workspaceNamed(id: WorkspaceId): Workspace {
    const workspace = this.model.workspace(id);
    if (!workspace) throw domainRefusal(DomainErrorCode.UnknownWorkspace);
    return workspace;
  }

  private agentNamed(id: AgentId): Agent {
    const agent = this.model.agent(id);
    if (!agent) throw domainRefusal(DomainErrorCode.UnknownAgent);
    return agent;
  }

  /** Whether an operation with this identity is still in flight. */
  hasPending(id: OperationId): boolean {
    return this.operations.get(id) !== undefined;
  }

  /** Whether operation `id` is launching an Agent now (`launch_agent`). */
  isLaunching(id: OperationId): boolean {
    return this.operations.get(id)?.kind === "launch_agent";
  }

  /**
   * Whoever asked for Agent `agentId` is answered now, before it has started:
   * its machine waits for the person. How it ends is theirs to see, on it.
   */
  launchAnswered(agentId: AgentId): IntentOutcome {
    if (this.model.agent(agentId) !== undefined)
      this.model.agentLaunchStays(agentId);
    return { kind: "updated", snapshot: this.snapshot(), agentId };
  }

  /**
   * Whether operation `id` ends in a time of its own, whatever a caller's
   * wait is: it says how it goes where the person looks (a launch on its
   * Agent, an opening on its Workspace), or git makes a worktree for it, in
   * the time a git command has.
   */
  hasOwnTime(id: OperationId): boolean {
    const found = this.operations.get(id);
    if (found?.kind === "resolve_workspace_path" && found.of.kind === "folder")
      return found.of.worktree;
    if (found?.kind === "resolve_agent_profile" && found.launch !== undefined)
      return found.launch.ask.stays;
    const agentId = this.agentOf(id);
    if (agentId !== undefined)
      return this.model.agent(agentId)?.ask?.stays === true;
    const row = this.rowOf(id);
    const ask = row === undefined ? undefined : this.model.workspace(row)?.ask;
    return ask?.stays === true || ask?.worktree !== undefined;
  }

  /** The Agent operation `id` is making, from the moment it is asked for. */
  agentOf(id: OperationId): AgentId | undefined {
    const found = this.operations.get(id);
    return found?.kind === "resolve_agent_profile" ||
      found?.kind === "launch_agent"
      ? found.agentId
      : undefined;
  }

  /**
   * The Workspace operation `id` is opening that has its row already, from
   * the moment it is asked for.
   */
  rowOf(id: OperationId): WorkspaceId | undefined {
    const found = this.operations.get(id);
    return found?.kind === "resolve_workspace_path" && found.of.kind === "row"
      ? found.of.workspaceId
      : undefined;
  }

  /**
   * Whether a close of `workspaceId` is under way: being inspected, or its
   * steps running. A question already on screen is not this — it waits for
   * the person, and is the picker's to know.
   */
  closeUnderway(workspaceId: WorkspaceId): boolean {
    return (
      isClosing(this.model.workspace(workspaceId)) ||
      this.operations.filter(
        "inspect_workspace",
        ({ request }) => request.workspaceId === workspaceId,
      ).length > 0
    );
  }

  private workspaceAllowsAgentCreation(workspaceId: WorkspaceId): boolean {
    return this.model.workspace(workspaceId)?.canCreateAgent ?? false;
  }

  /** The questions about a Workspace that is closing, or its Agents, are over. */
  private dropWorkspaceQuestions(workspaceId: WorkspaceId): void {
    this.confirmations = this.confirmations.filter((pending) =>
      pending.kind === "agent"
        ? this.model.workspaceForAgent(pending.agentId)?.id !== workspaceId
        : pending.workspaceId !== workspaceId,
    );
  }

  /**
   * Schedule the save that follows a mutation.
   *
   * One already under way as `id` is refused and the refusal goes on up: the
   * mutation and the save it needs are one act, and caught here it would leave
   * a change that exists only in memory.
   */
  private queuePersist(id: OperationId, closed?: WorkspaceCloseRollback): void {
    const token = this.operations.begin(
      { kind: "persist_state", ...(closed === undefined ? {} : { closed }) },
      id,
    );
    this.emitEffect({ kind: "persist_state", token });
  }

  private emitEffect(effect: Effect): void {
    this.emit({ kind: "effect", effect });
  }

  private emit(event: CoordinatorEvent): void {
    this.emitted.push(event);
  }

  private detach(reason: DetachReason): IntentOutcome {
    if (this.detached === undefined) {
      this.detached = reason;
      this.emitEffect({ kind: "detach", reason });
    }
    return { kind: "detached", snapshot: this.snapshot() };
  }
}
