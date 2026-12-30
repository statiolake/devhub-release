/**
 * What the coordinator is told (`coordinator.ts`), in two kinds that stay
 * apart: `UserIntent` is what a person asked for and never carries a result
 * (what a provider said, a canonical root, a resolved profile), for results do
 * not arrive through the UI; `ProviderEvent` is what an adapter finished doing,
 * accepted only against the operation that asked for it.
 */

import type { AgentFailure } from "./agentFailure.js";
import type { RootUnreadable, CloseFailure } from "./close.js";
import { machineIdOf, namesOfMachine, type MachineId } from "./machineId.js";
import { machinePrefix } from "./machineName.js";
import type { NavigationDirection } from "./navigationHistory.js";
import {
  type AgentId,
  type AgentProfileId,
  type ConfirmationId,
  type OperationId,
  type PageId,
  type WorkspaceId,
} from "./ids.js";
import type { AgentProfile } from "./agentProfile.js";
import type { AgentLaunchStep, OverProfile } from "./agentLaunch.js";
import type { AgentObservation } from "./agentReading.js";
import type { AgentReconciliation, AgentSpot } from "./agent.js";
import type { AgentStatus } from "./agentStatus.js";
import type { ContainerAttachment } from "./container.js";
import type { NavigationContext } from "./navigationContext.js";
import {
  type RequestedLocation,
  type SshHost,
  type WorkspaceLocation,
  sshHost,
} from "./location.js";
import type { WorktreeStep } from "./workspace.js";
import { DomainError, DomainErrorCode as Code } from "./domainError.js";
import type { Brand } from "./brand.js";
import type { PageKind } from "./page.js";
import type { PageFaces } from "./tabNames.js";
import type { WorkspacePages } from "./workspacePages.js";
import type { PanePlace } from "./layoutTree.js";
import type {
  CloseInspectionInputs,
  CloseInspectionProjection,
} from "./closeInspection.js";
import type { AppError } from "./appError.js";
import type { AppSnapshot } from "./appModel.js";
import type { AgentMeta } from "./agentMeta.js";
import type { OrchestratorView } from "./orchestratorView.js";
import type { SmartButtonsSpot } from "./smartButtons.js";
import type { ZoomStep } from "./terminalZoom.js";
import type { WorkspaceTerminalObservation } from "./terminalActivity.js";
import type { WorktreeWanted } from "./worktrees.js";

/**
 * Whether an intent that makes something also goes there. Absent, the window's
 * way: a person who asked for one is going to it. `"none"`, the command line's
 * (`devhub --tell`): the selection stays where the person left it.
 */
export type IntentFocus = "none";

/**
 * Why the selection is moving, for Back and Forward
 * (`docs/window-and-pages.md`, "Back and Forward", has which move is which).
 * `"explicit"`: going there on purpose, in the history at once. Absent: passing
 * through, in it only once somebody does something there
 * (`AppModel.noteInteraction`).
 */
export type NavigationReason = "explicit";

export type TogglePlace = "scratch" | "orchestrator";

export type AppReadiness = "starting" | "ready" | "unavailable";

/**
 * A completion is accepted only for the exact operation generation that asked
 * for it, so a late adapter answer cannot mutate a newer operation that reused
 * the same domain identity.
 */
export interface OperationToken {
  readonly operationId: OperationId;
  readonly generation: number;
}

export function operationToken(
  id: OperationId,
  generation: number,
): OperationToken {
  return { operationId: id, generation };
}

export function sameToken(
  left: OperationToken,
  right: OperationToken,
): boolean {
  return (
    left.operationId === right.operationId &&
    left.generation === right.generation
  );
}

/**
 * A completion for an operation something newer already settled: the reconciler
 * supersedes its own rounds on purpose, and a launch or a close can overtake
 * the answer to an earlier step. Not a failure, and never shown
 * (`completionRefusal`).
 */
export class StaleCompletion extends Error {
  constructor(readonly operationId: OperationId) {
    super(`stale completion for operation ${operationId}`);
    this.name = "StaleCompletion";
  }
}

/**
 * A path exactly as a caller requested it: only a resolver's completion makes a
 * canonical Workspace Root of one.
 */
export type RequestedPath = Brand<string, "RequestedPath">;

export function requestedPath(raw: string): RequestedPath {
  if (raw.trim().length === 0 || raw.includes("\0") || raw.length > 32768) {
    throw new DomainError(Code.InvalidPath);
  }
  return raw as RequestedPath;
}

/**
 * Where a caller asked DevHub to open: what somebody typed, which only a
 * resolver's completion makes a `WorkspaceLocation` of.
 */
export type RequestedWorkspaceLocation =
  | { readonly kind: "local"; readonly path: RequestedPath }
  | {
      readonly kind: "ssh";
      readonly host: SshHost;
      readonly path: RequestedPath;
    };

export function requestedLocation(
  requested: RequestedLocation,
): RequestedWorkspaceLocation {
  switch (requested.kind) {
    case "local":
      return { kind: "local", path: requestedPath(requested.path) };
    case "ssh":
      return {
        kind: "ssh",
        host: sshHost(requested.host),
        path: requestedPath(requested.path),
      };
  }
}

/**
 * Where a request is, for a Japanese sentence, put before its path
 * (`machinePrefix`).
 */
export function whereRequested(requested: RequestedWorkspaceLocation): string {
  return machinePrefix(namesOfMachine(machineIdOf(requested)));
}

export type UserIntent =
  | {
      readonly kind: "select_context";
      readonly context: NavigationContext;
      readonly reason?: NavigationReason;
    }
  /**
   * Back or Forward. Raised by main alone (`KeyboardPlace.navigateHistory`),
   * for the key, the title bar's arrows, the mouse's side buttons and the
   * trackpad's swipe. With nowhere to go it does nothing.
   */
  | {
      readonly kind: "navigate_history";
      readonly direction: NavigationDirection;
    }
  /**
   * The Orchestrator pane shows `view`, the Orchestrator row selected with it.
   * With no `reason` the entry on screen is written in place.
   */
  | {
      readonly kind: "show_orchestrator_view";
      readonly view: OrchestratorView;
      readonly reason?: NavigationReason;
    }
  | { readonly kind: "leave_orchestrator_view" }
  /** `AppModel.togglePlace`. Raised by the shell, never by the page. */
  | { readonly kind: "toggle_place"; readonly place: TogglePlace }
  /**
   * The person did something in the place on screen
   * (`AppModel.noteInteraction`). Raised by main only: it sees the input on
   * every view.
   */
  | { readonly kind: "note_interaction" }
  /**
   * Today's daily folder is Scratch from now on (`AppModel.adoptScratchDay`).
   * Raised by main at launch and at each local midnight, once the folder has
   * been made and resolved.
   */
  | {
      readonly kind: "adopt_scratch_day";
      readonly workspaceId: WorkspaceId;
      readonly location: WorkspaceLocation;
    }
  /**
   * Where the top-level rows go: the whole list, as the person just arranged
   * it. Whoever raises this applies what may move where
   * (`model/workspaceOrder.ts`); an order that rule would never give is still
   * read as a permutation over the grouping, which cannot separate a worktree
   * from its repository.
   */
  | {
      readonly kind: "reorder_workspaces";
      readonly order: readonly WorkspaceId[];
    }
  /**
   * Where one Workspace's Agents go, every one of them named
   * (`Workspace.reorderAgents`).
   */
  | {
      readonly kind: "reorder_agents";
      readonly workspaceId: WorkspaceId;
      readonly order: readonly AgentId[];
    }
  | { readonly kind: "resize_sidebar"; readonly width: number }
  /**
   * The Sidebar as its icon rail, or its width back. A toggle, so that a chord
   * need not read the state first.
   */
  | { readonly kind: "toggle_sidebar" }
  /**
   * The Agent panes' text one step larger or smaller, or the zoom forgotten.
   * Raised only in main, by the key router, so it is not on the wire: these
   * keys are answered in front of every surface (`main/shell/chords.ts`).
   */
  | {
      readonly kind: "terminal_zoom";
      readonly direction: ZoomStep;
    }
  /**
   * Where the GUI Agents' Smart Buttons were dragged to
   * (`model/smartButtons.ts`); no `spot`: back to their default one.
   */
  | {
      readonly kind: "place_smart_buttons";
      readonly spot?: SmartButtonsSpot;
    }
  | {
      readonly kind: "open_folder";
      readonly location: RequestedWorkspaceLocation;
      /**
       * The folder is this worktree's, found or made first: `location` is
       * where it is expected, and git has the word on where it is.
       */
      readonly worktree?: WorktreeWanted;
      readonly focus?: IntentFocus;
      /**
       * The Workspace this open adds is managed (`Workspace.managed`); one that
       * was open already is left as it is.
       */
      readonly managed?: true;
      /**
       * The person opened it, so the Workspace is pinned (`Workspace.pinned`),
       * one that was open already too. Set by every open of the window's
       * (`FolderOpens.open`) and a `devhub --tell` open from the person's side,
       * and by no other path.
       */
      readonly byPerson?: true;
      /** Meaningless with `focus: "none"`, which selects nothing. */
      readonly reason?: NavigationReason;
    }
  | { readonly kind: "new_window"; readonly path?: RequestedPath }
  | { readonly kind: "retry_workspace"; readonly workspaceId: WorkspaceId }
  /**
   * Main could not read the Workspace's folder when it went to open an editor
   * in it. A folder that is gone is offered Locate…; one DevHub was not allowed
   * to look at has not moved, and is not.
   */
  | {
      readonly kind: "workspace_root_unreadable";
      readonly workspaceId: WorkspaceId;
      readonly reason: RootUnreadable;
    }
  | {
      readonly kind: "locate_workspace";
      readonly workspaceId: WorkspaceId;
      readonly path: RequestedPath;
    }
  | (Partial<OverProfile> & {
      readonly kind: "create_agent";
      readonly workspaceId: WorkspaceId;
      readonly profileId: AgentProfileId;
      /**
       * The name it is started with, as a person's (`Agent.named`): the
       * name its trust question asks for (`agent new --name`). Absent: the
       * label DevHub gives it.
       */
      readonly name?: string;
      readonly focus?: IntentFocus;
      /**
       * Where its pane goes, where whoever asked says (`pane split --kind
       * agent`, `main/pane/agentPages.ts`). Absent: a tab of its own.
       */
      readonly place?: PanePlace;
      /** Where it was before it was closed: it is opened again there. */
      readonly at?: AgentSpot;
      /**
       * Its own pairs from its first moment (`agentMeta.ts`): what DevHub
       * starts for itself says so with them (`ownSessionMeta`), so it is
       * never, even at first, an Agent with a tab of its own.
       */
      readonly meta?: AgentMeta;
    })
  /**
   * Restart Session (`docs/agent-gui.md`, "Restarting the session"); who can be
   * restarted is `agentRestart`. An Agent that is not idle is asked about first
   * (`confirm_restart_agent`): what the CLI is in the middle of stops with it.
   *
   * `profile`: a switch to another profile of the same CLI, resolved, and every
   * refusal said, before this is dispatched (`CloseQuestions.switchProfile`).
   * Never from the page's wire: main composes it.
   */
  | {
      readonly kind: "restart_agent";
      readonly agentId: AgentId;
      readonly profile?: AgentProfile;
    }
  | {
      readonly kind: "confirm_restart_agent";
      readonly confirmationId: ConfirmationId;
    }
  | {
      readonly kind: "rename_agent";
      readonly agentId: AgentId;
      readonly name: string;
    }
  | { readonly kind: "reset_agent_name"; readonly agentId: AgentId }
  /**
   * Raised by main for an Agent it starts again by itself with other arguments
   * (`main/shell/terminalMoves.ts`): `profile` is of the same CLI.
   */
  | {
      readonly kind: "set_agent_profile";
      readonly agentId: AgentId;
      readonly profile: AgentProfile;
    }
  | {
      readonly kind: "set_agent_meta";
      readonly agentId: AgentId;
      readonly key: string;
      /** Absent: the key is removed. */
      readonly value?: string;
    }
  | {
      readonly kind: "set_agent_managed";
      readonly agentId: AgentId;
      readonly managed: boolean;
    }
  | {
      readonly kind: "set_workspace_managed";
      readonly workspaceId: WorkspaceId;
      readonly managed: boolean;
    }
  /**
   * The Workspace's toolchain container (`Workspace.container`); no
   * `container`: it is detached. Raised by main once it has found the container
   * (`main/shell/containers.ts`).
   */
  | {
      readonly kind: "set_workspace_container";
      readonly workspaceId: WorkspaceId;
      readonly container?: ContainerAttachment;
    }
  | {
      readonly kind: "set_automatic_action";
      readonly agentId: AgentId;
      readonly actionId: string;
      readonly automatic: boolean;
    }
  /**
   * Launch again an Agent whose launch failed, from its profile as the settings
   * have it now.
   */
  | { readonly kind: "retry_agent_launch"; readonly agentId: AgentId }
  /** Raised by main; never saved. */
  | {
      readonly kind: "agent_launch_step";
      readonly agentId: AgentId;
      readonly step: AgentLaunchStep;
    }
  /** No `step`: its worktree is there. Raised by main; never saved. */
  | {
      readonly kind: "workspace_opening_step";
      readonly workspaceId: WorkspaceId;
      readonly step?: WorktreeStep;
    }
  | {
      readonly kind: "request_close_agent";
      readonly agentId: AgentId;
      /**
       * Closed without the question: its place was closed, and the
       * place's close is what asked (`pane close`, `docs/panes.md`).
       */
      readonly force?: true;
      /** By no person who could answer: a close that fails is thrown. */
      readonly unasked?: true;
    }
  | {
      readonly kind: "confirm_close_agent";
      readonly confirmationId: ConfirmationId;
    }
  | { readonly kind: "mark_agent_unread"; readonly agentId: AgentId }
  | { readonly kind: "reconcile_agent"; readonly agentId: AgentId }
  /** Raised by DevHub on its own cadence; the page has no way to send it. */
  | { readonly kind: "reconcile_agents"; readonly machine: MachineId }
  /**
   * Close this Workspace; one whose close failed is closed by the same request
   * again.
   *
   * `worktree` is the answer to the folder question, which is asked before this
   * (`closeWorkspaceOrWorktree`).
   *
   * `byPerson`: closed in the window, where one the orchestrator also holds is
   * only let go of (`docs/orchestrator.md`).
   */
  | {
      readonly kind: "request_close_workspace";
      readonly workspaceId: WorkspaceId;
      readonly worktree: WorktreeDisposition;
      readonly byPerson?: true;
    }
  | {
      readonly kind: "confirm_close_workspace";
      readonly confirmationId: ConfirmationId;
      /** Its Editor's unsaved files are written first, and nothing closes unless all are. */
      readonly save?: true;
    }
  /**
   * DevHub became, or stopped being, the window in front. Raised by main only:
   * a page keeps its DOM focus while the window behind it is deactivated.
   */
  | { readonly kind: "window_focus_changed"; readonly focused: boolean }
  /**
   * No `agentId`: none is assigned. Raised by main only, which keeps the
   * assignment (`main/orchestrator/`).
   */
  | { readonly kind: "orchestrator_assigned"; readonly agentId?: AgentId }
  /**
   * `root` is the orchestrator's folder, canonical, on this Mac
   * (`AppModel.orchestratorWorkspaceId`). Raised by main only.
   */
  | { readonly kind: "orchestrator_root_resolved"; readonly root: string }
  /** What Agents' conversations say of them now, as they say it (`AgentRounds.changed`). */
  | {
      readonly kind: "agents_observed";
      readonly observations: readonly AgentObservation[];
    }
  /** The Agents something is written to and not sent, by main's `Drafts`; never saved with the model. */
  | {
      readonly kind: "agents_written";
      readonly agentIds: ReadonlySet<AgentId>;
    }
  /**
   * One round's reading of the Workspace terminals on one machine
   * (`terminalActivity.ts`), every Workspace on it among `workspaces`. Raised
   * by main only.
   */
  | {
      readonly kind: "terminal_activity_observed";
      readonly workspaces: readonly WorkspaceTerminalObservation[];
    }
  /** Raised by main's pane layer only (`main/pane/treeLayout.ts`). */
  | {
      readonly kind: "pages_set";
      readonly workspaceId: WorkspaceId;
      readonly pages: WorkspacePages;
      /** With no layout: it went without its programs seen to end, why. */
      readonly ended?: string;
    }
  /**
   * What a Workspace's pages are drawn with, but its Agents'. Raised by main's
   * pane layer only. Not persisted: the facts are read again.
   */
  | {
      readonly kind: "page_faces_set";
      readonly workspaceId: WorkspaceId;
      readonly faces: PageFaces;
    }
  /**
   * An Agent acts on a page of its Workspace (`AppModel.touchPage`). Not
   * persisted, as the turn it lasts is not.
   */
  | {
      readonly kind: "page_touched";
      readonly workspaceId: WorkspaceId;
      readonly pageId: PageId;
      readonly agentId: AgentId;
    }
  /** The person has a Workspace's pages of a kind (`AppModel.handOverPages`). */
  | {
      readonly kind: "pages_handed_over";
      readonly workspaceId: WorkspaceId;
      readonly pageKind: PageKind;
    }
  /** The title bar's Keep awake switch: keep the Mac from idle sleep, or not. */
  | { readonly kind: "keep_awake"; readonly on: boolean }
  | { readonly kind: "window_closed" }
  | { readonly kind: "quit" };

export interface PortRefusal extends Pick<AgentFailure, "code" | "reason"> {
  /** The reference of the secret it was refused for the want of, when that is why. */
  readonly secret?: string;
}

export type AgentCloseResult =
  | { readonly kind: "closed" }
  | (Omit<PortRefusal, "secret"> & {
      readonly kind: "failed";
    });

/**
 * A profile looked up for one launch, on the machine its Agent would run on. A
 * failure is that launch's and the profile's, never the Workspace's: the next
 * launch there has nothing to wait out. So the completion carries it as a
 * result, not as an `operation_failed`.
 */
export type AgentProfileResolution =
  | { readonly kind: "resolved"; readonly profile: AgentProfile }
  /**
   * `code`: `agent_profile_unavailable`, or `workspace_unavailable` for one that
   * closed meanwhile; `reason`: which profile, and what the lookup found.
   */
  | (Required<Omit<PortRefusal, "secret">> & { readonly kind: "failed" });

export type AgentLaunchResult =
  /** `profile`: what it runs, its command as its machine has it. */
  | { readonly kind: "started"; readonly profile: AgentProfile }
  /** Its Agent was closed while it started: nothing of it is left. */
  | { readonly kind: "closed" }
  | (PortRefusal & {
      readonly kind: "failed";
    });

/**
 * What becomes of the folder a worktree Workspace sits in, decided before the
 * close is asked for (`closeWorkspaceOrWorktree`): a close resolves every
 * question it has before its first destructive step.
 * - `keep`: not a worktree, or the person left it.
 * - `remove`: believed clean, so nothing was asked. Where git refuses, that is
 *   the step's failure, with nothing destroyed.
 * - `remove-anyway`: the person was shown what would be lost and said yes. This
 *   alone means `--force`.
 */
export type WorktreeDisposition = "keep" | "remove" | "remove-anyway";

/**
 * How a close ended. Every step is idempotent, so a close that stopped leaves
 * nothing to resume: the next attempt repeats the steps and finds the finished
 * ones done.
 */
export type WorkspaceCloseResult =
  | { readonly kind: "closed" }
  | ({ readonly kind: "failed" } & CloseFailure);

/** What an adapter says of an operation it was asked for, whose `token` it is. */
export type ProviderEvent = { readonly token: OperationToken } & (
  | {
      readonly kind: "workspace_path_resolved";
      /** Canonical on the machine it is on. */
      readonly location: WorkspaceLocation;
    }
  /** The place could not be found, or made, and why. */
  | {
      readonly kind: "workspace_path_unresolved";
      /** What whoever asked is refused with. */
      readonly failure: AppError;
      /** Why, as its row says it, which names the Workspace itself. */
      readonly reason: string;
      /** The refusal is said by whoever asked, and nowhere beside. */
      readonly askerSays?: true;
    }
  | {
      readonly kind: "workspace_inspection_completed";
      readonly workspaceId: WorkspaceId;
      readonly inspection: CloseInspectionInputs;
    }
  | {
      readonly kind: "agent_close_completed";
      readonly agentId: AgentId;
      readonly result: AgentCloseResult;
    }
  /** A GUI Agent's CLI was started again on its session, and is ready. */
  | {
      readonly kind: "agent_restart_completed";
      readonly agentId: AgentId;
    }
  | {
      readonly kind: "workspace_close_completed";
      readonly workspaceId: WorkspaceId;
      readonly result: WorkspaceCloseResult;
    }
  | {
      readonly kind: "profile_resolution_completed";
      readonly workspaceId: WorkspaceId;
      readonly result: AgentProfileResolution;
    }
  | {
      readonly kind: "agent_launch_completed";
      readonly agentId: AgentId;
      readonly result: AgentLaunchResult;
    }
  | {
      readonly kind: "agents_reconciled";
      readonly reconciliation: AgentReconciliation;
    }
  | {
      readonly kind: "agent_status_changed";
      readonly agentId: AgentId;
      readonly status: AgentStatus;
    }
  | {
      readonly kind: "agent_exited";
      readonly agentId: AgentId;
    }
  | { readonly kind: "state_persisted" }
  | {
      readonly kind: "state_persistence_failed";
      /**
       * What the store said, in the words the reader gets: which file, and what
       * happened to it.
       */
      readonly reason: string;
    }
  /**
   * It consumes the token, so a failed call cannot leave the coordinator
   * waiting for ever.
   */
  | {
      readonly kind: "operation_failed";
      /**
       * The failure as it was already drawn at its subject: the request is
       * answered in exactly these words.
       */
      readonly failure: AppError;
    }
);

/**
 * What a confirmation is about, its subject inside it: the page cannot recover
 * the subject from the request it sent, for main raises some of its own.
 */
export type ConfirmationOutcomePurpose =
  | {
      readonly kind: "workspace_close";
      readonly inspection: CloseInspectionProjection;
      /** What Confirm does to the worktree folder, so the sheet can say it. */
      readonly worktree: WorktreeDisposition;
      readonly failed?: string;
    }
  | {
      readonly kind: "agent_close";
      readonly agentId: AgentId;
      /**
       * Why the close just asked for failed. Confirm is then the close by
       * force, which nothing that cannot be cleaned up stops
       * (`docs/window-and-pages.md`, "A close asks once, then acts").
       */
      readonly failed?: string;
    }
  | { readonly kind: "agent_restart"; readonly agentId: AgentId };

export type IntentOutcome = { readonly snapshot: AppSnapshot } & (
  | {
      readonly kind: "noop";
      /** The Workspace that has the folder (`open_folder`). */
      readonly workspaceId?: WorkspaceId;
    }
  | {
      readonly kind: "updated";
      /** The Agent the operation made (`create_agent`, a continue). */
      readonly agentId?: AgentId;
      readonly workspaceId?: WorkspaceId;
    }
  | {
      readonly kind: "confirmation_required";
      readonly confirmationId: ConfirmationId;
      readonly purpose: ConfirmationOutcomePurpose;
    }
  | {
      readonly kind: "deferred";
      readonly operationId: OperationId;
    }
  | { readonly kind: "detached" }
  | { readonly kind: "persistence_degraded" }
);

export type DetachReason = Extract<
  UserIntent["kind"],
  "window_closed" | "quit"
>;

/** On purpose, so a place in Back and Forward at once (`NavigationReason`). */
export function goTo<C extends NavigationContext>(context: C) {
  return { kind: "select_context", context, reason: "explicit" } as const;
}
