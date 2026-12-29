import type { Agent } from "./agent.js";
import { Closable, type DiagnosticCode, isClosing } from "./close.js";
import {
  type ContainerAttachment,
  sameContainerAttachment,
} from "./container.js";
import { DomainErrorCode, invalid } from "./domainError.js";
import type { AgentId, WorkspaceId } from "./ids.js";
import {
  locationKey,
  type WorkspaceLocation,
  type WorkspaceRoot,
} from "./location.js";
import { type MachineId, machineIdOf } from "./machineId.js";
import type { Making } from "./making.js";
import { TerminalPanes } from "./terminalActivity.js";
import type { WorktreeWanted } from "./worktrees.js";

/**
 * Workspace availability: whether its folder is there, or is still being
 * reached (`Workspace.opened`).
 *
 * It does not say anything about a close, which lives beside it in
 * `Workspace.close`: a folder can vanish while its Workspace is closing, and
 * neither fact may overwrite the other.
 */
export type WorkspaceState =
  | { readonly kind: "available" }
  | { readonly kind: "unavailable"; readonly reason: DiagnosticCode }
  /**
   * Not open yet: its machine is being connected to and its folder read
   * there, once the worktree it is to be is made (`step`).
   */
  | Making<{ readonly step?: WorktreeStep }, { readonly detail: string }>;

/** What a Workspace that is not open yet was asked for with (`open_folder`). */
export interface WorkspaceAsk {
  /** The worktree it is opened on, made first where there is none. */
  readonly worktree?: WorktreeWanted;
  /**
   * One that could not be opened stays, saying why, for the person to try
   * again or close: they asked for it. Otherwise a program did, which is told
   * and has the next word, and it goes (`AppCoordinator`'s `forgetUnopened`).
   */
  readonly stays: boolean;
}

/**
 * How far the making of a worktree is: a git is running in the same clone, and
 * two never do (`main/shell/repositoryTurns.ts`), or it is being made.
 */
export type WorktreeStep = "waiting_for_git" | "worktree";

export const AVAILABLE: WorkspaceState = { kind: "available" };

export function isWorkspaceAvailable(state: WorkspaceState): boolean {
  return state.kind === "available";
}

/** Whether a Workspace of this state is open (`Workspace.opened`). */
export function isOpened(state: WorkspaceState): boolean {
  return state.kind !== "under_way" && state.kind !== "failed";
}

function sameWorkspaceState(
  left: WorkspaceState,
  right: WorkspaceState,
): boolean {
  if (left.kind !== right.kind) {
    return false;
  }
  if (left.kind === "unavailable" && right.kind === "unavailable") {
    return left.reason === right.reason;
  }
  if (left.kind === "failed" && right.kind === "failed") {
    return left.detail === right.detail;
  }
  if (left.kind === "under_way" && right.kind === "under_way") {
    return left.step === right.step;
  }
  return true;
}

/**
 * A Workspace is an open context rooted at one canonical folder.
 *
 * It does not record which Issue it is about: that is a question about what is
 * checked out right now, and a record cannot follow a checkout. The branch is
 * the fact; see `issueFromBranch`, which is the only way a workspace is linked
 * to an Issue — a tracker's included, which the branch names in full
 * (`owner/repo#128`, `issueName`).
 */
export class Workspace extends Closable {
  protected readonly alreadyClosing = DomainErrorCode.WorkspaceClosing;
  private readonly agentList: Agent[] = [];
  /** Its own terminals' panes. In memory only — see `terminalActivity.ts`. */
  private readonly terminalPanes = new TerminalPanes();

  constructor(
    readonly id: WorkspaceId,
    private locationValue: WorkspaceLocation,
    /** Asked for and not open yet; absent: its folder is known. */
    private askValue?: WorkspaceAsk,
  ) {
    super();
    this.stateValue =
      askValue === undefined ? AVAILABLE : { kind: "under_way" };
  }

  private stateValue: WorkspaceState;

  /**
   * Whether the orchestrator manages this Workspace: the same flag as
   * `Agent.managed`, said of a folder — the orchestrator's work is in it.
   * Set when the orchestrator's side opens a folder that was not open
   * (`devhub --tell workspace open`, worktrees included, and `issue assign`,
   * from the orchestrator agent or an agent it manages), when one of its
   * Agents is put under management (`--managed`, `agent manage`:
   * `AppModel.setAgentManaged`), and by `workspace manage`; cleared only by
   * DevHub (`AppModel.setWorkspaceManaged`). Kept in `state.json`
   * (`managed`). The Sidebar
   * draws a managed Workspace under the Orchestrator row, in its lane, and
   * it stays there when its last managed Agent has gone
   * (`docs/orchestrator.md`, "The orchestrator's work in the Sidebar").
   */
  private managedValue = false;

  /**
   * Whether the person opened this folder themselves (Cmd+F, the picker,
   * `devhub --tell` from their shell or an Agent of their own): a
   * pinned Workspace is drawn among the person's rows until it is closed,
   * whether or not the orchestrator also manages it. Kept in `state.json`
   * (`pinned`).
   */
  private pinnedValue = false;

  /**
   * The container attached as its toolchain, if any
   * (`docs/container-workspaces.md`). Kept in `state.json` (`container`).
   */
  private containerValue: ContainerAttachment | undefined = undefined;

  get location(): WorkspaceLocation {
    return this.locationValue;
  }

  /** What its own terminals are doing. See `terminalActivity.ts`. */
  get terminals(): TerminalPanes {
    return this.terminalPanes;
  }

  /**
   * The folder's path, wherever the folder is.
   *
   * For readers that want a *name*: the label, the tooltip, the basename, the
   * disambiguation. "Is this the same Workspace" asks `key`, since the same
   * path can be on two machines.
   */
  get root(): WorkspaceRoot {
    return this.locationValue.path;
  }

  /** The machine its folder is on. */
  get machine(): MachineId {
    return machineIdOf(this.locationValue);
  }

  /** What makes this Workspace this one. See `locationKey`. */
  get key(): string {
    return locationKey(this.locationValue);
  }

  get state(): WorkspaceState {
    return this.stateValue;
  }

  /**
   * Whether it is open: its folder was found on its machine, whether or not
   * it is there now. One that is not is a row and the panes of its Agents
   * (`docs/decisions/window.md`, "A Workspace is on screen from the ask"):
   * its folder is the one asked for, as it was typed.
   */
  get opened(): boolean {
    return isOpened(this.stateValue);
  }

  /** Whether the orchestrator manages it. See `managedValue`. */
  get managed(): boolean {
    return this.managedValue;
  }

  /** Put it under the orchestrator's management, or take it out; whether anything changed. */
  setManaged(managed: boolean): boolean {
    if (this.managedValue === managed) return false;
    this.managedValue = managed;
    return true;
  }

  /** Whether the person opened it. See `pinnedValue`. */
  get pinned(): boolean {
    return this.pinnedValue;
  }

  /** Held open by the person and the orchestrator both: the person closing it only lets go of theirs. */
  get heldByBoth(): boolean {
    return this.pinned && this.managed;
  }

  /** Mark it as opened by the person; whether anything changed. */
  setPinned(pinned: boolean): boolean {
    if (this.pinnedValue === pinned) return false;
    this.pinnedValue = pinned;
    return true;
  }

  /** Its toolchain's container. See `containerValue`. */
  get container(): ContainerAttachment | undefined {
    return this.containerValue;
  }

  /**
   * Attach a container as its toolchain, or detach it (`undefined`);
   * whether anything changed. Its folder, key and machine stay as they are.
   */
  setContainer(next: ContainerAttachment | undefined): boolean {
    if (sameContainerAttachment(this.containerValue, next)) return false;
    this.containerValue = next;
    return true;
  }

  get agents(): readonly Agent[] {
    return this.agentList;
  }

  /**
   * An Agent is a process, and a process runs where the folder is.
   *
   * Which machine that is is not one of the terms: tmux and the PTY are the
   * Workspace's `Runtime` (`main/runtime/`), so a Workspace on a host DevHub
   * can reach runs its Agents there, and a host it cannot reach reports *that*,
   * as a failure naming the host, rather than as a button that is not offered.
   * The two terms are about the Workspace itself: whether it is
   * available, and whether it is on its way out. One being opened has Agents
   * already: each starts once it is open.
   */
  get canCreateAgent(): boolean {
    return (
      (isWorkspaceAvailable(this.stateValue) ||
        this.stateValue.kind === "under_way") &&
      !isClosing(this)
    );
  }

  /** What it was asked for with; undefined once it is open. */
  get ask(): WorkspaceAsk | undefined {
    return this.askValue;
  }

  /** It was asked for again before it is open: who asked first is not forgotten. */
  askedAgain(ask: WorkspaceAsk): void {
    if (this.askValue !== undefined)
      this.askValue = { ...ask, stays: ask.stays || this.askValue.stays };
  }

  /** Its opening goes on, at `step`; whether anything changed. */
  openingAt(step?: WorktreeStep): boolean {
    return this.setState({
      kind: "under_way",
      ...(step === undefined ? {} : { step }),
    });
  }

  /** It could not be opened: it stays, saying why; whether anything changed. */
  openingFailed(detail: string): boolean {
    return this.setState({ kind: "failed", detail });
  }

  private setState(next: WorkspaceState): boolean {
    if (sameWorkspaceState(this.stateValue, next)) return false;
    this.stateValue = next;
    return true;
  }

  /**
   * Bind the Workspace to its folder's canonical root, found (again), with
   * its WorkspaceId and its Agents.
   */
  relocate(location: WorkspaceLocation): void {
    this.locationValue = location;
    this.stateValue = AVAILABLE;
    this.askValue = undefined;
  }

  markUnavailable(reason: DiagnosticCode): boolean {
    return this.setState({ kind: "unavailable", reason });
  }

  markAvailable(): boolean {
    return this.setState(AVAILABLE);
  }

  agent(id: AgentId): Agent | undefined {
    return this.agentList.find((candidate) => candidate.id === id);
  }

  /** Take a new Agent in, last or at `row`. */
  addAgent(agent: Agent, row?: number): void {
    if (!this.canCreateAgent) {
      throw invalid(DomainErrorCode.WorkspaceUnavailable);
    }
    this.restoreAgent(agent, row);
  }

  restoreAgent(agent: Agent, row = this.agentList.length): void {
    if (agent.workspaceId !== this.id) {
      throw invalid(DomainErrorCode.AgentWorkspaceMismatch);
    }
    if (this.agent(agent.id)) {
      throw invalid(DomainErrorCode.DuplicateAgent);
    }
    this.agentList.splice(row, 0, agent);
  }

  removeAgent(id: AgentId): Agent | undefined {
    const index = this.agentList.findIndex((agent) => agent.id === id);
    return index < 0 ? undefined : this.agentList.splice(index, 1)[0];
  }

  /**
   * Put the Agents in the order a person arranged them.
   *
   * The list *is* the order — it is what the sidebar draws, what the Agent
   * cycles step, and what the state file writes out — so arranging Agents is
   * this and nothing else. There is no separate order to keep in step with the
   * list, and therefore no way for the two to disagree.
   *
   * The order given has to name exactly the Agents this workspace has. A
   * caller that computed it from a stale snapshot is a caller working from a
   * list that no longer exists, and quietly rearranging whatever overlaps
   * would put Agents somewhere nobody asked for.
   */
  reorderAgents(order: readonly AgentId[]): void {
    if (order.length !== this.agentList.length) {
      throw invalid(DomainErrorCode.UnknownAgent);
    }
    const moved: Agent[] = [];
    for (const id of order) {
      const agent = this.agent(id);
      if (!agent || moved.includes(agent)) {
        throw invalid(DomainErrorCode.UnknownAgent);
      }
      moved.push(agent);
    }
    this.agentList.length = 0;
    this.agentList.push(...moved);
  }
}
