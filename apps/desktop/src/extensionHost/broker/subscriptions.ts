/**
 * What the parts hold of the broker: each subscription and registration
 * (`commands.register`, `ui.onDidChangeActive`, …), from the call that made
 * it until its `Disposable` or its part ends it, and the messages sent to
 * them (`BROKER_MESSAGES`).
 */

import type { JsonValue } from "../../model/jsonValue.js";
import { type RpcPeer, refused } from "../../ipc/extensionHost.js";
import {
  BROKER_MESSAGES,
  type ApiMemberName,
} from "../../model/extensions/apiMembers.js";
import { PART_CALL_TIMEOUT_MS } from "../../ipc/extensionBroker.js";
import type { PlacedPart } from "../../ipc/extensionBroker.js";
import { placedPartKey } from "./placedPart.js";
import type { Service } from "./access.js";

/**
 * A subscription's key: a part's ids are its own, so the same extension's
 * part in two Workspaces (two connections) must not share one.
 */
function keyOf(one: PlacedPart & Pick<Subscription, "id">): string {
  return placedPartKey(one, one.id);
}

export interface Subscription extends PlacedPart {
  /** The port its part is on. */
  readonly connection: { readonly rpc: RpcPeer };
  readonly member: ApiMemberName;
  readonly id: string;
  /** The member's arguments (`commands.register`'s id). */
  readonly args: readonly JsonValue[];
}

/** A subscription as its asker reads it. */
export type SubscriptionView = Pick<
  Subscription,
  keyof PlacedPart | "id" | "args"
>;

export interface SubscriptionsPorts {
  /** A part failed on a message nobody waits for. */
  failed(subscription: Subscription, message: string, failure: unknown): void;
  /** One ended, by its part or with it. */
  dropped(subscription: Subscription): void;
}

function messageFor(member: ApiMemberName): string {
  const message = Object.entries(BROKER_MESSAGES).find(
    ([, entry]) => entry.for === member,
  )?.[0];
  if (message === undefined) throw new Error(`${member} has no message`);
  return message;
}

/** What every group of members' services is made of: how it serves a member, and what it tells the parts. */
export interface MemberServices
  extends Pick<Subscriptions, "ask" | "publish" | "subscriptionsOf"> {
  serve(member: ApiMemberName, service: Service): void;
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

  /** The part's `Disposable`: on the port it was made on alone. */
  end(
    connection: Subscription["connection"],
    one: Pick<Subscription, "repository" | "role" | "workspace" | "id">,
  ): void {
    const key = keyOf(one);
    const subscription = this.#held.get(key);
    if (subscription?.connection !== connection) return;
    this.#held.delete(key);
    this.#ports.dropped(subscription);
  }

  /** The subscriptions of `member` that `filter` takes. */
  subscriptionsOf(
    member: ApiMemberName,
    filter: (subscription: SubscriptionView) => boolean,
  ): readonly SubscriptionView[] {
    return [...this.#held.values()].filter(
      (subscription) => subscription.member === member && filter(subscription),
    );
  }

  /**
   * Send `message` of `member` to the one subscription `filter` takes and
   * answer with what its part answers (a failure is the part's, in its
   * words). No such subscription is refused.
   */
  async ask(
    member: ApiMemberName,
    message: string,
    args: readonly JsonValue[],
    filter: (subscription: SubscriptionView) => boolean,
    what: string,
  ): Promise<JsonValue> {
    const subscription = [...this.#held.values()].find(
      (one) => one.member === member && filter(one),
    );
    if (subscription === undefined) throw refused(`${what} is not registered`);
    return subscription.connection.rpc.request(
      "part/event",
      {
        extension: subscription.repository,
        role: subscription.role,
        message,
        subscription: subscription.id,
        args,
      },
      PART_CALL_TIMEOUT_MS,
    );
  }

  /**
   * Send a `BROKER_MESSAGES` entry to every subscription of `member` that
   * `filter` takes; `id`
   * is the part's subscription id, given to the member's service. A part
   * that failed on it is in its log, and told to `failed` too.
   */
  publish(
    member: ApiMemberName,
    args: readonly JsonValue[],
    filter: (subscription: SubscriptionView) => boolean,
    failed?: (failure: unknown) => void,
  ): void {
    const message = messageFor(member);
    for (const subscription of this.#held.values()) {
      if (subscription.member !== member || !filter(subscription)) continue;
      subscription.connection.rpc
        .request(
          "part/event",
          {
            extension: subscription.repository,
            role: subscription.role,
            message,
            subscription: subscription.id,
            args,
          },
          PART_CALL_TIMEOUT_MS,
        )
        .catch((failure: unknown) => {
          this.#ports.failed(subscription, message, failure);
          failed?.(failure);
        });
    }
  }

  /** Let go of those `which` takes: their part ended. */
  drop(which: (subscription: Subscription) => boolean): void {
    for (const [key, subscription] of this.#held) {
      if (!which(subscription)) continue;
      this.#held.delete(key);
      this.#ports.dropped(subscription);
    }
  }
}
