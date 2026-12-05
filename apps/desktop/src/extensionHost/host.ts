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
 *   back with its Workspace's activity (decision 16);
 * - a machine host's file kinds (`files/tracker.ts`): which of its
 *   Workspace's files match each kind the enabled extensions declare,
 *   `host/files` to main, the kinds from `host/configuration` and
 *   `host/files/configure`.
 *
 * The transport is not here: `entry.ts` gives it channels, from the UI
 * host's parent port or from the framed stdin and stdout of a link
 * (`stdioLink.ts`), so the tests give it channels of their own.
 */

import {
  describePeer,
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
import { FileKindTracker } from "./files/tracker.js";
import { LspClient } from "./lsp/client.js";
import { NEVER_CONGESTED, type Outbound } from "./lsp/server.js";

/** How long `host/status` waits for each peer's `host/ping`. */
export const STATUS_PING_TIMEOUT_MS = 5_000;

/** How long `host/configuration` may take: a delivery of a part's extension included. */
const CONFIGURATION_TIMEOUT_MS = 10 * 60_000;

/**
 * How long main may take to judge a server's program (`host/program`): it
 * reads git in the place, a container's included. No answer, no start.
 */
const PROGRAM_CHECK_TIMEOUT_MS = 2 * 60_000;

/** Log lines kept for main while its port is not there yet. */
const EARLY_LOG_LINES = 200;

export interface ExtensionHostOptions {
  readonly roles: readonly HostRole[];
  readonly pid: number;
  readonly node: string;
  /** The sha256 (hex) of the `host.js` it runs (`HostIdentity.digest`). */
  readonly digest: string;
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
  /** A machine host's file kinds, once its folder is known. */
  #files: FileKindTracker | undefined;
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
      // Asked just before each server's spawn; no main, no answer, no start.
      checkProgram: async (server, argv, programs) => {
        const main = this.#main;
        if (main === undefined || main.closed)
          throw new Error("main's port is not there");
        const { refused } = await main.request(
          "host/program",
          { server, argv, programs },
          PROGRAM_CHECK_TIMEOUT_MS,
        );
        return refused ?? undefined;
      },
      // The UI host's servers are DevHub's, fed by every page (LS14): each
      // is told the folders of the Workspaces it serves, asked of main.
      ...(options.roles.includes("ui")
        ? {
            folderOf: async (workspace: string) => {
              const main = this.#main;
              if (main === undefined || main.closed)
                throw new Error("main's port is not there");
              return (await main.request("host/folder", { workspace })).folder;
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
    if (peer.kind === "page") this.#lsp.attachPage(rpc, peer.workspace);
    // A part's messages to its own servers, from the broker (decision 14).
    if (peer.kind === "ui") this.#lsp.attachBroker(rpc);
    this.#options.attach?.(peer, rpc, place);
    if (peer.kind === "main") {
      this.#main = rpc;
      // Its Workspace's activity (decision 16): the servers follow it.
      rpc.on("host/suspend", () => this.#lsp.suspend());
      rpc.on("host/resume", () => this.#lsp.resume());
      // The UI host's servers again, after an install or an approval (LS14).
      rpc.on("host/servers", ({ servers }) => this.#lsp.reconfigure(servers));
      // Trust changed: each running server's program asked again.
      rpc.on("host/recheck", () => this.#lsp.recheck());
      // The Workspace's settings, changed by DevHub (decision 23).
      rpc.on("host/workspaceSettings", ({ settings, restart }) =>
        this.#lsp.setWorkspaceSettings(settings, restart === true),
      );
      rpc.notify("host/hello", this.#identity);
      for (const line of this.#early.splice(0)) rpc.notify("host/log", line);
      // Asked once: a change of the settings is the next host's.
      // A part's servers may wait for its extension to be delivered on
      // this place (over ssh, a while): long, not RpcPeer's default.
      const configuration = rpc.request(
        "host/configuration",
        null,
        CONFIGURATION_TIMEOUT_MS,
      );
      this.#configure(configuration);
      this.#configure = () => undefined;
      if (this.#options.roles.includes("machine")) {
        rpc.on("host/files/configure", ({ kinds }) =>
          this.#files?.configure(kinds),
        );
        configuration.then(
          ({ folder, files }) => {
            if (folder === null || rpc.closed) return;
            this.#files?.close();
            this.#files = new FileKindTracker({
              root: folder,
              publish: (state) => {
                if (!rpc.closed) rpc.notify("host/files", state);
              },
              log: (line) => this.log("warn", line),
            });
            this.#files.configure(files ?? []);
          },
          // The LSP client says a configuration that never came.
          () => undefined,
        );
      }
    }
  }

  /**
   * The UI host's own broker, in this process (LS14): a `ui` part's
   * messages to its servers (decision 14) on `channel`, one end of an
   * in-process pair (`localChannels`) whose other end the broker holds.
   */
  connectBroker(channel: RpcChannel): void {
    const rpc = new RpcPeer(channel, {
      name: "the broker",
      anomaly: (text) => this.log("warn", text),
    });
    this.#lsp.attachBroker(rpc);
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
    this.#files?.close();
  }

  /** Close every port and kill every server: the host is ending. */
  closeAll(): void {
    this.#lsp.dispose();
    this.#files?.close();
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

/**
 * Two ends of a port inside one process (LS14: the UI host's broker and
 * its LSP client), so their messages are the same wire as between
 * processes. A message is copied as a port would (JSON), delivered a turn
 * later, and held until the other end listens; a close is both ends'.
 */
export function localChannels(): readonly [RpcChannel, RpcChannel] {
  interface End {
    onMessage: ((message: unknown) => void) | undefined;
    onClose: (() => void) | undefined;
    held: unknown[];
  }
  const ends: [End, End] = [
    { onMessage: undefined, onClose: undefined, held: [] },
    { onMessage: undefined, onClose: undefined, held: [] },
  ];
  let closed = false;
  const close = (): void => {
    if (closed) return;
    closed = true;
    queueMicrotask(() => {
      for (const end of ends) end.onClose?.();
    });
  };
  const channel = (mine: End, theirs: End): RpcChannel => ({
    post: (message) => {
      if (closed) return;
      const copy: unknown = JSON.parse(JSON.stringify(message));
      queueMicrotask(() => {
        if (closed) return;
        if (theirs.onMessage === undefined) theirs.held.push(copy);
        else theirs.onMessage(copy);
      });
    },
    listen: (onMessage, onClose) => {
      mine.onMessage = onMessage;
      mine.onClose = onClose;
      for (const message of mine.held.splice(0)) onMessage(message);
    },
    close,
  });
  return [channel(ends[0], ends[1]), channel(ends[1], ends[0])];
}
