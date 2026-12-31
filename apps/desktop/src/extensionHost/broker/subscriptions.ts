/**
 * What the parts hold of the broker: each subscription and registration
 * (`commands.register`, `ui.onDidChangeActive`, …), from the call that made
 * it until its `Disposable` or its part ends it, and the messages sent to
 * them (`BROKER_MESSAGES`).
 */

import type { WorkspaceId } from "../../model/ids.js";
import type { JsonValue } from "../../model/jsonValue.js";
import { type RpcPeer, refused } from "../../ipc/extensionHost.js";
import {
  messagesFor,
  type ApiMemberName,
} from "../../model/extensions/apiMembers.js";
import {
  PART_CALL_TIMEOUT_MS,
  type PlacedPart,
} from "../../ipc/extensionBroker.js";
import { placedPartKey } from "./placedPart.js";
import type { Broker } from "./broker.js";

/**
 * A subscription's key: a part's ids are its own, so the same extension's
 * part in two Workspaces (two connections) must not share one.
 */
function keyOf(one: PlacedPart & Pick<Subscription, "id">): string {
  return placedPartKey(one, one.id);
}

export interface Subscription extends PlacedPart {
  readonly connection: { readonly rpc: RpcPeer };
  readonly member: ApiMemberName;
  readonly id: string;
  readonly args: readonly JsonValue[];
}

export type SubscriptionView = Pick<
  Subscription,
  keyof PlacedPart | "id" | "args"
>;

export interface SubscriptionsPorts {
  /** A part failed on a message nobody waits for. */
  failed(subscription: Subscription, message: string, failure: unknown): void;
  dropped(subscription: Subscription): void;
}

function messageFor(member: ApiMemberName): string {
  const [message] = messagesFor(member);
  if (message === undefined) throw new Error(`${member} has no message`);
  return message;
}

export const ofWorkspace =
  (workspaceId: WorkspaceId) =>
  ({ args }: SubscriptionView): boolean =>
    args[0] === workspaceId;

const sendTo = (
  { connection, repository, role, id }: Subscription,
  message: string,
  args: readonly JsonValue[],
): Promise<JsonValue> =>
  connection.rpc.request(
    "part/event",
    { repository, role, message, subscription: id, args },
    PART_CALL_TIMEOUT_MS,
  );

/** What every group of members takes of the broker. */
export interface MemberServices
  extends Pick<Subscriptions, "ask" | "publish" | "subscriptionsOf"> {
  readonly serve: Broker["serve"];
}

export class Subscriptions {
  readonly #ports: SubscriptionsPorts;
  readonly #held = new Map<string, Subscription>();

  constructor(ports: SubscriptionsPorts) {
    this.#ports = ports;
  }

  hold(subscription: Subscription): void {
    this.#held.set(keyOf(subscription), subscription);
  }

  /** One its member refused: the part forgets it too, and nobody is told. */
  refuse(subscription: Subscription): void {
    this.#held.delete(keyOf(subscription));
  }

  /** On the port it was made on alone. */
  end(
    connection: Subscription["connection"],
    one: PlacedPart & Pick<Subscription, "id">,
  ): void {
    const key = keyOf(one);
    const subscription = this.#held.get(key);
    if (subscription?.connection !== connection) return;
    this.#held.delete(key);
    this.#ports.dropped(subscription);
  }

  subscriptionsOf(
    member: ApiMemberName,
    filter: (subscription: SubscriptionView) => boolean,
  ): readonly SubscriptionView[] {
    return this.#of(member, filter);
  }

  #of(
    member: ApiMemberName,
    filter: (subscription: SubscriptionView) => boolean,
  ): readonly Subscription[] {
    return [...this.#held.values()].filter(
      (subscription) => subscription.member === member && filter(subscription),
    );
  }

  /**
   * Asks the one subscription `filter` takes; `what` names it in the refusal
   * when there is none.
   */
  async ask(
    member: ApiMemberName,
    message: string,
    args: readonly JsonValue[],
    filter: (subscription: SubscriptionView) => boolean,
    what: string,
  ): Promise<JsonValue> {
    const [subscription] = this.#of(member, filter);
    if (subscription === undefined) throw refused(`${what} is not registered`);
    return sendTo(subscription, message, args);
  }

  /**
   * Tells every subscription `filter` takes. `failed` is told a part's failure
   * besides its log.
   */
  publish(
    member: ApiMemberName,
    args: readonly JsonValue[],
    filter: (subscription: SubscriptionView) => boolean,
    failed?: (failure: unknown) => void,
  ): void {
    const message = messageFor(member);
    for (const subscription of this.#of(member, filter)) {
      sendTo(subscription, message, args).catch((failure: unknown) => {
        this.#ports.failed(subscription, message, failure);
        failed?.(failure);
      });
    }
  }

  drop(which: (subscription: Subscription) => boolean): void {
    for (const [key, subscription] of this.#held) {
      if (!which(subscription)) continue;
      this.#held.delete(key);
      this.#ports.dropped(subscription);
    }
  }
}
