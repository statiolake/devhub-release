/**
 * A machine or toolchain host's parts (`docs/editor-extensions.md`,
 * "Activation and processes"): one process per part instance, the host
 * program run with `--part` by the place's Node under the part's seat belt
 * (`flags.ts`), over Node IPC.
 *
 * - **Its environment is the host's**: main starts a host in the place's
 *   login environment (`environment()`), so a part, and what it runs with
 *   `std/exec`, has the login one too. On this Mac the Node is Electron's,
 *   so `ELECTRON_RUN_AS_NODE=1` is set for the part alone; the part takes it
 *   out of its own environment at once (`runner.ts`), as the host does.
 * - **Every message goes to the broker**: a part's `ext/*` and `part/call`
 *   are sent on the host's port to the UI host with the part's extension and
 *   role put in by the host, never taken from the part.
 * - **A crash** (a process that ends without being stopped) is told to the
 *   broker (`part/exited`) with its last lines of output; the broker applies
 *   the restart rule.
 * - **Stop**: `deactivate`, then the process is killed 5 s later if it has
 *   not ended. A host that ends stops every part first (`stopAll`), and a
 *   part whose host is gone (its IPC channel closed) ends itself.
 */

import { fork, type ChildProcess } from "node:child_process";
import { dirname } from "node:path";
import type {
  PartAddress,
  PartCallParams,
  PartEventParams,
  PartStartParams,
} from "../../ipc/extensionBroker.js";
import {
  RPC_ERRORS,
  RpcError,
  RpcPeer,
  type JsonValue,
  type RpcChannel,
} from "../../ipc/extensionHost.js";
import { GIT_DIRECTORIES, type PartRole } from "../../ipc/extensionManifest.js";
import { gitReadPaths, permissionArguments } from "./flags.js";

/** A part's own calls may wait on a person (`ui.ask`) or a long build. */
export const PART_CALL_TIMEOUT_MS = 60 * 60_000;

/** How long `deactivate` has before the process is killed. */
export const DEACTIVATE_MS = 5_000;

/** Lines of a part's output kept for its crash message. */
const OUTPUT_LINES = 5;

/** Node IPC as a channel: a forked process's, or the part's own `process`. */
export function ipcChannel(end: {
  send?(message: object): unknown;
  on(event: "message", listener: (message: unknown) => void): unknown;
  on(event: "disconnect", listener: () => void): unknown;
  disconnect?: () => void;
  readonly connected?: boolean;
}): RpcChannel {
  return {
    post: (message) => {
      if (end.connected !== false) end.send?.(message);
    },
    listen(onMessage, onClose) {
      end.on("message", onMessage);
      end.on("disconnect", onClose);
    },
    close: () => {
      if (end.connected !== false) end.disconnect?.();
    },
  };
}

export interface PartProcessesOptions {
  /** The host program (`process.argv[1]`): a part is it run with `--part`. */
  readonly hostProgram: string;
  /** The place's Node (`process.execPath`). */
  readonly execPath: string;
  /** This Node is Electron's: the part is told to run as Node. */
  readonly electron: boolean;
  readonly environment: NodeJS.ProcessEnv;
  readonly log: (level: "info" | "warn" | "error", text: string) => void;
}

interface Running {
  readonly address: PartAddress;
  readonly child: ChildProcess;
  readonly rpc: RpcPeer;
  readonly output: string[];
  stopping: boolean;
  readonly exited: Promise<void>;
}

const key = (extension: string, role: PartRole): string =>
  `${extension}\u0000${role}`;

export class PartProcesses {
  readonly #options: PartProcessesOptions;
  readonly #parts = new Map<string, Running>();
  #broker: RpcPeer | undefined;

  constructor(options: PartProcessesOptions) {
    this.#options = options;
  }

  /** The host's port to the UI host: the broker's messages to its parts. */
  attachBroker(broker: RpcPeer): void {
    this.#broker = broker;
    broker.handle("part/start", (params) => this.start(params));
    broker.handle("part/stop", (params) => this.stop(params));
    broker.handle("part/call", (params) => this.#call(params));
    broker.handle("part/event", (params) => this.#event(params));
    broker.onClose(() => {
      if (this.#broker === broker) this.#broker = undefined;
      // No broker, no part: each would only be refused from now on.
      void this.stopAll();
    });
  }

  /** Start a part's process and run its `activate`. */
  async start(params: PartStartParams): Promise<null> {
    const { init, node } = params;
    const address: PartAddress = {
      extension: init.extension.repository,
      role: init.role,
    };
    if (this.#parts.has(key(address.extension, address.role))) {
      throw new RpcError({
        code: RPC_ERRORS.refused,
        message: `the ${init.role} part of ${init.extension.name} is already running here`,
      });
    }
    const execArgv = permissionArguments(node, {
      extension: init.extension.directory,
      root: init.root ?? init.extension.directory,
      hostProgram: dirname(this.#options.hostProgram),
      git:
        init.root !== undefined && node.fs.read.includes(GIT_DIRECTORIES)
          ? gitReadPaths(init.root)
          : [],
    });
    const env: NodeJS.ProcessEnv = { ...this.#options.environment };
    if (this.#options.electron) env["ELECTRON_RUN_AS_NODE"] = "1";
    const child = fork(this.#options.hostProgram, ["--part"], {
      execPath: this.#options.execPath,
      execArgv,
      env,
      cwd: init.root ?? init.extension.directory,
      stdio: ["ignore", "pipe", "pipe", "ipc"],
      // A process group of its own: the host's group is ended with
      // SIGTERM when DevHub lets go of it (`streamRun.ts`), and the part
      // is stopped by its host (`deactivate`, then the kill) rather than
      // by that signal. A host that is gone closes its IPC channel, which
      // ends the part (`runner.ts`).
      detached: true,
      serialization: "json",
    });
    const output: string[] = [];
    const keep = (chunk: Buffer): void => {
      for (const line of chunk.toString("utf8").split("\n")) {
        if (line.trim() === "") continue;
        output.push(line);
        if (output.length > OUTPUT_LINES) output.shift();
      }
    };
    child.stdout?.on("data", keep);
    child.stderr?.on("data", keep);
    const rpc = new RpcPeer(ipcChannel(child), {
      name: `the ${init.role} part of ${init.extension.name}`,
      anomaly: (text) => this.#options.log("warn", text),
      timeoutMs: PART_CALL_TIMEOUT_MS,
    });
    const exited = new Promise<void>((resolve) => {
      child.on("exit", (code, signal) => {
        rpc.close();
        if (this.#parts.get(key(address.extension, address.role)) === running) {
          this.#parts.delete(key(address.extension, address.role));
        }
        if (!running.stopping) {
          this.#broker?.notify("part/exited", {
            ...address,
            code,
            signal,
            stderr: output.join("\n"),
          });
        }
        resolve();
      });
    });
    const running: Running = {
      address,
      child,
      rpc,
      output,
      stopping: false,
      exited,
    };
    this.#parts.set(key(address.extension, address.role), running);
    child.on("error", (error) => {
      this.#options.log(
        "error",
        `the ${init.role} part of ${init.extension.name} could not be started: ${error.message}`,
      );
      // A fork that never ran opens no channel and may never exit: its
      // activation fails now, with why, not at the call's timeout.
      output.push(error.message);
      rpc.close();
    });
    this.#relay(running);
    try {
      await rpc.request("part/activate", init);
    } catch (failure: unknown) {
      running.stopping = true;
      child.kill("SIGKILL");
      const said = output.join("\n");
      throw new RpcError({
        code: RPC_ERRORS.refused,
        message: `the ${init.role} part of ${init.extension.name} did not activate: ${failure instanceof Error ? failure.message : String(failure)}${said === "" ? "" : `\n${said}`}`,
      });
    }
    return null;
  }

  /** `deactivate`, then the process killed 5 s later if it is still there. */
  async stop(address: PartAddress): Promise<null> {
    const running = this.#parts.get(key(address.extension, address.role));
    if (running === undefined) return null;
    await this.#stop(running);
    return null;
  }

  /** Every part stops: the host is ending. */
  async stopAll(): Promise<void> {
    await Promise.all(
      [...this.#parts.values()].map((running) => this.#stop(running)),
    );
  }

  async #stop(running: Running): Promise<void> {
    running.stopping = true;
    const timer = setTimeout(
      () => running.child.kill("SIGKILL"),
      DEACTIVATE_MS,
    );
    try {
      await running.rpc.request("part/deactivate", null, DEACTIVATE_MS);
    } catch {
      // Its deactivate failed, hung or its process is gone: the kill
      // below is what ends it either way.
    }
    running.rpc.close();
    await running.exited;
    clearTimeout(timer);
  }

  #target(address: PartAddress): Running {
    const running = this.#parts.get(key(address.extension, address.role));
    if (running === undefined) {
      throw new RpcError({
        code: RPC_ERRORS.refused,
        message: `the ${address.role} part of ${address.extension} is not running in this host`,
      });
    }
    return running;
  }

  #call(params: PartCallParams): Promise<JsonValue> {
    return this.#target({
      extension: params.extension,
      role: params.to,
    }).rpc.request("part/call", params);
  }

  #event(params: PartEventParams): Promise<JsonValue> {
    return this.#target(params).rpc.request("part/event", params);
  }

  /** A part's own messages, to the broker with its address put in. */
  #relay(running: Running): void {
    const { rpc, address } = running;
    const broker = (): RpcPeer => {
      if (this.#broker === undefined || this.#broker.closed) {
        throw new RpcError({
          code: RPC_ERRORS.closed,
          message: "the UI host (the broker) is not connected to this host",
        });
      }
      return this.#broker;
    };
    rpc.handle("ext/call", (params) =>
      broker().request(
        "ext/call",
        { ...params, extension: address.extension, role: address.role },
        PART_CALL_TIMEOUT_MS,
      ),
    );
    rpc.handle("part/call", (params) =>
      broker().request(
        "part/call",
        { ...params, extension: address.extension, from: address.role },
        PART_CALL_TIMEOUT_MS,
      ),
    );
    rpc.on("ext/notify", (params) =>
      this.#broker?.notify("ext/notify", {
        ...params,
        extension: address.extension,
        role: address.role,
      }),
    );
    rpc.on("ext/unsubscribe", (params) =>
      this.#broker?.notify("ext/unsubscribe", {
        ...params,
        extension: address.extension,
        role: address.role,
      }),
    );
  }
}
