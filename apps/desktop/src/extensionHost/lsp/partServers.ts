/**
 * The parts' hold on their own servers here, through the broker's port
 * (`languages`; `docs/language-servers.md`, "A part talks to its own
 * servers"): what they ask and tell a server, what they hook of it, and
 * what they say of it.
 */

import { failureText } from "../../model/failure.js";
import type { JsonValue } from "../../model/jsonValue.js";
import { LSPErrorCodes } from "vscode-languageserver-protocol/node";

import type { LspPartHooks } from "../../ipc/extensionBroker.js";
import {
  RPC_ERRORS,
  RpcError,
  type HostConfiguration,
  type HostLogLevel,
  type LspServerConfigWire,
  type LspServerStatus,
  type RpcPeer,
} from "../../ipc/extensionHost.js";
import { rpcErrorOf } from "./convert.js";
import type { PartHookSet, PartLink } from "./partHooks.js";
import type { LanguageServer } from "./server.js";

/** How long a part's server's start waits for the broker's port. */
const BROKER_WAIT_MS = 30_000;
/** How long its launch may take: the part may start, and its approval wait on the person. */
const LAUNCH_TIMEOUT_MS = 10 * 60_000;

interface Ready {
  readonly configuration: HostConfiguration;
}

/** What it needs of the client. */
export interface PartServersClient {
  /** Main's answer; its servers those named now. */
  readonly ready: Promise<Ready>;
  /** The instances there are of the server `name`. */
  instances(name: string): readonly LanguageServer[];
  /** A part said something else of `server`; `serving`: whether it serves changed. */
  statusChanged(server: string, serving: boolean): void;
  readonly log: (level: HostLogLevel, text: string) => void;
}

export class PartServers {
  readonly #client: PartServersClient;
  /** The UI host's port, the broker's: a part's servers' way to their parts. */
  #broker: RpcPeer | undefined;
  /** What the parts hear, answer and hook, by server name (the broker's set). */
  readonly #partHooks = new Map<string, PartHookSet>();
  /** Launches waiting for the broker's port. */
  readonly #brokerWaiters: ((rpc: RpcPeer) => void)[] = [];
  /** What a server's part says of it (`languages.setStatus`), by server name. */
  readonly #partStatus = new Map<string, LspServerStatus>();

  constructor(client: PartServersClient) {
    this.#client = client;
  }

  /** What a part says of the server `name`; none: nothing. */
  status(name: string): LspServerStatus | undefined {
    return this.#partStatus.get(name);
  }

  /** The notifications of `name` its parts deliberately do not hear, each with why. */
  ignored(name: string): readonly (readonly [string, string])[] {
    return [...(this.#partHooks.get(name)?.ignored ?? [])];
  }

  /**
   * The broker's port: a part's messages to its own servers
   * here, and what they hear, answer and hook of them.
   */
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
        message.extension,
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
          this.#partServer(ready, message.extension, message.server).partNotify(
            message.method,
            message.params,
          );
        } catch (failure: unknown) {
          this.#client.log(
            "warn",
            `${message.extension}'s ${message.method} to ${message.server} was not sent: ${failureText(failure)}`,
          );
        }
      });
    });
    rpc.on("lsp/part/hooks", (hooks) => {
      void this.#client.ready.then((ready) => {
        if (!this.#declares(ready, hooks.extension, hooks.server)) {
          this.#client.log(
            "warn",
            `the broker hooked ${hooks.server} for ${hooks.extension}, which declares no such server here`,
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

  /**
   * A part's word on its server: the pages hear the servers again, and,
   * when whether it serves changed, what its documents are provided.
   */
  #setPartStatus(server: string, status: LspServerStatus | null): void {
    const before = this.#partStatus.get(server);
    if (JSON.stringify(before ?? null) === JSON.stringify(status)) return;
    if (status === null) this.#partStatus.delete(server);
    else this.#partStatus.set(server, status);
    this.#client.statusChanged(
      server,
      (before?.serving ?? true) !== (status?.serving ?? true),
    );
  }

  /** Whether `name` is a server of `extension`'s parts here (not the settings', not another's). */
  #declares(ready: Ready, extension: string, name: string): boolean {
    const config = ready.configuration.servers.find((one) => one.name === name);
    return (
      config?.source.kind === "part" && config.source.extension === extension
    );
  }

  /** `extension`'s running server `name`, for its parts; refused otherwise. */
  #partServer(ready: Ready, extension: string, name: string): LanguageServer {
    if (!this.#declares(ready, extension, name))
      throw new RpcError({
        code: RPC_ERRORS.invalidParams,
        message: `${extension} declares no server ${name} here`,
      });
    const instances = this.#client.instances(name);
    const running = instances.filter((one) => one.state === "running");
    if (running.length === 1) return running[0]!;
    if (running.length > 1)
      throw new RpcError({
        code: RPC_ERRORS.invalidParams,
        message: `${name} runs at ${running.map((one) => one.root).join(", ")}: which one is not known`,
      });
    const one = instances[0];
    throw new RpcError({
      code: LSPErrorCodes.RequestFailed,
      message:
        one === undefined
          ? `${name} is not running: it starts with a document of its languages`
          : `${name} is ${one.state}${one.message === undefined ? "" : `: ${one.message}`}`,
    });
  }

  /** A part's server's way to its parts, through the broker. */
  link(config: LspServerConfigWire): PartLink | undefined {
    if (config.source.kind !== "part") return undefined;
    const extension = config.source.extension;
    const server = config.name;
    const broker = (): RpcPeer => {
      const rpc = this.#broker;
      if (rpc === undefined || rpc.closed)
        throw new Error("the broker is not reachable");
      return rpc;
    };
    return {
      hooks: () => this.#partHooks.get(server),
      notification: (method, params) => {
        this.#broker?.notify("lsp/part/notification", {
          extension,
          server,
          method,
          params: params as JsonValue,
        });
      },
      request: async (method, params) =>
        broker().request("lsp/part/asked", {
          extension,
          server,
          method,
          params: params as JsonValue,
        }),
      hook: async (hook, method, value) =>
        broker().request("lsp/part/hook", {
          extension,
          server,
          method,
          params: value as JsonValue,
          hook,
        }),
      launch: async (launch) =>
        (await this.#brokerSoon(server)).request(
          "lsp/part/launch",
          { extension, server, launch },
          LAUNCH_TIMEOUT_MS,
        ),
    };
  }

  /**
   * The broker's port, waited for up to `BROKER_WAIT_MS` when it is not
   * attached yet (a host's first documents can come before it); a part's
   * server is not started without its launch being asked.
   */
  #brokerSoon(server: string): Promise<RpcPeer> {
    const rpc = this.#broker;
    if (rpc !== undefined && !rpc.closed) return Promise.resolve(rpc);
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
            `the broker was not reachable within ${String(BROKER_WAIT_MS / 1000)} s to ask ${server}'s launch`,
          ),
        );
      }, BROKER_WAIT_MS);
      this.#brokerWaiters.push(waiter);
    });
  }
}

/** The broker's set for a server, none when it holds nothing. */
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
