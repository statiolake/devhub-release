/**
 * A machine or toolchain host's parts (`docs/extensions.md`, "Activation and
 * processes"). The broker applies the restart rule.
 */

import { stderrEnd } from "../../model/programSaid.js";
import { lastSaid } from "../../model/restartBudget.js";
import { failureText } from "../../model/failure.js";
import type { JsonValue } from "../../model/jsonValue.js";
import { fork, type ChildProcess } from "node:child_process";
import { realpathSync } from "node:fs";
import { dirname } from "node:path";
import {
  DEACTIVATE_MS,
  type PartAddress,
  type PartCallParams,
  type PartEventParams,
  type PartInit,
  type PartStartParams,
  PART_CALL_TIMEOUT_MS,
  partKey,
} from "../../ipc/extensionBroker.js";
import {
  isOpen,
  type HostLogLevel,
  RPC_ERRORS,
  RpcError,
  RpcPeer,
  type RpcChannel,
  refused,
  partOf,
} from "../../ipc/extensionHost.js";
import { GIT_DIRECTORIES } from "../../model/extensions/manifest.js";
import { gitReadPaths, permissionArguments } from "./flags.js";

/**
 * `path` with no link in it. One that does not resolve (a folder gone) is
 * left as given: the fork, or the part reading it, says what is wrong.
 */
function canonical(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/**
 * The part's paths without links, as every path given to it is: Node's
 * permission model refuses the part a `readlink` of a link above what it was
 * granted, and loading a module reads its path's links, so a home behind a
 * symlink (`/home` → `/var/home`, or a Mac's `/var` → `/private/var`) would end
 * every part before its `activate`.
 */
function placed(init: PartInit): PartInit {
  return {
    ...init,
    extension: {
      ...init.extension,
      directory: canonical(init.extension.directory),
    },
    main: canonical(init.main),
    ...(init.root === undefined ? {} : { root: canonical(init.root) }),
  };
}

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
  /** `process.argv[1]`. */
  readonly hostProgram: string;
  /** The place's Node (`process.execPath`). */
  readonly execPath: string;
  /** This Node is Electron's: the part is told to run as Node. */
  readonly electron: boolean;
  readonly environment: NodeJS.ProcessEnv;
  readonly log: (level: HostLogLevel, text: string) => void;
}

interface Running {
  readonly address: PartAddress;
  readonly child: ChildProcess;
  readonly rpc: RpcPeer;
  stopping: boolean;
  readonly exited: Promise<void>;
}

export class PartProcesses {
  readonly #options: PartProcessesOptions;
  readonly #parts = new Map<string, Running>();
  #broker: RpcPeer | undefined;

  constructor(options: PartProcessesOptions) {
    this.#options = options;
  }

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

  async start(params: PartStartParams): Promise<null> {
    const { node } = params;
    const init = placed(params.init);
    const name = partOf(init.role, init.extension.name);
    const root = init.root ?? init.extension.directory;
    const hostProgram = canonical(this.#options.hostProgram);
    const address: PartAddress = {
      repository: init.extension.repository,
      role: init.role,
    };
    if (this.#parts.has(partKey(address))) {
      throw refused(`${name} is already running here`);
    }
    const execArgv = permissionArguments(node, {
      extension: init.extension.directory,
      root,
      hostProgram: dirname(hostProgram),
      git:
        init.root !== undefined && node.fs.read.includes(GIT_DIRECTORIES)
          ? gitReadPaths(init.root).map(canonical)
          : [],
    });
    const env: NodeJS.ProcessEnv = { ...this.#options.environment };
    if (this.#options.electron) env["ELECTRON_RUN_AS_NODE"] = "1";
    const child = fork(hostProgram, ["--part"], {
      execPath: this.#options.execPath,
      execArgv,
      env,
      cwd: root,
      stdio: ["ignore", "pipe", "pipe", "ipc"],
      // A process group of its own: the host's group is ended with
      // SIGTERM when DevHub lets go of it (`streamRun.ts`), and the part
      // is stopped by its host (`deactivate`, then the kill) rather than by
      // that signal.
      detached: true,
      serialization: "json",
    });
    let output = "";
    const keep = (chunk: string): void => {
      output = stderrEnd(output, chunk);
    };
    child.stdout?.setEncoding("utf8").on("data", keep);
    child.stderr?.setEncoding("utf8").on("data", keep);
    const rpc = new RpcPeer(ipcChannel(child), {
      name,
      anomaly: (text) => this.#options.log("warn", text),
      timeoutMs: PART_CALL_TIMEOUT_MS,
    });
    const exited = new Promise<void>((resolve) => {
      const over = (): void => {
        rpc.close();
        if (this.#parts.get(partKey(address)) === running) {
          this.#parts.delete(partKey(address));
        }
        resolve();
      };
      child.on("exit", (code, signal) => {
        over();
        if (running.stopping) return;
        this.#broker?.notify("part/exited", {
          ...address,
          code,
          signal,
          stderr: output,
        });
      });
      child.on("error", (error) => {
        this.#options.log(
          "error",
          `${name} could not be ${child.pid === undefined ? "started" : "reached"}: ${failureText(error)}`,
        );
        // A fork that never ran opens no channel and never exits (its
        // program or its folder is gone): over now, so its activation fails
        // with why, and the next start is not refused for it.
        if (child.pid === undefined) {
          keep(failureText(error));
          over();
        } else rpc.close();
      });
    });
    const running: Running = {
      address,
      child,
      rpc,
      stopping: false,
      exited,
    };
    this.#parts.set(partKey(address), running);
    this.#relay(running);
    try {
      await rpc.request("part/activate", init);
    } catch (failure: unknown) {
      running.stopping = true;
      child.kill("SIGKILL");
      throw refused(
        `${name} did not activate: ${failureText(failure)}${lastSaid(output)}`,
      );
    }
    return null;
  }

  async stop(address: PartAddress): Promise<null> {
    const running = this.#parts.get(partKey(address));
    if (running === undefined) return null;
    await this.#stop(running);
    return null;
  }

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
    const running = this.#parts.get(partKey(address));
    if (running === undefined) {
      throw refused(
        `${partOf(address.role, address.repository)} is not running in this host`,
      );
    }
    return running;
  }

  #call(params: PartCallParams): Promise<JsonValue> {
    return this.#target({
      repository: params.repository,
      role: params.to,
    }).rpc.request("part/call", params);
  }

  #event(params: PartEventParams): Promise<JsonValue> {
    return this.#target(params).rpc.request("part/event", params);
  }

  /**
   * A part's own messages, to the broker with its address put in here, never
   * taken from the part.
   */
  #relay(running: Running): void {
    const { rpc, address } = running;
    const broker = (): RpcPeer => {
      if (!isOpen(this.#broker)) {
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
        { ...params, ...address },
        PART_CALL_TIMEOUT_MS,
      ),
    );
    rpc.handle("part/call", (params) =>
      broker().request(
        "part/call",
        { ...params, repository: address.repository, from: address.role },
        PART_CALL_TIMEOUT_MS,
      ),
    );
    rpc.on("ext/notify", (params) =>
      this.#broker?.notify("ext/notify", { ...params, ...address }),
    );
    rpc.on("ext/unsubscribe", (params) =>
      this.#broker?.notify("ext/unsubscribe", { ...params, ...address }),
    );
  }
}
