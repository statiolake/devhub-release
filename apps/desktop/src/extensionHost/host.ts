/**
 * The extension host (`docs/extensions.md`, "Hosts and the one RPC"), whatever
 * its roles: one `RpcPeer` per port of the mesh, what every host answers on
 * them (`host/*`), and the LSP client. It is given its channels (`entry.ts`),
 * so the tests give it their own.
 */

import type { Broker } from "./broker/broker.js";
import { ChannelEnd } from "./channelEnd.js";
import type { WorkspaceId } from "../model/ids.js";
import {
  isOpen,
  describePeer,
  HOST_CONFIGURATION_TIMEOUT_MS,
  RpcPeer,
  type HostIdentity,
  type HostLogLevel,
  type HostPeer,
  type HostPeerStatus,
  type HostConfiguration,
  type RpcChannel,
  type HostLog,
} from "../ipc/extensionHost.js";
import type { HostPlaceWire } from "../ipc/extensionBroker.js";
import { failureText } from "../model/failure.js";
import { LspClient, type LspClientOptions } from "./lsp/client.js";
import { NEVER_CONGESTED } from "./lsp/server.js";

export const STATUS_PING_TIMEOUT_MS = 5_000;

/**
 * How long main may take to judge a server's program (`host/program`): it
 * reads git in the place, a container's included. No answer, no start.
 */
const PROGRAM_CHECK_TIMEOUT_MS = 2 * 60_000;

const EARLY_LOG_LINES = 200;

export interface ExtensionHostOptions
  extends Pick<HostIdentity, "roles" | "pid" | "node" | "digest">,
    Pick<LspClientOptions, "now" | "redact">,
    Partial<Pick<LspClientOptions, "outbound" | "env">> {
  readonly stderr: (line: string) => void;
  /** Called with each port's peer once its `host/*` is answered. */
  readonly attach?: Broker["attach"];
}

interface Connection {
  readonly peer: HostPeer;
  readonly rpc: RpcPeer;
}

export class ExtensionHost {
  readonly #options: ExtensionHostOptions;
  readonly #identity: HostIdentity;
  readonly #started: number;
  readonly #connections = new Set<Connection>();
  readonly #early: HostLog[] = [];
  #main: RpcPeer | undefined;
  readonly #lsp: LspClient;
  /** Gives the servers main's answer, once it is asked; nothing after the first. */
  #configure!: (configuration: Promise<HostConfiguration>) => void;

  constructor(options: ExtensionHostOptions) {
    this.#options = options;
    const servesUi = options.roles.includes("ui");
    /**
     * Main, where it hears of this host's servers. It asks nothing of the UI
     * host's, which are its parts'.
     */
    const listening = (): RpcPeer | undefined =>
      servesUi || this.#main?.closed === true ? undefined : this.#main;
    this.#lsp = new LspClient({
      configuration: new Promise<HostConfiguration>((resolve) => {
        this.#configure = resolve;
      }),
      outbound: options.outbound ?? NEVER_CONGESTED,
      now: options.now,
      env: options.env ?? process.env,
      log: (level, text) => this.log(level, text),
      ...(options.redact === undefined ? {} : { redact: options.redact }),
      checkProgram: async (asked) => {
        const { refused } = await this.#mainRpc().request(
          "host/program",
          asked,
          PROGRAM_CHECK_TIMEOUT_MS,
        );
        return refused ?? undefined;
      },
      failing: (failures) => {
        listening()?.notify("host/serverFailures", { failures });
      },
      wanted: (servers) => {
        listening()?.notify("host/serversWanted", { servers });
      },
      ...(servesUi
        ? {
            folderOf: async (workspaceId: WorkspaceId) => {
              return (
                await this.#mainRpc().request("host/folder", { workspaceId })
              ).folder;
            },
          }
        : {}),
    });
    this.#started = options.now();
    this.#identity = {
      roles: [...options.roles],
      pid: options.pid,
      node: options.node,
      digest: options.digest,
    };
  }

  get identity(): HostIdentity {
    return this.#identity;
  }

  #mainRpc(): RpcPeer {
    if (!isOpen(this.#main)) throw new Error("main's port is not there");
    return this.#main;
  }

  peers(): readonly HostPeer[] {
    return [...this.#connections].map((connection) => connection.peer);
  }

  connect(peer: HostPeer, channel: RpcChannel, place?: HostPlaceWire): void {
    const name = describePeer(peer);
    const rpc = new RpcPeer(channel, {
      name,
      anomaly: (text) => this.log("warn", text),
    });
    const connection: Connection = { peer, rpc };
    this.#connections.add(connection);
    rpc.onClose(() => {
      this.#connections.delete(connection);
      if (this.#main === rpc) this.#main = undefined;
      // Main's own port closing is the host's ending, and saying so to
      // main is saying it to nobody.
      if (peer.kind !== "main") this.log("info", `${name} let go`);
    });
    rpc.handle("host/ping", () => this.#identity);
    rpc.handle("host/status", async () => ({
      identity: this.#identity,
      uptimeMs: this.#options.now() - this.#started,
      peers: await Promise.all(
        [...this.#connections]
          .filter((other) => other !== connection)
          .map((other) => this.#ping(other)),
      ),
    }));
    if (peer.kind === "page") this.#lsp.attachPage(rpc, peer.workspaceId);
    if (peer.kind === "ui") this.#lsp.attachBroker(rpc);
    this.#options.attach?.(peer, rpc, place);
    if (peer.kind === "main") {
      this.#main = rpc;
      rpc.on("host/suspend", () => this.#lsp.suspend());
      rpc.on("host/resume", () => this.#lsp.resume());
      rpc.on("host/servers", ({ servers, problems }) =>
        this.#lsp.reconfigure(servers, problems),
      );
      rpc.on("host/recheck", () => this.#lsp.recheck());
      rpc.on("host/workspaceSettings", ({ settings, restart }) =>
        this.#lsp.setWorkspaceSettings(settings, restart === true),
      );
      rpc.notify("host/hello", this.#identity);
      for (const line of this.#early.splice(0)) rpc.notify("host/log", line);
      const configuration = rpc.request(
        "host/configuration",
        null,
        HOST_CONFIGURATION_TIMEOUT_MS,
      );
      this.#configure(configuration);
      this.#configure = () => undefined;
    }
  }

  connectBroker(channel: RpcChannel): void {
    const rpc = new RpcPeer(channel, {
      name: "the broker",
      anomaly: (text) => this.log("warn", text),
    });
    this.#lsp.attachBroker(rpc);
  }

  /**
   * A line of the host's log to main, kept until main's port is there and on
   * stderr meanwhile.
   */
  log(level: HostLogLevel, text: string): void {
    if (isOpen(this.#main)) {
      this.#main.notify("host/log", { level, text });
      return;
    }
    this.#early.push({ level, text });
    if (this.#early.length > EARLY_LOG_LINES) this.#early.shift();
    this.#options.stderr(`[${level}] ${text}`);
  }

  /** For the process's own `exit`, which waits for nothing. */
  endServers(): void {
    this.#lsp.dispose();
  }

  closeAll(): void {
    this.#lsp.dispose();
    for (const connection of [...this.#connections]) connection.rpc.close();
  }

  async #ping(connection: Connection): Promise<HostPeerStatus> {
    const asked = this.#options.now();
    try {
      const identity = await connection.rpc.request(
        "host/ping",
        null,
        STATUS_PING_TIMEOUT_MS,
      );
      return {
        peer: connection.peer,
        answered: true,
        roundTripMs: this.#options.now() - asked,
        identity,
      };
    } catch (failure: unknown) {
      return {
        peer: connection.peer,
        answered: false,
        error: failureText(failure),
      };
    }
  }
}

/** The two ends of a port inside one process. */
export function localChannels(): readonly [RpcChannel, RpcChannel] {
  const ends = [new ChannelEnd(), new ChannelEnd()] as const;
  let closed = false;
  const close = (): void => {
    if (closed) return;
    closed = true;
    queueMicrotask(() => {
      for (const end of ends) end.closed();
    });
  };
  const channel = (mine: ChannelEnd, theirs: ChannelEnd): RpcChannel => ({
    post: (message) => {
      if (closed) return;
      const copy: unknown = JSON.parse(JSON.stringify(message));
      queueMicrotask(() => {
        if (!closed) theirs.received(copy);
      });
    },
    listen: (onMessage, onClose) => {
      mine.listen(onMessage, onClose);
    },
    close,
  });
  return [channel(ends[0], ends[1]), channel(ends[1], ends[0])];
}
