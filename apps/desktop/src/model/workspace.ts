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
 * Whether its folder is there, or is still being reached (`Workspace.opened`).
 * It says nothing of a close (`Workspace.close`): a folder can vanish while its
 * Workspace is closing, and neither fact may overwrite the other.
 */
export type WorkspaceState =
  | { readonly kind: "available" }
  | { readonly kind: "unavailable"; readonly reason: DiagnosticCode }
  /**
   * Its machine is being connected to and its folder read there, once the
   * worktree it is to be is made (`step`).
   */
  | Making<{ readonly step?: WorktreeStep }, { readonly detail: string }>;

/** What a Workspace that is not open yet was asked for with (`open_folder`). */
export interface WorkspaceAsk {
  /** Made first where there is none. */
  readonly worktree?: WorktreeWanted;
  /**
   * One that could not be opened stays, saying why, for the person who asked
   * for it to try again or close. Otherwise a program did, which is told and
   * has the next word, and it goes (`AppCoordinator`'s `forgetUnopened`).
   */
  readonly stays: boolean;
}

/**
 * `waiting_for_git`: a git is running in the same clone, and two never do
 * (`main/shell/repositoryTurns.ts`).
 */
export type WorktreeStep = "waiting_for_git" | "worktree";

export const AVAILABLE: WorkspaceState = { kind: "available" };

export function isWorkspaceAvailable(state: WorkspaceState): boolean {
  return state.kind === "available";
}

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
 * An open context rooted at one canonical folder. Which Issue it is about is
 * the branch's to say (`issueFromBranch`).
 */
export class Workspace extends Closable {
  protected readonly alreadyClosing = DomainErrorCode.WorkspaceClosing;
  private readonly agentList: Agent[] = [];
  /** In memory only (`terminalActivity.ts`). */
  private readonly terminalPanes = new TerminalPanes();

  constructor(
    readonly id: WorkspaceId,
    private locationValue: WorkspaceLocation,
    /** Absent: its folder is known. */
    private askValue?: WorkspaceAsk,
  ) {
    super();
    this.stateValue =
      askValue === undefined ? AVAILABLE : { kind: "under_way" };
  }

  private stateValue: WorkspaceState;

  /**
   * Whether the orchestrator's work is in this Workspace
   * (`docs/orchestrator.md`, "The orchestrator's work in the Sidebar"): the
   * same flag as `Agent.managed`, cleared only by DevHub
   * (`AppModel.setWorkspaceManaged`).
   */
  private managedValue = false;

  /**
   * Whether the person opened this folder themselves, by hand or by `devhub
   * --tell` from their side: it is drawn among their rows until it is closed,
   * whether or not the orchestrator also manages it.
   */
  private pinnedValue = false;

  /** Attached as its toolchain (`docs/container-workspaces.md`). */
  private containerValue: ContainerAttachment | undefined = undefined;

  get location(): WorkspaceLocation {
    return this.locationValue;
  }

  get terminals(): TerminalPanes {
    return this.terminalPanes;
  }

  /**
   * For readers that want a name. "Is this the same Workspace" asks `key`: the
   * same path can be on two machines.
   */
  get root(): WorkspaceRoot {
    return this.locationValue.path;
  }

  get machine(): MachineId {
    return machineIdOf(this.locationValue);
  }

  get key(): string {
    return locationKey(this.locationValue);
  }

  get state(): WorkspaceState {
    return this.stateValue;
  }

  /**
   * Its folder was found on its machine, whether or not it is there now. One
   * that is not open is a row and the panes of its Agents
   * (`docs/window-and-pages.md`, "A Workspace being opened"), its
   * folder the one asked for, as it was typed.
   */
  get opened(): boolean {
    return isOpened(this.stateValue);
  }

  get managed(): boolean {
    return this.managedValue;
  }

  /** Whether anything changed. */
  setManaged(managed: boolean): boolean {
    if (this.managedValue === managed) return false;
    this.managedValue = managed;
    return true;
  }

  get pinned(): boolean {
    return this.pinnedValue;
  }

  /** The person closing it only lets go of theirs. */
  get heldByBoth(): boolean {
    return this.pinned && this.managed;
  }

  /** Whether anything changed. */
  setPinned(pinned: boolean): boolean {
    if (this.pinnedValue === pinned) return false;
    this.pinnedValue = pinned;
    return true;
  }

  get container(): ContainerAttachment | undefined {
    return this.containerValue;
  }

  /**
   * Undefined detaches it. Whether anything changed; its folder, key and
   * machine stay as they are.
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
   * Which machine the folder is on is not one of the terms: an Agent runs there
   * (`main/runtime/`), and a host that cannot be reached is a failure naming
   * it, not a button that is not offered. One being opened has Agents already,
   * each started once it is open.
   */
  get canCreateAgent(): boolean {
    return (
      (isWorkspaceAvailable(this.stateValue) ||
        this.stateValue.kind === "under_way") &&
      !isClosing(this)
    );
  }

  /** Undefined once it is open. */
  get ask(): WorkspaceAsk | undefined {
    return this.askValue;
  }

  /** Asked for again before it is open: who asked first is not forgotten. */
  askedAgain(ask: WorkspaceAsk): void {
    if (this.askValue !== undefined)
      this.askValue = { ...ask, stays: ask.stays || this.askValue.stays };
  }

  /** Whether anything changed. */
  openingAt(step?: WorktreeStep): boolean {
    return this.setState({
      kind: "under_way",
      ...(step === undefined ? {} : { step }),
    });
  }

  /** Whether anything changed. */
  openingFailed(detail: string): boolean {
    return this.setState({ kind: "failed", detail });
  }

  private setState(next: WorkspaceState): boolean {
    if (sameWorkspaceState(this.stateValue, next)) return false;
    this.stateValue = next;
    return true;
  }

  /**
   * Its folder found (again): bound to its canonical root, with its WorkspaceId
   * and its Agents.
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

  /** Last, or at `row`. */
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
   * The list is the order everything reads and the state file writes. `order`
   * names exactly the Agents there are: one computed from a stale snapshot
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
