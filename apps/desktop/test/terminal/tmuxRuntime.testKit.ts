/**
 * What the tests of the tmux runtime against a real tmux server share: a
 * runtime on a server of its own, and what tmux itself says of that server.
 *
 * Each case gets its own socket and its own home under `.spike/`, and kills
 * its server afterwards (`stopFixtures`, which every file calls after each
 * case), so nothing here can touch the developer's own tmux.
 */

import { anAgentId } from "../../src/model/ids.testKit";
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
import { TmuxTerminalRuntime } from "../../src/main/terminal/tmux";
import { scratchDirectory } from "./scratch";
import {
  TMUX,
  killTmuxServer,
  tmuxSocketFiles,
  tmuxSocketDirectory,
} from "../tmuxSockets";
import { THIS_MACHINE } from "../../src/model/machineId";

/**
 * An Agent's PTY on the runtime, as `AgentSessions` starts one
 * (`agent/sessions.ts`): a window of the PTY session, its id the Agent's.
 */
export function agentWindow(
  target: {
    readonly agentId: string;
    readonly workspaceId: string;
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
  agent: { readonly agentId: string; readonly [field: string]: unknown },
): Promise<number> {
  return (await runtime.ptyWindow(agent.agentId)).pid;
}

export function closeAgent(
  runtime: TmuxTerminalRuntime,
  agent: { readonly agentId: string; readonly [field: string]: unknown },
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
  agentId: "00000000-0000-4000-8000-0000000000f1",
  workspaceId: "00000000-0000-4000-8000-0000000000f2",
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

/** The owner id a test's DevHub writes, and a second Mac's on the same host. */
export const OWNER = "0123456789abcdef0123456789abcdef";

export const OTHER_OWNER = "fedcba9876543210fedcba9876543210";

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
export function machineNamed(id: string): Runtime {
  const here = localRuntime();
  return new Proxy(here, {
    get(target, property) {
      if (property === "id") return id;
      if (property === "where") return " on build.example.com";
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as Runtime;
}

export function fixture(
  label: string,
  environment?: Record<string, string>,
  options?: {
    readonly counting?: boolean;
    readonly host?: Runtime;
    readonly paneBinDirectory?: string;
    readonly themeEnvironment?: () => Readonly<Record<string, string>>;
    readonly paneTools?: { readonly directory: string };
    readonly controlSocketPath?: string;
    /** The home as given to the runtime, in place of its canonical path. */
    readonly home?: (canonical: string) => string;
    /** Another fixture's socket: a second DevHub on the same server. */
    readonly socket?: SocketName;
    /** The owner id this DevHub writes (`OWNER_OPTION`); one fixed id else. */
    readonly owner?: string;
    /** What the state names (`TmuxTerminalRuntimeOptions.named`); nothing else. */
    readonly named?: { workspaces: Set<string>; agents: Set<string> };
    /** A tmux of the test's own, written in the fixture's home. */
    readonly tmux?: (home: string) => string;
    readonly timeoutMs?: number;
    /** Where the runtime's anomalies go; absent, the log. */
    readonly reportAnomaly?: (failure: unknown, what: string) => void;
  },
): Fixture {
  sequence += 1;
  const canonical = realpathSync(scratchDirectory(`tmux-${label}`));
  const home = options?.home?.(canonical) ?? canonical;
  const socket =
    options?.socket ?? socketName(`dh${label}${process.pid}${sequence}`);
  const counting = options?.counting
    ? countingTmux(home)
    : {
        path: options?.tmux?.(home) ?? (TMUX as string),
        runs: () => 0,
        argvs: () => [],
      };
  const runtime = new TmuxTerminalRuntime({
    owner: options?.owner ?? OWNER,
    historyLines: () => 2000,
    named: () => options?.named ?? { workspaces: new Set(), agents: new Set() },
    context: {
      home,
      environment: { ...process.env, ...environment },
    },
    tmux: {
      kind: "resolved",
      value: { path: counting.path, basename: "tmux" },
    },
    shell: () => "",
    tmuxArgs: [],
    effectiveSocketName: socket,
    timeoutMs: options?.timeoutMs ?? 10_000,
    ...(options?.reportAnomaly === undefined
      ? {}
      : { reportAnomaly: options.reportAnomaly }),
    // Scratch stays inside the repository, never in the OS temp directory.
    scratchDirectory: home,
    ...(options?.host === undefined ? {} : { host: options.host }),
    ...(options?.paneBinDirectory === undefined
      ? {}
      : { paneBinDirectory: options.paneBinDirectory }),
    ...(options?.themeEnvironment === undefined
      ? {}
      : { themeEnvironment: options.themeEnvironment }),
    ...(options?.paneTools === undefined
      ? {}
      : { paneTools: options.paneTools }),
    ...(options?.controlSocketPath === undefined
      ? {}
      : { controlSocketPath: options.controlSocketPath }),
  });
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
export function sessionEnvironment(
  socket: string,
  session: string,
  name: string,
): string | undefined {
  let output: string;
  try {
    output = execFileSync(
      TMUX as string,
      [
        "-f",
        "/dev/null",
        "-L",
        socket,
        "show-environment",
        "-t",
        session,
        name,
      ],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        env: { ...process.env, TMUX: undefined } as never,
      },
    ).trim();
  } catch {
    // Not a swallow: `unknown variable` is tmux's answer to "this session sets
    // no such variable", and that is the answer being asked for.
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
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (existsSync(path)) return readFileSync(path, "utf8");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`the pane never wrote ${path}`);
}

/** A pane's shell writing `value` to `path` whole, for `paneWrote` to read. */
export function published(value: string, path: string): string {
  return `printf '%s' ${value} > "${path}.part" && mv "${path}.part" "${path}"`;
}

/** The id of a session's pane, as tmux names it (`%3`). */
export function paneId(socket: string, session: string): string {
  return execFileSync(
    TMUX as string,
    [
      "-f",
      "/dev/null",
      "-L",
      socket,
      "display-message",
      "-p",
      "-t",
      session,
      "#{pane_id}",
    ],
    {
      encoding: "utf8",
      env: { ...process.env, TMUX: undefined, TMUX_PANE: undefined } as never,
    },
  ).trim();
}

export function tmuxOutside(socket: string, args: readonly string[]): void {
  execFileSync(TMUX as string, ["-f", "/dev/null", "-L", socket, ...args], {
    stdio: "ignore",
    env: { ...process.env, TMUX: undefined, TMUX_PANE: undefined } as never,
  });
}

/** What tmux answers, from outside DevHub. */
export function tmuxRead(socket: string, args: readonly string[]): string {
  return execFileSync(
    TMUX as string,
    ["-f", "/dev/null", "-L", socket, ...args],
    {
      encoding: "utf8",
      env: { ...process.env, TMUX: undefined, TMUX_PANE: undefined } as never,
    },
  );
}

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
export async function untilRunning(
  socket: string,
  target: string,
  names: readonly string[],
): Promise<void> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const running = execFileSync(
      TMUX as string,
      [
        "-f",
        "/dev/null",
        "-L",
        socket,
        "display-message",
        "-p",
        "-t",
        target,
        "#{pane_current_command}",
      ],
      {
        encoding: "utf8",
        env: { ...process.env, TMUX: undefined, TMUX_PANE: undefined } as never,
      },
    ).trim();
    if (names.includes(running)) return;
    if (Date.now() > deadline)
      throw new Error(`the pane runs ${running}, not ${names.join(" or ")}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Whether `pid` is a running process: not gone, and not a zombie. */
export function living(pid: number): boolean {
  try {
    const stat = execFileSync("ps", ["-o", "stat=", "-p", String(pid)], {
      encoding: "utf8",
    }).trim();
    return stat.length > 0 && !stat.startsWith("Z");
  } catch {
    return false;
  }
}

export async function untilGone(
  sessions: AgentSessions,
  agentId: string,
): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const live = await sessions.list(THIS_MACHINE);
    if (!live.some((one) => one.agentId === agentId)) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("the Agent session outlived its command");
}

export async function untilTitle(
  sessions: AgentSessions,
  agentId: string,
): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const live = await sessions.list(THIS_MACHINE);
    if (live.some((one) => one.agentId === agentId && one.title !== "")) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("the Agent never set a title");
}

/** One pane's title, read from outside the runtime under test. */
export function paneTitle(socket: string, session: string): string {
  return execFileSync(
    TMUX as string,
    ["-L", socket, "display-message", "-p", "-t", session, "#{pane_title}"],
    {
      encoding: "utf8",
      env: { ...process.env, TMUX: undefined, TMUX_PANE: undefined } as never,
    },
  ).trim();
}

/** One variable of the server's global environment. */
export function globalEnvironment(
  socket: string,
  name: string,
): string | undefined {
  try {
    const output = execFileSync(
      TMUX as string,
      ["-f", "/dev/null", "-L", socket, "show-environment", "-g", name],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        env: { ...process.env, TMUX: undefined } as never,
      },
    ).trim();
    return output.startsWith(`${name}=`)
      ? output.slice(name.length + 1)
      : undefined;
  } catch {
    return undefined;
  }
}
