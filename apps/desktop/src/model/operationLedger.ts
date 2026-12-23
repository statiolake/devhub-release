/**
 * The operations the coordinator has begun and not heard the end of: what each
 * is, and whether an answer is still the one it waits for.
 *
 * An operation is begun under an identity its caller made, one at a time per
 * identity: an open goes from resolving its folder to writing itself down
 * under the same one. The generation tells those apart, so an answer to a
 * step that is over is stale (`StaleCompletion`) and never taken for the one
 * under way. An answer to an identity never begun is a bug of this process.
 */

import type { MachineId } from "./machineId.js";
import type { WorkspaceCloseRollback } from "./appModel.js";
import type { AgentMeta } from "./agentMeta.js";
import type { AgentAsk } from "./agentLaunch.js";
import type { AgentId, AgentProfileId, WorkspaceId } from "./ids.js";
import type { AgentSpot } from "./agent.js";
import { namedFailureAt } from "./failure.js";
import {
  operationToken,
  sameToken,
  StaleCompletion,
  type NavigationReason,
  type OperationId,
  type OperationToken,
  type WorktreeDisposition,
} from "./intents.js";
import { InvariantViolation } from "./invariant.js";
import type { PanePlace } from "./layoutTree.js";

/** How many operations that are over are remembered as such. */
const REMEMBERED = 1024;

/** What an open that has no row yet does once its folder is known. */
export interface OpenAsk {
  /** Its Workspace is selected, and why; or it is not (`IntentFocus`). */
  readonly select: "no" | { readonly reason: NavigationReason | undefined };
  /** The orchestrator's side asked (`open_folder`'s `managed`). */
  readonly managed: boolean;
  /** The person made it explicitly (`open_folder`'s `byPerson`). */
  readonly byPerson: boolean;
}

/** What an Agent that is not made yet is made with (`create_agent`). */
export interface Launch {
  readonly workspaceId: WorkspaceId;
  readonly profileId: AgentProfileId;
  readonly ask: AgentAsk;
  /** The name it is started with, as a person's (`Agent.named`). */
  readonly name: string | undefined;
  /** Its own pairs from its first moment (`create_agent`'s `meta`). */
  readonly meta: AgentMeta | undefined;
  /** Asked for with `focus: "none"`: it is not selected. */
  readonly unfocused: boolean;
  /** Where its pane goes, where whoever asked said (`create_agent`'s `place`). */
  readonly place: PanePlace | undefined;
  /** Where it was before it was closed (`create_agent`'s `at`). */
  readonly at: AgentSpot | undefined;
}

/**
 * A close that is still asking its questions. The answer to the folder
 * question was given before the close was asked for.
 */
export interface CloseRequest {
  readonly workspaceId: WorkspaceId;
  readonly worktree: WorktreeDisposition;
}

/** An operation of `Kind` that is about one Agent and needs nothing else. */
type OfAgent<Kind> = Kind extends string
  ? { readonly kind: Kind; readonly agentId: AgentId }
  : never;

/** What is under way, each with what its end needs. */
export type Operation =
  | {
      readonly kind: "resolve_workspace_path";
      readonly of:
        | {
            readonly kind: "folder";
            readonly ask: OpenAsk;
            /** Its worktree is found or made first. */
            readonly worktree: boolean;
          }
        /** An unavailable Workspace, at a folder it may be in. */
        | { readonly kind: "relocation"; readonly workspaceId: WorkspaceId }
        /** A Workspace that has its row and is not open yet. */
        | { readonly kind: "row"; readonly workspaceId: WorkspaceId };
    }
  | {
      readonly kind: "resolve_agent_profile";
      readonly workspaceId: WorkspaceId;
      /** The Agent the launch makes, or made. */
      readonly agentId: AgentId;
      /**
       * What it is made with, once its profile is known; absent where it is
       * made already and tried again. From there what it was asked for with
       * is the Agent's own (`Agent.ask`).
       */
      readonly launch?: Launch;
    }
  | OfAgent<"launch_agent" | "close_agent" | "reconcile_agent">
  | {
      readonly kind: "restart_agent";
      readonly agentId: AgentId;
      /** It switched its Agent's profile, which is written down at its end. */
      readonly switched: boolean;
    }
  /** One round, one machine: two machines' rounds overlap by design. */
  | { readonly kind: "reconcile_agents"; readonly machine: MachineId }
  | { readonly kind: "inspect_workspace"; readonly request: CloseRequest }
  | { readonly kind: "close_workspace"; readonly workspaceId: WorkspaceId }
  | {
      readonly kind: "persist_state";
      /**
       * The save that makes a close final: the Workspace it took out, whose
       * place is held against a second opening until the save is answered, and
       * which a save that fails puts back.
       */
      readonly closed?: WorkspaceCloseRollback;
    };

type OfKind<K extends Operation["kind"]> = Extract<
  Operation,
  { readonly kind: K }
>;

interface UnderWay {
  readonly token: OperationToken;
  readonly operation: Operation;
}

/** A map of the last `REMEMBERED` things set in it. */
export class Remembered<K, V> {
  private readonly entries = new Map<K, V>();

  set(key: K, value: V): void {
    this.entries.delete(key);
    this.entries.set(key, value);
    if (this.entries.size <= REMEMBERED) return;
    for (const oldest of this.entries.keys()) {
      this.entries.delete(oldest);
      return;
    }
  }

  get(key: K): V | undefined {
    return this.entries.get(key);
  }
}

export class OperationLedger {
  private readonly underWay = new Map<OperationId, UnderWay>();
  private readonly over = new Remembered<OperationId, true>();
  private generation = 0;

  /** Refused while one is under way as `id` (`begin`). */
  refuseSecond(id: OperationId): void {
    if (this.underWay.has(id)) throw namedFailureAt("operation_pending");
  }

  begin(operation: Operation, id: OperationId): OperationToken {
    this.refuseSecond(id);
    this.generation += 1;
    const token = operationToken(id, this.generation);
    this.underWay.set(id, { token, operation });
    return token;
  }

  /** What is under way as `id`. */
  get(id: OperationId): Operation | undefined {
    return this.underWay.get(id)?.operation;
  }

  /** Every operation of `kind` that `is` holds of, oldest first. */
  filter<K extends Operation["kind"]>(
    kind: K,
    is: (operation: OfKind<K>) => boolean,
  ): OperationToken[] {
    return [...this.underWay.values()]
      .filter(
        ({ operation }) =>
          operation.kind === kind && is(operation as OfKind<K>),
      )
      .map(({ token }) => token);
  }

  /** Whether `token` is of the step under way, not of one that is over. */
  holds(token: OperationToken): boolean {
    const found = this.underWay.get(token.operationId);
    return found !== undefined && sameToken(found.token, token);
  }

  /** The operation `token` is of, over from here; or its answer is stale. */
  end(token: OperationToken): Operation {
    const id = token.operationId;
    const found = this.underWay.get(id);
    if (found === undefined && this.over.get(id) === undefined) {
      throw new InvariantViolation(
        `a completion arrived for operation ${id}, which was never started`,
      );
    }
    if (found === undefined || !sameToken(found.token, token)) {
      throw new StaleCompletion(id);
    }
    this.underWay.delete(id);
    this.over.set(id, true);
    return found.operation;
  }

  /** `end`, of an operation that has to be `kind`, and what `is` says. */
  take<K extends Operation["kind"]>(
    token: OperationToken,
    kind: K,
    is: (operation: OfKind<K>) => boolean = () => true,
  ): OfKind<K> {
    const found = this.get(token.operationId);
    if (
      found !== undefined &&
      !(found.kind === kind && is(found as OfKind<K>))
    ) {
      throw new StaleCompletion(token.operationId);
    }
    return this.end(token) as OfKind<K>;
  }
}
