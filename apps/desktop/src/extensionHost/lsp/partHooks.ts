import type {
  ServerLaunch,
  ServerLaunchOverride,
} from "../../../../../packages/extension-api/devhub.js";
import { LSP_UNHOOKED, type HookWay } from "../../ipc/extensionBroker.js";
import { failureText } from "../../model/failure.js";
import type { CancellationToken, LspConnection } from "./connection.js";

export interface PartHookSet {
  readonly notifications: ReadonlySet<string>;
  readonly requests: ReadonlySet<string>;
  readonly send: ReadonlySet<string>;
  readonly receive: ReadonlySet<string>;
  readonly ignored: ReadonlyMap<string, string>;
}

export interface PartLink {
  /** None when no part holds anything of it. */
  hooks(): PartHookSet | undefined;
  notification(method: string, params: unknown): void;
  request(method: string, params: unknown): Promise<unknown>;
  hook(hook: HookWay, method: string, value: unknown): Promise<unknown>;
  launch(launch: ServerLaunch): Promise<ServerLaunchOverride | null>;
}

export class PartHooks {
  /** None for a server of the settings. */
  readonly #link: PartLink | undefined;
  readonly #anomaly: (line: string) => void;
  /**
   * What goes to it waits in the outbox, and what comes from it in the inbox,
   * while a part's hook has a message; with none it passes at once.
   */
  #outbox: Promise<void> = Promise.resolve();
  #outboxDepth = 0;
  #inbox: Promise<void> = Promise.resolve();
  #inboxDepth = 0;

  constructor(link: PartLink | undefined, anomaly: (line: string) => void) {
    this.#link = link;
    this.#anomaly = anomaly;
  }

  #hooked(way: HookWay, method: string): boolean {
    return (
      !LSP_UNHOOKED.has(method) &&
      (this.#link?.hooks()?.[way].has(method) ?? false)
    );
  }

  #atOnce(hooked: boolean): boolean {
    return this.#outboxDepth === 0 && !hooked;
  }

  /** A notification of DevHub's, or (`hook` false) a part's own. */
  notify(
    connection: LspConnection,
    method: string,
    params: unknown,
    hook: boolean,
  ): void {
    const hooked = hook && this.#hooked("send", method);
    if (this.#atOnce(hooked)) {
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

  async ask(
    connection: LspConnection,
    method: string,
    params: unknown,
    token: CancellationToken | undefined,
    hook: boolean,
  ): Promise<unknown> {
    const hooked = hook && this.#hooked("send", method);
    let answer: Promise<unknown>;
    if (this.#atOnce(hooked)) {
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
   * DevHub's own news of it (`LSP_INLINE_EVENTS`), to its parts. Whether anyone
   * heard it.
   */
  tellParts(method: string, params: unknown): boolean {
    const link = this.#link;
    if (!(link?.hooks()?.notifications.has(method) ?? false)) return false;
    link!.notification(method, params);
    return true;
  }

  /**
   * A notification from it, to DevHub's `listener` and the parts that hear it.
   * Whether anyone heard it.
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
