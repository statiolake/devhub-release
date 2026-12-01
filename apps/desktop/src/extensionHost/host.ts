/**
 * The extension host (`docs/editor-extensions.md`, "Hosts and the one RPC"):
 * one program, started with its roles, holding one `RpcPeer` per port of
 * the mesh it is given.
 *
 * What it does now is the `host/*` surface every later row builds on:
 *
 * - `host/hello` to main on its control port, first: its roles, pid, Node
 *   and protocol;
 * - `host/log` to main: its log, kept here until main's port is there (a
 *   bounded number of lines), and on stderr when main is not there at all;
 * - `host/ping`, answered on every port: who it is;
 * - `host/status`, answered on every port: who it is and each of its other
 *   peers asked `host/ping` now — which pairs of the mesh carry a message;
 * - `host/configuration`, asked of main once its port is there: the
 *   servers this host runs, its Workspace's folder and its path mounts;
 * - the LSP client (`lsp/client.ts`) on every page's port: `doc/*` and
 *   `lsp/*` (LS1);
 * - `host/suspend` and `host/resume` from main: its servers stop and come
 *   back with its Workspace's activity (decision 16).
 *
 * The transport is not here: `entry.ts` gives it channels, from the UI
 * host's parent port or from the framed stdin and stdout of a link
 * (`stdioLink.ts`), so the tests give it channels of their own.
 */

import {
  describePeer,
  EXTENSION_HOST_PROTOCOL,
  RpcPeer,
  type HostIdentity,
  type HostLogLevel,
  type HostPeer,
  type HostPeerStatus,
  type HostRole,
  type HostConfiguration,
  type RpcChannel,
} from "../ipc/extensionHost.js";
import type { HostPlaceWire } from "../ipc/extensionBroker.js";
import { LspClient } from "./lsp/client.js";
import { NEVER_CONGESTED, type Outbound } from "./lsp/server.js";

/** How long `host/status` waits for each peer's `host/ping`. */
export const STATUS_PING_TIMEOUT_MS = 5_000;

/** How long `host/configuration` may take: a delivery of a part's extension included. */
const CONFIGURATION_TIMEOUT_MS = 10 * 60_000;

/** Log lines kept for main while its port is not there yet. */
const EARLY_LOG_LINES = 200;

export interface ExtensionHostOptions {
  readonly roles: readonly HostRole[];
  readonly pid: number;
  readonly node: string;
  readonly now: () => number;
  /** A line for stderr: where the log goes when main cannot be told. */
  readonly stderr: (line: string) => void;
  /** The host's own way out, which its servers' readers heed (back-pressure). */
  readonly outbound?: Outbound;
  /** The environment its servers run in. */
  readonly env?: NodeJS.ProcessEnv;
  /**
   * Each port's peer, once its `host/*` is answered: the UI host's broker
   * and a link host's parts take theirs (XT3, `entry.ts`).
   */
  readonly attach?: (
    peer: HostPeer,
    rpc: RpcPeer,
    place: HostPlaceWire | undefined,
  ) => void;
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
  readonly #early: { level: HostLogLevel; text: string }[] = [];
  #main: RpcPeer | undefined;
  readonly #lsp: LspClient;
  #configure!: (configuration: Promise<HostConfiguration>) => void;

  constructor(options: ExtensionHostOptions) {
    this.#options = options;
    this.#lsp = new LspClient({
      configuration: new Promise<HostConfiguration>((resolve) => {
        this.#configure = resolve;
      }),
      outbound: options.outbound ?? NEVER_CONGESTED,
      now: options.now,
      env: options.env ?? process.env,
      log: (level, text) => this.log(level, text),
    });
    this.#started = options.now();
    this.#identity = {
      roles: [...options.roles],
      pid: options.pid,
      node: options.node,
      protocol: EXTENSION_HOST_PROTOCOL,
    };
  }

  get identity(): HostIdentity {
    return this.#identity;
  }

  /** The peers it holds now. */
  peers(): readonly HostPeer[] {
    return [...this.#connections].map((connection) => connection.peer);
  }

  /** A port of the mesh, and who is at its other end. */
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
    // The page's documents and requests: the LSP client's (LS1).
    if (peer.kind === "page") this.#lsp.attachPage(rpc);
    // A part's messages to its own servers, from the broker (decision 14).
    if (peer.kind === "ui") this.#lsp.attachBroker(rpc);
    this.#options.attach?.(peer, rpc, place);
    if (peer.kind === "main") {
      this.#main = rpc;
      // Its Workspace's activity (decision 16): the servers follow it.
      rpc.on("host/suspend", () => this.#lsp.suspend());
      rpc.on("host/resume", () => this.#lsp.resume());
      rpc.notify("host/hello", this.#identity);
      for (const line of this.#early.splice(0)) rpc.notify("host/log", line);
      // Asked once: a change of the settings is the next host's.
      // A part's servers may wait for its extension to be delivered on
      // this place (over ssh, a while): long, not RpcPeer's default.
      this.#configure(
        rpc.request("host/configuration", null, CONFIGURATION_TIMEOUT_MS),
      );
      this.#configure = () => undefined;
    }
  }

  /** A line of the host's log, to main. */
  log(level: HostLogLevel, text: string): void {
    if (this.#main !== undefined && !this.#main.closed) {
      this.#main.notify("host/log", { level, text });
      return;
    }
    this.#early.push({ level, text });
    if (this.#early.length > EARLY_LOG_LINES) this.#early.shift();
    this.#options.stderr(`[${level}] ${text}`);
  }

  /** Kill every server now: the process is exiting. */
  endServers(): void {
    this.#lsp.dispose();
  }

  /** Close every port and kill every server: the host is ending. */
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
        error: failure instanceof Error ? failure.message : String(failure),
      };
    }
  }
}
