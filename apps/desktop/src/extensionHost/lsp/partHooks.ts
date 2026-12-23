/**
 * One server's messages through its parts (`languages`;
 * `docs/language-servers.md`, "A part talks to its own servers"): what goes
 * to it and what comes from it, in order, whether a part's hook has a
 * message or not, and the parts that hear and answer it.
 */

import type { ServerLaunch } from "../../../../../packages/extension-api/devhub.js";
import { LSP_UNHOOKED } from "../../ipc/extensionBroker.js";
import { failureText } from "../../model/failure.js";
import type { CancellationToken, LspConnection } from "./connection.js";

/** What the parts of a server's extension hear, answer and hook of it, by method. */
export interface PartHookSet {
  readonly notifications: ReadonlySet<string>;
  readonly requests: ReadonlySet<string>;
  readonly send: ReadonlySet<string>;
  readonly receive: ReadonlySet<string>;
  /** The notifications they deliberately do not hear, each with why: heard, no anomaly. */
  readonly ignored: ReadonlyMap<string, string>;
}

/** A part's server's way to its parts (`languages`), through the broker. */
export interface PartLink {
  /** The broker's set now; none when no part holds anything of it. */
  hooks(): PartHookSet | undefined;
  notification(method: string, params: unknown): void;
  request(method: string, params: unknown): Promise<unknown>;
  hook(
    hook: "send" | "receive",
    method: string,
    value: unknown,
  ): Promise<unknown>;
  /** Its launch, asked of its part before each start (`resolveLaunch`): what to start instead, or `null`. */
  launch(launch: ServerLaunch): Promise<{
    readonly command?: readonly string[];
    readonly env?: { readonly [name: string]: string };
  } | null>;
}

export class PartHooks {
  /** Its parts' hold on it; none for a server of the settings. */
  readonly #link: PartLink | undefined;
  readonly #anomaly: (line: string) => void;
  /**
   * What goes to it and comes from it waits in these, in order, while a
   * part's hook has a message (`middleware`); with none it is sent and
   * heard at once.
   */
  #outbox: Promise<void> = Promise.resolve();
  #outboxDepth = 0;
  #inbox: Promise<void> = Promise.resolve();
  #inboxDepth = 0;

  constructor(link: PartLink | undefined, anomaly: (line: string) => void) {
    this.#link = link;
    this.#anomaly = anomaly;
  }

  /** Whether a part hooks `method` going `way`. */
  #hooked(way: "send" | "receive", method: string): boolean {
    return (
      !LSP_UNHOOKED.has(method) &&
      (this.#link?.hooks()?.[way].has(method) ?? false)
    );
  }

  /** A notification of DevHub's (or, `hook` false, a part's own), in order. */
  notify(
    connection: LspConnection,
    method: string,
    params: unknown,
    hook: boolean,
  ): void {
    const hooked = hook && this.#hooked("send", method);
    if (this.#outboxDepth === 0 && !hooked) {
      void connection.notify(method, params);
      return;
    }
    this.#outboxDepth++;
    this.#outbox = this.#outbox.then(async () => {
      let sent = params;
      try {
        if (hooked) sent = await this.#link!.hook("send", method, params);
      } catch (failure: unknown) {
        // Sent as DevHub wrote it: a dropped `didChange` would leave the
        // server's copy of the document behind for good.
        this.#anomaly(
          `a part's hook on ${method} failed, so it was sent unhooked: ${failureText(failure)}`,
        );
      }
      try {
        void connection.notify(method, sent);
      } finally {
        this.#outboxDepth--;
      }
    });
  }

  /** A request, in order with the notifications; a part's hooks on it when `hook`. */
  async ask(
    connection: LspConnection,
    method: string,
    params: unknown,
    token: CancellationToken | undefined,
    hook: boolean,
  ): Promise<unknown> {
    const hooked = hook && this.#hooked("send", method);
    let answer: Promise<unknown>;
    if (this.#outboxDepth === 0 && !hooked) {
      answer = connection.request(method, params, token);
    } else {
      this.#outboxDepth++;
      // Written in its turn; the answer is not waited for in the queue.
      const turn = this.#outbox.then(async () => {
        const sent = hooked
          ? await this.#link!.hook("send", method, params)
          : params;
        return { answer: connection.request(method, sent, token) };
      });
      this.#outbox = turn.then(
        () => {
          this.#outboxDepth--;
        },
        (failure: unknown) => {
          this.#outboxDepth--;
          this.#anomaly(
            `${method} was not sent: a part's hook failed: ${failureText(failure)}`,
          );
        },
      );
      answer = (await turn).answer;
    }
    const result = await answer;
    if (!(hook && this.#hooked("receive", method))) return result;
    try {
      return await this.#link!.hook("receive", method, result);
    } catch (failure: unknown) {
      this.#anomaly(
        `the answer to ${method} was not read: a part's hook failed: ${failureText(failure)}`,
      );
      throw failure;
    }
  }

  /**
   * DevHub's own news of it to its parts (`LSP_INLINE_EVENTS`): heard
   * by the parts of its extension that listen for `method`, never sent to
   * the server. Whether anyone heard it.
   */
  tellParts(method: string, params: unknown): boolean {
    const link = this.#link;
    if (!(link?.hooks()?.notifications.has(method) ?? false)) return false;
    link!.notification(method, params);
    return true;
  }

  /**
   * A notification from it: to DevHub's `listener` and the parts that hear
   * it, through their `receive` hooks, in order. Whether anyone heard it.
   */
  heard(
    method: string,
    params: unknown,
    listener: ((params: unknown) => void) | undefined,
  ): boolean {
    const link = this.#link;
    const hooks = link?.hooks();
    const listened = hooks?.notifications.has(method) ?? false;
    if (listener === undefined && !listened)
      // Declared not heard, with why (`ignoreNotifications`): heard.
      return hooks?.ignored.has(method) ?? false;
    const deliver = (value: unknown): void => {
      listener?.(value);
      if (listened) link?.notification(method, value);
    };
    const hooked = this.#hooked("receive", method);
    if (this.#inboxDepth === 0 && !hooked) {
      deliver(params);
      return true;
    }
    this.#inboxDepth++;
    this.#inbox = this.#inbox.then(async () => {
      try {
        deliver(hooked ? await link!.hook("receive", method, params) : params);
      } catch (failure: unknown) {
        this.#anomaly(
          `${method} was not heard: a part's hook failed: ${failureText(failure)}`,
        );
      } finally {
        this.#inboxDepth--;
      }
    });
    return true;
  }
}
