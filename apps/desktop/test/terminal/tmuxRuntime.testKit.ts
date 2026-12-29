/**
 * What the tests of the tmux runtime against a real tmux server share: a
 * runtime on a server of its own, and what tmux itself says of that server.
 *
 * Each case gets its own socket and its own home under `.spike/`, and kills
 * its server afterwards (`stopFixtures`, which every file calls after each
 * case), so nothing here can touch the developer's own tmux.
 */

import { overriding } from "../../src/model/overriding.testKit";
import { aTmuxRuntime } from "../../src/main/terminal/tmux.testKit";
import { until, untilIs } from "../../src/model/waiting.testKit";
import type { AgentId, WorkspaceId } from "../../src/model/ids";
import { anAgentId, aWorkspaceId } from "../../src/model/ids.testKit";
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
import type {
  PtyWindowSpec,
  PtyWindow,
} from "../../src/main/terminal/ptyWindows";
import type {
  TmuxTerminalRuntime,
  TmuxTerminalRuntimeOptions,
} from "../../src/main/terminal/tmux";
import { scratchDirectory } from "./scratch";
import {
  TMUX,
  killTmuxServer,
  tmuxSocketFiles,
  tmuxSocketDirectory,
} from "../tmuxSockets";
import { type MachineId, THIS_MACHINE } from "../../src/model/machineId";

/**
 * An Agent's PTY on the runtime, as `AgentSessions` starts one
 * (`agent/sessions.ts`): a window of the PTY session, its id the Agent's.
 */
export function agentWindow(
  target: {
    readonly agentId: AgentId;
    readonly workspaceId: WorkspaceId;
    readonly root: string;
    readonly machine?: string;
  },
  command: AgentSessionCommand,
): PtyWindowSpec {
  return {
    id: anAgentId(target.agentId),
    kind: "agent",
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
  const { pid } = await runtime.ptyWindow(agent.agentId);
  if (pid === undefined) throw new Error("the Agent runs no program");
  return pid;
}

export function closeAgent(
  runtime: TmuxTerminalRuntime,
  agent: { readonly agentId: AgentId; readonly [field: string]: unknown },
): Promise<void> {
  return runtime.ptyKill(agent.agentId);
}

export async function listAgents(
  runtime: TmuxTerminalRuntime,
): Promise<readonly PtyWindow[]> {
  return await runtime.ptyList();
}

/** The PTY `serverUp` starts. */
export const FIRST_PTY = {
  agentId: anAgentId("00000000-0000-4000-8000-0000000000f1"),
  workspaceId: aWorkspaceId("00000000-0000-4000-8000-0000000000f2"),
};

/**
 * The fixture's server, made the one way DevHub makes it: by the first PTY
 * it starts (`ptySpawn`). The PTY sleeps, and is the server's only window.
 */
export async function serverUp(test: {
  readonly runtime: TmuxTerminalRuntime;
  readonly home: string;
}): Promise<void> {
  await launchAgent(
    test.runtime,
    { ...FIRST_PTY, root: realpathSync(test.home) },
    { file: "/bin/sh", args: ["-c", "exec sleep 600"], env: {} },
  );
}

let sequence = 0;

export interface Fixture {
  readonly home: string;
  readonly runtime: TmuxTerminalRuntime;
  readonly socket: SocketName;
  readonly cancel: CancellationToken;
  /** How many tmux processes this fixture's runtime has started so far. */
  readonly tmuxRuns: () => number;
  /** The argv of each of them (`counting` only). */
  readonly tmuxArgvs: () => readonly (readonly string[])[];
}

const fixtures: Fixture[] = [];

/**
 * A tmux that records every time it is run, and then is tmux.
 *
 * What an operation costs is not how long one command takes — on a quiet
 * machine every one of them answers in single-digit milliseconds — but how
 * many processes it starts. A cold start measured 2,235 tmux processes in 25
 * seconds, and no single one of them was slow. Counting is therefore the only
 * measurement that sees the problem, and this shim is how a test counts.
 * Each run's argv is kept too, for what a command sent.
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
 * This machine, wearing another machine's name.
 *
 * Everything a `Runtime` does still happens here — the tmux is the real one on
 * this Mac — but its `id` says `ssh:`, which is the one thing the adapter
 * branches on. That is exactly the seam under test: what DevHub does
 * *differently* on a machine that is not the one it runs on.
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
  const canonical = realpathSync(scratchDirectory(`tmux-${label}`));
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
 * Every server this case started is stopped, and the socket file is gone.
 *
 * Both halves matter, because tmux leaves the socket file behind however the
 * server ends — `kill-server` included. `killTmuxServer` does the removal, so
 * a file still here means a server this case started is still running, and the
 * assertion says which case. Without it the global teardown would report the
 * same socket much later, with nothing to point at.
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

/** A second socket for a case that moves to it, whose server is stopped too. */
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
    // Not a swallow: `unknown variable` is tmux's answer to "there is no such
    // variable", and that is the answer being asked for.
    return undefined;
  }
  return output.startsWith(`${name}=`)
    ? output.slice(name.length + 1)
    : undefined;
}

/**
 * What a pane wrote, once it has written it.
 *
 * The pane is a process tmux started, so there is a moment between the session
 * existing and its command having run. Polling for the file rather than
 * sleeping: the question is whether the pane got there, not how long it took.
 *
 * The pane writes beside the file and renames it into place (`published`), so
 * the file exists only once it is whole. A shell's `>` creates the file before
 * anything is written to it; a file that merely exists could still be empty.
 */
export async function paneWrote(path: string): Promise<string> {
  await until(`the pane wrote ${path}`, () => existsSync(path));
  return readFileSync(path, "utf8");
}

/** A pane's shell writing `value` to `path` whole, for `paneWrote` to read. */
export function published(value: string, path: string): string {
  return `printf '%s' ${value} > "${path}.part" && mv "${path}.part" "${path}"`;
}

/** The id of a session's pane, as tmux names it (`%3`). */
export const paneId = (socket: string, session: string): string =>
  paneSays(socket, session, "#{pane_id}");

/** tmux acts, asked from outside DevHub. */
export function tmuxOutside(socket: string, args: readonly string[]): void {
  tmuxRead(socket, args);
}

/** What tmux answers, from outside DevHub. */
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

/** What one pane says to a tmux format. */
export const paneSays = (
  socket: string,
  target: string,
  format: string,
): string =>
  tmuxRead(socket, ["display-message", "-p", "-t", target, format]).trim();

/**
 * These suites run against one real tmux on this machine, so the per-machine
 * lookup has one entry. It is asserted rather than ignored: a test that asked
 * about another machine and got this one's tmux would be a green test about
 * nothing.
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

/** One pane's title, read from outside the runtime under test. */
export const paneTitle = (socket: string, session: string): string =>
  paneSays(socket, session, "#{pane_title}");

/** One variable of the server's global environment. */
export const globalEnvironment = (socket: string, name: string) =>
  variable(socket, ["-g"], name);
