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

import type { OperationId, AgentId, WorkspaceId } from "./ids.js";
import type { CloseInspectionInputs } from "./closeInspection.js";
import type { MachineId } from "./machineId.js";
import type { WorkspaceCloseRollback } from "./appModel.js";
import type { AgentAsk } from "./agentLaunch.js";
import { namedFailureAt } from "./failure.js";
import {
  type UserIntent,
  operationToken,
  sameToken,
  StaleCompletion,
  type NavigationReason,
  type OperationToken,
} from "./intents.js";
import { InvariantViolation } from "./invariant.js";
import { setCapped } from "./setCapped.js";

/** How many that are over are remembered as such. */
const REMEMBERED = 1024;

/** An open that has no row yet. */
export interface OpenAsk {
  /** Its Workspace is selected, and why; or it is not (`IntentFocus`). */
  readonly select:
    | { readonly kind: "no" }
    | {
        readonly kind: "yes";
        readonly reason: NavigationReason | undefined;
      };
  /** `open_folder`'s `managed`. */
  readonly managed: boolean;
  /** `open_folder`'s `byPerson`. */
  readonly byPerson: boolean;
}

/** `create_agent`, for an Agent that is not made yet. */
export interface Launch
  extends Pick<
    Extract<UserIntent, { kind: "create_agent" }>,
    "workspaceId" | "profileId" | "name" | "meta" | "place" | "at"
  > {
  readonly ask: AgentAsk;
  /** Asked for with `focus: "none"`. */
  readonly unfocused: boolean;
}

/**
 * A close that is still asking its questions. The answer to the folder
 * question was given before the close was asked for.
 */
export type CloseRequest = Pick<
  Extract<UserIntent, { kind: "request_close_workspace" }>,
  "workspaceId" | "worktree" | "byPerson"
>;

type OfAgent<Kind> = Kind extends string
  ? { readonly kind: Kind; readonly agentId: AgentId }
  : never;

/** Each with what its end needs. */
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
      readonly agentId: AgentId;
      /**
       * What it is made with, once its profile is known; absent where it is
       * made already and tried again. From there what it was asked for with
       * is the Agent's own (`Agent.ask`).
       */
      readonly launch?: Launch;
    }
  | OfAgent<"launch_agent" | "reconcile_agent">
  | {
      readonly kind: "close_agent";
      readonly agentId: AgentId;
      /** A failure is asked about (`agent_close`'s `failed`), not thrown. */
      readonly asks: boolean;
    }
  | {
      readonly kind: "restart_agent";
      readonly agentId: AgentId;
      /** It switched its Agent's profile, which is written down at its end. */
      readonly switched: boolean;
    }
  /** One round, one machine: two machines' rounds overlap by design. */
  | { readonly kind: "reconcile_agents"; readonly machine: MachineId }
  | { readonly kind: "inspect_workspace"; readonly request: CloseRequest }
  | {
      readonly kind: "close_workspace";
      readonly workspaceId: WorkspaceId;
      readonly request: CloseRequest;
      readonly inspected: CloseInspectionInputs;
    }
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

export class Remembered<K, V> {
  private readonly entries = new Map<K, V>();

  set(key: K, value: V): void {
    setCapped(this.entries, key, value, REMEMBERED);
  }

  get(key: K): V | undefined {
    return this.entries.get(key);
  }
}

export class OperationLedger {
  private readonly underWay = new Map<OperationId, UnderWay>();
  private readonly over = new Remembered<OperationId, true>();
  private generation = 0;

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

  get(id: OperationId): Operation | undefined {
    return this.underWay.get(id)?.operation;
  }

  /** Oldest first. */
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

  /** Not of one that is over. */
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

  /** Stale where the operation is another than `kind` and `is` say. */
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
