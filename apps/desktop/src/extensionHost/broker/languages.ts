/**
 * A part talks to its own servers (`languages`; `docs/editor-extensions.md`,
 * "A part talks to its own servers", the master's decision 14). The broker
 * has checked the capability; what is here is the rest:
 *
 * - **Whose server.** Only one the calling part's own manifest entry
 *   declares (`parts.<role>.servers`, by `id`). The server runs in the host
 *   that runs the part (a part's servers are given to the host of its
 *   role), so that host is where a message goes, and that host checks
 *   again that the server is the extension's. A `ui` part's servers are
 *   the UI host's own (LS14), DevHub's rather than a Workspace's: its
 *   messages go to this process's LSP client over an in-process port
 *   (`attachUi`), the same wire.
 * - **What the host is told.** Which methods the parts hear (`onNotification`),
 *   answer (`onRequest`) and hook (`middleware`) of each server, the whole
 *   set each time a subscription comes or goes (`lsp/part/hooks`).
 * - **What the host asks.** The server's notification and request, and a
 *   hooked message, to the subscriptions of the parts in that Workspace;
 *   hooks run one after another, in the order they were set.
 */

import {
  LSP_UNHOOKED,
  type BrokerExtension,
  type LspPartMessage,
} from "../../ipc/extensionBroker.js";
import {
  RPC_ERRORS,
  RpcError,
  type JsonValue,
  type RpcPeer,
} from "../../ipc/extensionHost.js";
import type { ApiMemberName, PartRole } from "../../ipc/extensionManifest.js";
import { PART_CALL_TIMEOUT_MS } from "../parts/processes.js";
import type { Caller, Service, SubscriptionView } from "./broker.js";

const HOOK_MEMBERS = [
  "languages.onNotification",
  "languages.onRequest",
  "languages.middleware",
] as const satisfies readonly ApiMemberName[];

/** What the languages need of the broker. */
export interface LanguagesBroker {
  serve(member: ApiMemberName, service: Service): void;
  publish(
    member: ApiMemberName,
    args: readonly JsonValue[],
    filter: (subscription: SubscriptionView) => boolean,
  ): void;
  subscriptionsOf(
    member: ApiMemberName,
    filter: (subscription: SubscriptionView) => boolean,
  ): readonly SubscriptionView[];
  ask(
    member: ApiMemberName,
    message: string,
    args: readonly JsonValue[],
    filter: (subscription: SubscriptionView) => boolean,
    what: string,
  ): Promise<JsonValue>;
  /** The port of the host serving `role` in `workspace` (its parts' servers run there), if connected. */
  hostServing(role: PartRole, workspace: string): RpcPeer | undefined;
  /** The port of the host running `role` of `repository` in `workspace`, if it is connected. */
  hostOf(
    repository: string,
    role: PartRole,
    workspace: string,
  ): RpcPeer | undefined;
  extension(repository: string): BrokerExtension | undefined;
}

function refused(message: string): RpcError {
  return new RpcError({ code: RPC_ERRORS.refused, message });
}

function strings(value: JsonValue | undefined): string[] {
  return Array.isArray(value)
    ? value.filter((one): one is string => typeof one === "string")
    : [];
}

export class BrokerLanguages {
  readonly #broker: LanguagesBroker;
  /** The UI host's own LSP client: the `ui` parts' servers (LS14). */
  #ui: RpcPeer | undefined;

  constructor(broker: LanguagesBroker) {
    this.#broker = broker;
    broker.serve("languages.sendRequest", async (caller, args) => {
      const [server, method, params] = args;
      const host = this.#host(caller, server);
      return host.request(
        "lsp/part/request",
        this.#message(caller, server, method, params),
        PART_CALL_TIMEOUT_MS,
      );
    });
    broker.serve("languages.sendNotification", (caller, args) => {
      const [server, method, params] = args;
      this.#host(caller, server).notify(
        "lsp/part/notify",
        this.#message(caller, server, method, params),
      );
      return null;
    });
    for (const member of HOOK_MEMBERS) {
      broker.serve(member, (caller, args) => {
        const server = args[0];
        this.#host(caller, server);
        if (typeof args[1] !== "string" && member !== "languages.middleware")
          throw refused(`${member} takes a method name`);
        if (member === "languages.middleware") {
          const lifecycle = strings(args[1]).filter((one) =>
            LSP_UNHOOKED.has(one),
          );
          if (lifecycle.length > 0)
            throw refused(
              `${lifecycle.join(", ")} take no middleware: they are the lifecycle's`,
            );
        }
        this.#push(
          caller.extension.repository,
          caller.role,
          caller.workspace,
          server as string,
        );
        return null;
      });
    }
  }

  /** A host's port: what its parts' servers send to the parts. */
  attachHost(
    rpc: RpcPeer,
    workspace: string,
    started: (repository: string, role: PartRole) => boolean,
  ): void {
    this.#listen(rpc, workspace, (repository, role) =>
      role === "ui" ? false : started(repository, role),
    );
  }

  /**
   * The UI host's own LSP client (LS14), on an in-process port: what the
   * `ui` parts' servers send to them. Those servers are DevHub's, so a
   * subscription's Workspace is `null`, as a `ui` part's is.
   */
  attachUi(rpc: RpcPeer): void {
    this.#ui = rpc;
    rpc.onClose(() => {
      if (this.#ui === rpc) this.#ui = undefined;
    });
    this.#listen(rpc, null, (_repository, role) => role === "ui");
  }

  #listen(
    rpc: RpcPeer,
    workspace: string | null,
    started: (repository: string, role: PartRole) => boolean,
  ): void {
    const roleOf = (message: LspPartMessage): PartRole => {
      const role = this.#declaring(message.extension, message.server);
      if (role === undefined || !started(message.extension, role))
        throw refused(
          `the host spoke for ${message.server} of ${message.extension}, which no part it runs declares`,
        );
      return role;
    };
    const ours =
      (message: LspPartMessage, role: PartRole) =>
      (subscription: SubscriptionView): boolean =>
        subscription.repository === message.extension &&
        subscription.role === role &&
        subscription.workspace === workspace &&
        subscription.args[0] === message.server;
    rpc.on("lsp/part/notification", (message) => {
      let role: PartRole;
      try {
        role = roleOf(message);
      } catch {
        return;
      }
      this.#broker.publish(
        "languages.onNotification",
        [message.params],
        (one) => ours(message, role)(one) && one.args[1] === message.method,
      );
    });
    rpc.handle("lsp/part/asked", (message) => {
      const role = roleOf(message);
      return this.#broker.ask(
        "languages.onRequest",
        "languages.serverRequest",
        [message.params],
        (one) => ours(message, role)(one) && one.args[1] === message.method,
        `${message.method} of ${message.server}`,
      );
    });
    rpc.handle("lsp/part/hook", async (message) => {
      const role = roleOf(message);
      const hooks = this.#broker.subscriptionsOf(
        "languages.middleware",
        (one) =>
          ours(message, role)(one) &&
          strings(one.args[1]).includes(message.method) &&
          strings(one.args[2]).includes(message.hook),
      );
      let value = message.params;
      for (const hook of hooks) {
        value = await this.#broker.ask(
          "languages.middleware",
          message.hook === "send" ? "languages.send" : "languages.receive",
          [message.method, value],
          (one) =>
            one.id === hook.id &&
            one.repository === hook.repository &&
            one.role === hook.role,
          `the ${message.hook} hook of ${message.method}`,
        );
      }
      return value;
    });
  }

  /**
   * A subscription of `languages` came or went: its server's whole set to
   * its host again.
   */
  changed(subscription: SubscriptionView & { member: string }): void {
    if (
      !(HOOK_MEMBERS as readonly string[]).includes(subscription.member) ||
      (subscription.workspace === null) !== (subscription.role === "ui") ||
      typeof subscription.args[0] !== "string"
    )
      return;
    this.#push(
      subscription.repository,
      subscription.role,
      subscription.workspace,
      subscription.args[0],
    );
  }

  #push(
    repository: string,
    role: PartRole,
    workspace: string | null,
    server: string,
  ): void {
    // By the role it serves, not the parts it runs: a part that ended
    // takes its hooks with it, told to the host it ran on.
    const host =
      role === "ui" || workspace === null
        ? this.#ui
        : this.#broker.hostServing(role, workspace);
    if (host === undefined || host.closed) return;
    const of = (member: ApiMemberName): readonly SubscriptionView[] =>
      this.#broker.subscriptionsOf(
        member,
        (one) =>
          one.repository === repository &&
          one.role === role &&
          one.workspace === workspace &&
          one.args[0] === server,
      );
    const methods = (
      member: ApiMemberName,
      hook?: "send" | "receive",
    ): string[] => [
      ...new Set(
        of(member).flatMap((one) =>
          hook === undefined
            ? strings([one.args[1] ?? null])
            : strings(one.args[2]).includes(hook)
              ? strings(one.args[1])
              : [],
        ),
      ),
    ];
    host.notify("lsp/part/hooks", {
      extension: repository,
      server,
      notifications: methods("languages.onNotification"),
      requests: methods("languages.onRequest"),
      send: methods("languages.middleware", "send"),
      receive: methods("languages.middleware", "receive"),
    });
  }

  /** The role whose part of `repository` declares `server`. */
  #declaring(repository: string, server: string): PartRole | undefined {
    const manifest = this.#broker.extension(repository)?.manifest;
    if (manifest === undefined) return undefined;
    return (["ui", "machine", "toolchain"] as const).find((role) =>
      manifest.parts[role]?.servers.some((one) => one.id === server),
    );
  }

  /** The host of the caller's part, once `server` is the part's own. */
  #host(caller: Caller, server: JsonValue | undefined): RpcPeer {
    if (typeof server !== "string")
      throw refused("a server is named by its id");
    const part = caller.extension.manifest.parts[caller.role];
    const who = `the ${caller.role} part of ${caller.extension.manifest.name}`;
    if (part === undefined || !part.servers.some((one) => one.id === server))
      throw refused(`${server} is not a server ${who} declares`);
    if (caller.role === "ui" || caller.workspace === null) {
      const ui = this.#ui;
      if (ui === undefined || ui.closed)
        throw refused(`the UI host's language servers are not reachable`);
      return ui;
    }
    const host = this.#broker.hostOf(
      caller.extension.repository,
      caller.role,
      caller.workspace,
    );
    if (host === undefined || host.closed)
      throw refused(`the host of ${who} is not connected`);
    return host;
  }

  #message(
    caller: Caller,
    server: JsonValue | undefined,
    method: JsonValue | undefined,
    params: JsonValue | undefined,
  ): LspPartMessage {
    if (typeof method !== "string")
      throw refused("a method is named by a string");
    return {
      extension: caller.extension.repository,
      server: server as string,
      method,
      params: params ?? null,
    };
  }
}
