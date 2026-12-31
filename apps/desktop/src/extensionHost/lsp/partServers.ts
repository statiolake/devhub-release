/**
 * The parts' hold on their own servers here, through the broker's port
 * (`docs/language-servers.md`, "A part talks to its own servers").
 */

import type { ExtensionKey } from "../../model/extensionKey.js";
import { sameJson } from "../../model/jsonValue.js";
import { limitLength } from "../../model/amounts.js";
import { PART_START_MS } from "../../ipc/extensionCommands.js";
import type { HostedServer } from "../../model/hostedServer.js";
import { failureText } from "../../model/failure.js";
import type { JsonValue } from "../../model/jsonValue.js";
import { LSPErrorCodes } from "vscode-languageserver-protocol/node";

import type {
  LspPartHooks,
  LspPartMessage,
} from "../../ipc/extensionBroker.js";
import {
  isOpen,
  RpcError,
  type HostLogLevel,
  type LspServerStatus,
  type RpcPeer,
  invalidParams,
} from "../../ipc/extensionHost.js";
import { rpcErrorOf } from "./convert.js";
import type { PartHookSet, PartLink } from "./partHooks.js";
import type { LanguageServer } from "./server.js";
import type { Ready as ClientReady } from "./client.js";

const BROKER_WAIT_MS = 30_000;

type Ready = Readonly<Pick<ClientReady, "configuration">>;

export interface PartServersClient {
  readonly ready: Promise<Ready>;
  instances(name: string): readonly LanguageServer[];
  /** A part said something else of `server`; `serving`: whether it serves changed. */
  statusChanged(server: string, serving: boolean): void;
  readonly log: (level: HostLogLevel, text: string) => void;
}

export function isServing(status: LspServerStatus | null | undefined): boolean {
  return status?.serving ?? true;
}

export class PartServers {
  readonly #client: PartServersClient;
  #broker: RpcPeer | undefined;
  /** By server name. */
  readonly #partHooks = new Map<string, PartHookSet>();
  readonly #brokerWaiters: ((rpc: RpcPeer) => void)[] = [];
  /** By server name. */
  readonly #partStatus = new Map<string, LspServerStatus>();

  constructor(client: PartServersClient) {
    this.#client = client;
  }

  status(name: string): LspServerStatus | undefined {
    return this.#partStatus.get(name);
  }

  ignored(name: string): readonly (readonly [string, string])[] {
    return [...(this.#partHooks.get(name)?.ignored ?? [])];
  }

  attach(rpc: RpcPeer): void {
    this.#broker = rpc;
    for (const waiter of this.#brokerWaiters.splice(0)) waiter(rpc);
    rpc.onClose(() => {
      if (this.#broker !== rpc) return;
      this.#broker = undefined;
      this.#partHooks.clear();
      for (const server of [...this.#partStatus.keys()])
        this.#setPartStatus(server, null);
    });
    rpc.handle("lsp/part/request", async (message) => {
      const server = this.#partServer(
        await this.#client.ready,
        message.repository,
        message.server,
      );
      try {
        return (await server.partRequest(
          message.method,
          message.params,
        )) as JsonValue;
      } catch (failure: unknown) {
        throw rpcErrorOf(failure);
      }
    });
    rpc.on("lsp/part/notify", (message) => {
      void this.#client.ready.then((ready) => {
        try {
          this.#partServer(
            ready,
            message.repository,
            message.server,
          ).partNotify(message.method, message.params);
        } catch (failure: unknown) {
          this.#client.log(
            "warn",
            `${message.repository}'s ${message.method} to ${message.server} was not sent: ${failureText(failure)}`,
          );
        }
      });
    });
    rpc.on("lsp/part/hooks", (hooks) => {
      void this.#client.ready.then((ready) => {
        if (!this.#declares(ready, hooks.repository, hooks.server)) {
          this.#client.log(
            "warn",
            `the broker hooked ${hooks.server} for ${hooks.repository}, which declares no such server here`,
          );
          return;
        }
        const set = hookSetOf(hooks);
        if (set === undefined) this.#partHooks.delete(hooks.server);
        else this.#partHooks.set(hooks.server, set);
        this.#setPartStatus(hooks.server, hooks.status);
      });
    });
  }

  #setPartStatus(server: string, status: LspServerStatus | null): void {
    const before = this.#partStatus.get(server);
    if (sameJson(before ?? null, status)) return;
    if (status === null) this.#partStatus.delete(server);
    else this.#partStatus.set(server, status);
    this.#client.statusChanged(server, isServing(before) !== isServing(status));
  }

  /** Whether `name` is a server of `repository`'s parts here (not the settings', not another's). */
  #declares(ready: Ready, repository: ExtensionKey, name: string): boolean {
    const config = ready.configuration.servers.find((one) => one.name === name);
    return (
      config?.source.kind === "part" && config.source.repository === repository
    );
  }

  /** `repository`'s running server `name`, for its parts; refused otherwise. */
  #partServer(
    ready: Ready,
    repository: ExtensionKey,
    name: string,
  ): LanguageServer {
    if (!this.#declares(ready, repository, name))
      throw invalidParams(`${repository} declares no server ${name} here`);
    const instances = this.#client.instances(name);
    const running = instances.filter((one) => one.state === "running");
    if (running.length === 1) return running[0]!;
    if (running.length > 1)
      throw invalidParams(
        `${name} runs at ${running.map((one) => one.root).join(", ")}: which one is not known`,
      );
    const one = instances[0];
    if (one !== undefined) throw rpcErrorOf(one.notRunning());
    throw new RpcError({
      code: LSPErrorCodes.RequestFailed,
      message: `${name} is not running: it starts with a document of its languages`,
    });
  }

  link(config: HostedServer): PartLink | undefined {
    if (config.source.kind !== "part") return undefined;
    const repository = config.source.repository;
    const server = config.name;
    const broker = (): RpcPeer => {
      const rpc = this.#broker;
      if (!isOpen(rpc)) throw new Error("the broker is not reachable");
      return rpc;
    };
    const of = (method: string, params: unknown): LspPartMessage => ({
      repository,
      server,
      method,
      params: params as JsonValue,
    });
    return {
      hooks: () => this.#partHooks.get(server),
      notification: (method, params) => {
        this.#broker?.notify("lsp/part/notification", of(method, params));
      },
      request: async (method, params) =>
        broker().request("lsp/part/asked", of(method, params)),
      hook: async (hook, method, value) =>
        broker().request("lsp/part/hook", {
          ...of(method, value),
          hook,
        }),
      launch: async (launch) =>
        (await this.#brokerSoon(server)).request(
          "lsp/part/launch",
          { repository, server, launch },
          PART_START_MS,
        ),
    };
  }

  /**
   * The broker's port, waited for: a host's first documents can come before it,
   * and a part's server is not started without its launch being asked.
   */
  #brokerSoon(server: string): Promise<RpcPeer> {
    const rpc = this.#broker;
    if (isOpen(rpc)) return Promise.resolve(rpc);
    return new Promise((resolve, reject) => {
      const waiter = (peer: RpcPeer): void => {
        clearTimeout(timer);
        resolve(peer);
      };
      const timer = setTimeout(() => {
        const at = this.#brokerWaiters.indexOf(waiter);
        if (at !== -1) this.#brokerWaiters.splice(at, 1);
        reject(
          new Error(
            `the broker was not reachable within ${limitLength(BROKER_WAIT_MS, "en")} to ask ${server}'s launch`,
          ),
        );
      }, BROKER_WAIT_MS);
      this.#brokerWaiters.push(waiter);
    });
  }
}

function hookSetOf(hooks: LspPartHooks): PartHookSet | undefined {
  if (
    hooks.notifications.length +
      hooks.requests.length +
      hooks.send.length +
      hooks.receive.length +
      Object.keys(hooks.ignored).length ===
    0
  )
    return undefined;
  return {
    notifications: new Set(hooks.notifications),
    requests: new Set(hooks.requests),
    send: new Set(hooks.send),
    receive: new Set(hooks.receive),
    ignored: new Map(Object.entries(hooks.ignored)),
  };
}
