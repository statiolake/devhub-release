/**
 * What the tests of the tmux runtime against a real tmux server share. Each
 * case gets its own socket and its own home under `.spike/`, and kills its
 * server afterwards (`stopFixtures`), so nothing here can touch the developer's
 * own tmux.
 */

import { overriding } from "../../src/model/overriding.testKit";
import { aTmuxRuntime } from "../../src/main/terminal/tmux.testKit";
import { until, untilIs } from "../../src/model/waiting.testKit";
import type { AgentId, WorkspaceId } from "../../src/model/ids";
import { anAgentId, aPtyId, aWorkspaceId } from "../../src/model/ids.testKit";
import { execFileSync } from "node:child_process";
import {
  realpathSync,
  mkdirSync,
  writeFileSync,
  existsSync,
  statSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import type { AgentSessions } from "../../src/main/agent/sessions";
import type { PtySpec } from "../../src/main/pty/ptyServer";
import { localRuntime } from "../../src/main/runtime/registry";
import type { Runtime } from "../../src/main/runtime/runtime";
import { LAUNCH_SCRIPT_PREFIX } from "../../src/main/terminal/launchScripts";
import { OperationDeadline } from "../../src/main/terminal/command";
import {
  type AgentSessionCommand,
  CancellationToken,
  type SocketName,
  socketName,
} from "../../src/main/terminal/ports";
import type { PtyWindow } from "../../src/main/terminal/ptyWindows";
import type {
  TmuxTerminalRuntime,
  TmuxTerminalRuntimeOptions,
} from "../../src/main/terminal/tmux";
import {
  TMUX,
  killTmuxServer,
  tmuxSocketFiles,
  tmuxSocketDirectory,
} from "../tmuxSockets";
import { type MachineId, THIS_MACHINE } from "../../src/model/machineId";
import { makeTempDir } from "../../src/model/temp.testKit";

/** A command that runs on and does nothing. */
export const SLEEPER = {
  file: "/bin/sh",
  args: ["-c", "exec sleep 600"],
  env: {},
};

/** As `AgentSessions` starts one (`agent/sessions.ts`). */
export function agentWindow(
  target: {
    readonly agentId: AgentId;
    readonly workspaceId: WorkspaceId;
    readonly root: string;
    readonly machine?: string;
  },
  command: AgentSessionCommand,
): PtySpec {
  return {
    id: aPtyId(target.agentId),
    owner: { kind: "agent", agentId: target.agentId },
    workspaceId: target.workspaceId,
    root: target.root,
    command,
    keepAfterExit: false,
  };
}

export function launchAgent(
  runtime: TmuxTerminalRuntime,
  target: Parameters<typeof agentWindow>[0],
  command: AgentSessionCommand,
  cancel?: CancellationToken,
): Promise<void> {
  return runtime.ptySpawn(agentWindow(target, command), cancel);
}

export function respawnAgent(
  runtime: TmuxTerminalRuntime,
  target: Parameters<typeof agentWindow>[0],
  command: AgentSessionCommand,
  cancel?: CancellationToken,
): Promise<void> {
  return runtime.ptyRespawn(agentWindow(target, command), cancel);
}

export async function agentPid(
  runtime: TmuxTerminalRuntime,
  agent: { readonly agentId: AgentId; readonly [field: string]: unknown },
): Promise<number> {
  const { pid } = await runtime.ptyWindow(aPtyId(agent.agentId));
  if (pid === undefined) throw new Error("the Agent runs no program");
  return pid;
}

export function closeAgent(
  runtime: TmuxTerminalRuntime,
  agent: { readonly agentId: AgentId; readonly [field: string]: unknown },
): Promise<void> {
  return runtime.ptyKill(aPtyId(agent.agentId));
}

export async function listAgents(
  runtime: TmuxTerminalRuntime,
): Promise<readonly PtyWindow[]> {
  return await runtime.ptyList();
}

export const FIRST_PTY = {
  agentId: anAgentId("00000000-0000-4000-8000-0000000000f1"),
  workspaceId: aWorkspaceId("00000000-0000-4000-8000-0000000000f2"),
};

/** Made the one way DevHub makes it: by the first PTY it starts. */
export async function serverUp(test: {
  readonly runtime: TmuxTerminalRuntime;
  readonly home: string;
}): Promise<void> {
  await launchAgent(
    test.runtime,
    { ...FIRST_PTY, root: realpathSync(test.home) },
    SLEEPER,
  );
}

let sequence = 0;

export interface Fixture {
  readonly home: string;
  readonly runtime: TmuxTerminalRuntime;
  readonly socket: SocketName;
  readonly cancel: CancellationToken;
  readonly tmuxRuns: () => number;
  /** `counting` only. */
  readonly tmuxArgvs: () => readonly (readonly string[])[];
}

const fixtures: Fixture[] = [];

/**
 * A tmux that records every time it is run, and then is tmux. What an operation
 * costs is the number of processes it starts, not how long one takes: a cold
 * start measured 2,235 tmux processes in 25 seconds, and no single one of them
 * was slow.
 */
function countingTmux(home: string): {
  path: string;
  runs: () => number;
  argvs: () => readonly (readonly string[])[];
} {
  const log = join(home, "tmux-runs");
  const argvs = join(home, "tmux-argvs");
  mkdirSync(argvs);
  const path = join(home, "counting-tmux");
  writeFileSync(
    path,
    `#!/bin/sh\nprintf 'x' >> ${JSON.stringify(log)}\nprintf '%s\\0' "$@" > "$(mktemp ${JSON.stringify(argvs)}/run.XXXXXX)"\nexec ${JSON.stringify(TMUX)} "$@"\n`,
    { mode: 0o755 },
  );
  return {
    path,
    runs: () => (existsSync(log) ? statSync(log).size : 0),
    argvs: () =>
      readdirSync(argvs).map((run) =>
        readFileSync(join(argvs, run), "utf8").split("\0").slice(0, -1),
      ),
  };
}

/**
 * This machine under another machine's name: the tmux is the real one here, and
 * the `ssh:` of the `id` is the one thing the adapter branches on.
 */
export const machineNamed = (id: MachineId): Runtime =>
  overriding(localRuntime(), { id });

export function fixture(
  label: string,
  environment?: Record<string, string>,
  {
    counting: counts = false,
    home: homeOf = (canonical) => canonical,
    socket: given,
    tmux = () => TMUX as string,
    ...runtimeOptions
  }: {
    readonly counting?: boolean;
    /** The home as given to the runtime, in place of its canonical path. */
    readonly home?: (canonical: string) => string;
    /** Another fixture's socket: a second DevHub on the same server. */
    readonly socket?: SocketName;
    /** A tmux of the test's own, written in the fixture's home. */
    readonly tmux?: (home: string) => string;
  } & Omit<Partial<TmuxTerminalRuntimeOptions>, "tmux" | "context"> = {},
): Fixture {
  sequence += 1;
  const canonical = makeTempDir(`tmux-${label}-`);
  const home = homeOf(canonical);
  const socket = given ?? socketName(`dh${label}${process.pid}${sequence}`);
  const counting = counts
    ? countingTmux(home)
    : {
        path: tmux(home),
        runs: () => 0,
        argvs: () => [],
      };
  const runtime = aTmuxRuntime(
    { home, socket, tmux: counting.path },
    {
      context: { home, environment: { ...process.env, ...environment } },
      ...runtimeOptions,
    },
  );
  const created = {
    home,
    runtime,
    socket,
    cancel: new CancellationToken(),
    tmuxRuns: counting.runs,
    tmuxArgvs: counting.argvs,
  };
  fixtures.push(created);
  return created;
}

/**
 * A socket file still here means a server this case started is still running
 * (`endTmuxServer` removes the file). Asserted here because the global teardown
 * would find it much later, with no case to name.
 */
export function stopFixtures(): void {
  const started: string[] = [];
  while (fixtures.length > 0) {
    const current = fixtures.pop() as Fixture;
    killTmuxServer(current.socket);
    rmSync(current.home, { recursive: true, force: true });
    started.push(current.socket);
  }
  if (started.length === 0) return;
  const left = tmuxSocketFiles().filter((name) => started.includes(name));
  expect(left, `sockets left in ${tmuxSocketDirectory()}`).toEqual([]);
}

export function anotherSocket(test: Fixture, label: string): SocketName {
  sequence += 1;
  const socket = socketName(`dh${label}${process.pid}${sequence}`);
  fixtures.push({ ...test, socket });
  return socket;
}

/** The session scripts (`LaunchScripts`) left in a fixture's home. */
export function launchFiles(home: string): readonly string[] {
  return readdirSync(home).filter((name) =>
    name.startsWith(LAUNCH_SCRIPT_PREFIX),
  );
}

/** One variable of a session's environment, as tmux will hand it to a pane. */
export const sessionEnvironment = (
  socket: string,
  session: string,
  name: string,
) => variable(socket, ["-t", session], name);

function variable(
  socket: string,
  where: readonly string[],
  name: string,
): string | undefined {
  let output: string;
  try {
    output = tmuxRead(socket, ["show-environment", ...where, name]).trim();
  } catch {
    // `unknown variable` is tmux's answer to "there is no such variable".
    return undefined;
  }
  return output.startsWith(`${name}=`)
    ? output.slice(name.length + 1)
    : undefined;
}

/**
 * What a pane wrote, once it has written it. The pane renames the file into
 * place (`published`): a shell's `>` creates a file before anything is in it.
 */
export async function paneWrote(path: string): Promise<string> {
  await until(`the pane wrote ${path}`, () => existsSync(path));
  return readFileSync(path, "utf8");
}

/** A pane's shell writing `value` to `path` whole, for `paneWrote` to read. */
export function published(value: string, path: string): string {
  return `printf '%s' ${value} > "${path}.part" && mv "${path}.part" "${path}"`;
}

export const paneId = (socket: string, session: string): string =>
  paneSays(socket, session, "#{pane_id}");

export function tmuxOutside(socket: string, args: readonly string[]): void {
  tmuxRead(socket, args);
}

export function tmuxRead(socket: string, args: readonly string[]): string {
  return execFileSync(
    TMUX as string,
    ["-f", "/dev/null", "-L", socket, ...args],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      env: { ...process.env, TMUX: undefined, TMUX_PANE: undefined },
    },
  );
}

export const paneSays = (
  socket: string,
  target: string,
  format: string,
): string =>
  tmuxRead(socket, ["display-message", "-p", "-t", target, format]).trim();

/**
 * Asserted: a test that asked about another machine and got this one's tmux
 * would be a green test about nothing.
 */
export const localAdapter =
  (runtime: TmuxTerminalRuntime) =>
  (machine: string): Promise<TmuxTerminalRuntime> => {
    expect(machine).toBe("local");
    return Promise.resolve(runtime);
  };

export const deadline = (runtime: TmuxTerminalRuntime) =>
  OperationDeadline.in(runtime.timeoutMs);

/** Until the pane's foreground process is one of `names` (`pane_current_command`). */
export const untilRunning = (
  socket: string,
  target: string,
  names: readonly string[],
): Promise<string> =>
  untilIs(
    `the pane runs ${names.join(" or ")}`,
    () => paneSays(socket, target, "#{pane_current_command}"),
    (running) => names.includes(running),
  );

export const untilGone = (sessions: AgentSessions, agentId: AgentId) =>
  until("the Agent's session goes with its command", async () =>
    (await sessions.list(THIS_MACHINE)).every((one) => one.agentId !== agentId),
  );

export const untilTitle = (sessions: AgentSessions, agentId: AgentId) =>
  until("the Agent sets a title", async () =>
    (await sessions.list(THIS_MACHINE)).some(
      (one) => one.agentId === agentId && one.title !== "",
    ),
  );

export const paneTitle = (socket: string, session: string): string =>
  paneSays(socket, session, "#{pane_title}");

export const globalEnvironment = (socket: string, name: string) =>
  variable(socket, ["-g"], name);
