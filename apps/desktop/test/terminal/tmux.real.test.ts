/**
 * The tmux runtime against a real tmux server.
 *
 * Ported from the Rust `real_transition_sockets_cover_conflicts_unknown_preservation_and_dynamic_rebind`
 * and `tmux_37b_uses_an_isolated_socket_and_marks_only_scratch`. Each case gets
 * its own socket and its own home under `.spike/`, and kills its server
 * afterwards, so nothing here can touch the developer's own tmux.
 *
 * These are the tests that prove the property the whole runtime exists for: a
 * session DevHub created is still there later, and a session it did not create
 * is never touched.
 */

import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { OperationDeadline } from "../../src/main/terminal/command";
import {
  CancellationToken,
  socketName,
  type AgentSessionCommand,
  type SocketName,
} from "../../src/main/terminal/ports";
import {
  EXEC_ARGUMENT_LIMIT,
  ptyWindowTarget,
  type PtyWindow,
  type PtyWindowSpec,
  TMUX_COMMAND_LIMIT,
  TmuxTerminalRuntime,
  tmuxCommandBytes,
  isMarked,
} from "../../src/main/terminal/tmux";
import {
  SCRATCH_SESSION,
  workspaceDigest,
} from "../../src/main/pty/tmux/legacySessions";
import { AgentSessions } from "../../src/main/agent/sessions";
import { PTY_SESSION } from "../../src/main/pty/tmux/names";
import {
  TmuxPtyServer,
  tmuxPtyServers,
} from "../../src/main/pty/tmux/tmuxPtyServer";
import { CLIPBOARD_TOOLS } from "../../src/main/terminal/clipboardShims";
import {
  agentStateDirectory,
  hostSessionCommand,
} from "../../src/main/agent/conversation/hostCommand";
import {
  HostLink,
  type JournalLine,
  HostLinkFailure,
} from "../../src/main/agent/conversation/hostLink";
import type { ConversationFacts } from "../../src/main/agent/conversation/conversation";
import { localRuntime } from "../../src/main/runtime/registry";
import { canonicalHome } from "../../src/main/terminal/terminalRuntimes";
import { AppModel } from "../../src/model/appModel";
import {
  AgentProfile,
  agentId,
  agentProfileId,
  displayPath,
  Workspace,
  workspaceId,
  workspaceLocation,
} from "../../src/model/domain";
import { agents } from "../../src/main/shell/adapters";
import { wireAgents } from "../../src/main/shell/agentWiring";
import type { Runtime } from "../../src/main/runtime/runtime";
import { AgentStatusDetector } from "../../src/main/agent/detect/detector";
import {
  AgentInjectionQueue,
  IDLE_SETTLE_MS,
} from "../../src/main/agent/injection";
import { CLAUDE_IDLE } from "../../src/main/agent/detect/claudeScreens.fixture";
import {
  memoryRecords,
  AGENTS_OFF,
} from "../../src/main/agent/conversation/limitResumeTestKit";
import { scratchDirectory } from "./scratch";
import { charterFor } from "../../src/main/orchestrator/orchestratorCharter";
import { makeSocketDir } from "../../src/model/testScratch";
import {
  TMUX,
  killTmuxServer,
  tmuxSocketDirectory,
  tmuxSocketFiles,
} from "../tmuxSockets";

/**
 * An Agent's PTY on the runtime, as `AgentSessions` starts one
 * (`agent/sessions.ts`): a window of the PTY session, its id the Agent's.
 */
function agentWindow(
  target: {
    readonly agentId: string;
    readonly workspaceId: string;
    readonly root: string;
    readonly machine?: string;
  },
  command: AgentSessionCommand,
): PtyWindowSpec {
  return {
    id: target.agentId,
    kind: "agent",
    workspaceId: target.workspaceId,
    root: target.root,
    command,
    keepAfterExit: false,
  };
}

function launchAgent(
  runtime: TmuxTerminalRuntime,
  target: Parameters<typeof agentWindow>[0],
  command: AgentSessionCommand,
  cancel?: CancellationToken,
): Promise<void> {
  return runtime.ptySpawn(agentWindow(target, command), cancel);
}

function respawnAgent(
  runtime: TmuxTerminalRuntime,
  target: Parameters<typeof agentWindow>[0],
  command: AgentSessionCommand,
  cancel?: CancellationToken,
): Promise<void> {
  return runtime.ptyRespawn(agentWindow(target, command), cancel);
}

async function agentPid(
  runtime: TmuxTerminalRuntime,
  agent: { readonly agentId: string; readonly [field: string]: unknown },
): Promise<number> {
  return (await runtime.ptyWindow(agent.agentId)).pid;
}

function closeAgent(
  runtime: TmuxTerminalRuntime,
  agent: { readonly agentId: string; readonly [field: string]: unknown },
): Promise<void> {
  return runtime.ptyKill(agent.agentId);
}

async function listAgents(
  runtime: TmuxTerminalRuntime,
): Promise<readonly PtyWindow[]> {
  return (await runtime.ptyList([])).windows;
}

/** The PTY `serverUp` starts. */
const FIRST_PTY = {
  agentId: "00000000-0000-4000-8000-0000000000f1",
  workspaceId: "00000000-0000-4000-8000-0000000000f2",
};

/**
 * The fixture's server, made the one way DevHub makes it: by the first PTY
 * it starts (`ptySpawn`). The PTY sleeps, and is the server's only window.
 */
async function serverUp(test: {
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
const OWNER = "0123456789abcdef0123456789abcdef";
const OTHER_OWNER = "fedcba9876543210fedcba9876543210";

interface Fixture {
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
function machineNamed(id: string): Runtime {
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

function fixture(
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
    named: () => options?.named ?? { workspaces: new Set(), agents: new Set() },
    context: {
      home,
      environment: { ...process.env, ...environment },
    },
    tmux: {
      kind: "resolved",
      value: { path: counting.path, basename: "tmux" },
    },
    shell: { path: "/bin/zsh", basename: "zsh" },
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

/** The session scripts (`launchScript`) left in a fixture's home. */
function launchFiles(home: string): readonly string[] {
  return readdirSync(home).filter((name) => name.startsWith("devhub-launch"));
}

/** One variable of a session's environment, as tmux will hand it to a pane. */
function sessionEnvironment(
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
async function paneWrote(path: string): Promise<string> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (existsSync(path)) return readFileSync(path, "utf8");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`the pane never wrote ${path}`);
}

/** A pane's shell writing `value` to `path` whole, for `paneWrote` to read. */
function published(value: string, path: string): string {
  return `printf '%s' ${value} > "${path}.part" && mv "${path}.part" "${path}"`;
}

/** The id of a session's pane, as tmux names it (`%3`). */
function paneId(socket: string, session: string): string {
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

function tmuxOutside(socket: string, args: readonly string[]): void {
  execFileSync(TMUX as string, ["-f", "/dev/null", "-L", socket, ...args], {
    stdio: "ignore",
    env: { ...process.env, TMUX: undefined, TMUX_PANE: undefined } as never,
  });
}

/** What tmux answers, from outside DevHub. */
function tmuxRead(socket: string, args: readonly string[]): string {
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
 * Every server this case started is stopped, and the socket file is gone.
 *
 * Both halves matter, because tmux leaves the socket file behind however the
 * server ends — `kill-server` included. `killTmuxServer` does the removal, so
 * a file still here means a server this case started is still running, and the
 * assertion says which case. Without it the global teardown would report the
 * same socket much later, with nothing to point at.
 */
afterEach(() => {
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
});

/**
 * These suites run against one real tmux on this machine, so the per-machine
 * lookup has one entry. It is asserted rather than ignored: a test that asked
 * about another machine and got this one's tmux would be a green test about
 * nothing.
 */
const localAdapter =
  (runtime: TmuxTerminalRuntime) =>
  (machine: string): Promise<TmuxTerminalRuntime> => {
    expect(machine).toBe("local");
    return Promise.resolve(runtime);
  };

const deadline = (runtime: TmuxTerminalRuntime) =>
  OperationDeadline.in(runtime.timeoutMs);

// A real server, a real socket: give each case room for the process work.
describe.skipIf(TMUX === undefined)(
  "the tmux runtime, for real",
  { timeout: 30_000 },
  () => {
    it("puts its sockets in the run's own directory, not the shared one", async () => {
      const test = fixture("isolated");
      await serverUp(test);

      // The run's own directory is under /tmp too, where a socket's path is
      // short enough; what it must not be is tmux's shared one there.
      const shared = join("/tmp", `tmux-${process.getuid?.() ?? 0}`);
      expect(tmuxSocketDirectory()).not.toBe(shared);
      expect(tmuxSocketFiles()).toContain(test.socket);
      expect(existsSync(join(shared, test.socket))).toBe(false);
    });

    /**
     * A HOME reached through a symlink — a short alias for a deep directory,
     * or macOS's `/var` -> `/private/var` — is the same place, and
     * `canonicalHome` is what the adapter is built with: two DevHubs given
     * it both meet on one server, each with its PTYs.
     */
    it("meets a second DevHub on one server when both hold the canonical home", async () => {
      const alias = (real: string) => {
        const link = `${real}-alias`;
        symlinkSync(real, link);
        return link;
      };
      const literal = fixture("aliashome", undefined, { home: alias });
      const canonical = await canonicalHome(localRuntime(), literal.home);
      expect(canonical).toBe(realpathSync(literal.home));

      const resolved = fixture("aliasok", undefined, { home: () => canonical });
      await serverUp(resolved);
      const again = fixture("aliasok2", undefined, {
        home: () => canonical,
        socket: resolved.socket,
      });
      await launchAgent(
        again.runtime,
        {
          agentId: "00000000-0000-4000-8000-0000000000f3",
          workspaceId: FIRST_PTY.workspaceId,
          root: canonical,
        },
        { file: "/bin/sh", args: ["-c", "exec sleep 600"], env: {} },
      );
      expect(
        (await listAgents(again.runtime)).map((one) => one.id).sort(),
      ).toEqual([FIRST_PTY.agentId, "00000000-0000-4000-8000-0000000000f3"]);
    });

    /**
     * The server is DevHub's PTY server and nothing else: it starts with
     * DevHub's own config (`pty/tmux/serverConfig.ts`) and no other, so a
     * tmux.conf of the person's — here where tmux would look for one — has
     * no part in it, and the PTY session is the one session on it.
     */
    it("brings an absent server up with its marker, its own config alone and the PTY session", async () => {
      const xdg = scratchDirectory("tmux-xdg");
      try {
        mkdirSync(join(xdg, "tmux"));
        writeFileSync(
          join(xdg, "tmux", "tmux.conf"),
          "set-option -g @devhub-test-user-config home\n",
        );
        const test = fixture("absent", { XDG_CONFIG_HOME: xdg });

        expect((await test.runtime.preflight(test.socket)).state).toBe(
          "target_absent",
        );
        await serverUp(test);

        const preflight = await test.runtime.preflight(test.socket);
        expect(preflight.state).toBe("marked_sessions");
        expect(preflight.ownedSessionCount).toBe(1);
        expect(preflight.unknownSessionCount).toBe(0);
        const sessions = await test.runtime.listSessions(
          test.socket,
          test.cancel,
          deadline(test.runtime),
        );
        expect(sessions.map((one) => one.name)).toEqual([PTY_SESSION]);
        expect(isMarked(sessions[0]!, test.home)).toBe(true);

        const option = async (name: string) =>
          (
            await test.runtime.runTmux(
              test.socket,
              ["show-options", "-gqv", name],
              test.home,
              test.cancel,
              deadline(test.runtime),
            )
          ).stdout.toString("utf8");
        expect(await option("@devhub-protocol")).toBe("1\n");
        expect(await option("@devhub-test-user-config")).toBe("");
      } finally {
        rmSync(xdg, { recursive: true, force: true });
      }
    });

    it("declares RGB on the server it creates, so colour is not quantised", async () => {
      const test = fixture("truecolor");
      await serverUp(test);

      const features = await test.runtime.runTmux(
        test.socket,
        ["show-options", "-gqv", "terminal-features"],
        test.home,
        test.cancel,
        deadline(test.runtime),
      );
      // Every client of this server is DevHub's control client, whose panes
      // render 24-bit.
      // Without the declaration tmux asks terminfo instead and a colour ramp
      // comes out in bands.
      expect(features.stdout.toString("utf8")).toContain("*:RGB");
    });

    it("starts with set-clipboard on, and stays up with no session", async () => {
      const test = fixture("clipboard-on");
      await serverUp(test);
      const show = async (args: readonly string[]) =>
        (
          await test.runtime.runTmux(
            test.socket,
            ["show-options", ...args],
            test.home,
            test.cancel,
            deadline(test.runtime),
          )
        ).stdout
          .toString("utf8")
          .trim();
      // A program's OSC 52 makes a buffer, and so reaches the Mac
      // (docs/clipboard.md); tmux's own default, external, makes none.
      expect(await show(["-sqv", "set-clipboard"])).toBe("on");
      // The server outlives its last PTY: the next one is a window, not a
      // server started again.
      expect(await show(["-sqv", "exit-empty"])).toBe("off");
    });

    /**
     * What a socket change does with the socket it leaves
     * (`shell/socketChange.ts`): it closes every session of DevHub's there —
     * the PTY session among them — and nothing else.
     */
    it("counts a foreign session, never names it, and never kills it", async () => {
      const test = fixture("foreign-count");
      await serverUp(test);
      await test.runtime.runTmux(
        test.socket,
        ["new-session", "-d", "-s", "foreign", "-c", test.home],
        test.home,
        test.cancel,
        deadline(test.runtime),
      );

      const preflight = await test.runtime.preflight(test.socket);
      expect(preflight.state).toBe("marked_sessions");
      expect(preflight.ownedSessionCount).toBe(1);
      expect(preflight.unknownSessionCount).toBe(1);

      const release = await test.runtime.beginTransition();
      try {
        const inventory = await test.runtime.transitionInspectOwnedSessions(
          test.socket,
          test.cancel,
        );
        expect(inventory.sessions).toEqual([
          { kind: "pty-session", sessionName: PTY_SESSION },
        ]);
        expect(inventory.unknownSessionCount).toBe(1);

        await test.runtime.transitionCloseOwnedSession(
          test.socket,
          { kind: "pty-session", sessionName: PTY_SESSION },
          test.cancel,
        );
        const remaining = await test.runtime.listSessions(
          test.socket,
          test.cancel,
          deadline(test.runtime),
        );
        // The unknown session is somebody else's work. Cleaning up after
        // ourselves must never take it with us.
        expect(remaining.map((session) => session.name)).toEqual(["foreign"]);

        // Releasing an already released record is complete, not an error.
        await expect(
          test.runtime.transitionCloseOwnedSession(
            test.socket,
            { kind: "pty-session", sessionName: PTY_SESSION },
            test.cancel,
          ),
        ).resolves.toBeUndefined();
      } finally {
        release();
      }
    });

    it("makes the PTY session again when it went from a server it owns", async () => {
      const test = fixture("recreate");
      await serverUp(test);
      tmuxOutside(test.socket, ["new-session", "-d", "-s", "keeps-it-up"]);
      tmuxOutside(test.socket, ["kill-session", "-t", PTY_SESSION]);
      await launchAgent(
        test.runtime,
        {
          agentId: "00000000-0000-4000-8000-0000000000f4",
          workspaceId: FIRST_PTY.workspaceId,
          root: realpathSync(test.home),
        },
        { file: "/bin/sh", args: ["-c", "exec sleep 600"], env: {} },
      );
      const sessions = await test.runtime.listSessions(
        test.socket,
        test.cancel,
        deadline(test.runtime),
      );
      expect(sessions.map((one) => one.name).sort()).toEqual(
        ["keeps-it-up", PTY_SESSION].sort(),
      );
      expect((await listAgents(test.runtime)).map((one) => one.id)).toEqual([
        "00000000-0000-4000-8000-0000000000f4",
      ]);
    });

    it("makes the PTY session once when the first PTYs start at once", async () => {
      // Three starts on a server that is not there yet: each finds no PTY
      // session, and the ones that lose the race to make it find it there
      // and go on as a window of it.
      const test = fixture("racedsession");
      const ids = ["f5", "f6", "f7"].map(
        (n) => `00000000-0000-4000-8000-0000000000${n}`,
      );
      await Promise.all(
        ids.map((agentId) =>
          launchAgent(
            test.runtime,
            {
              agentId,
              workspaceId: FIRST_PTY.workspaceId,
              root: realpathSync(test.home),
            },
            { file: "/bin/sh", args: ["-c", "exec sleep 600"], env: {} },
          ),
        ),
      );
      const sessions = await test.runtime.listSessions(
        test.socket,
        test.cancel,
        deadline(test.runtime),
      );
      expect(sessions.map((one) => one.name)).toEqual([PTY_SESSION]);
      expect(
        (await listAgents(test.runtime)).map((one) => one.id).sort(),
      ).toEqual([...ids].sort());
    });

    it("puts the clipboard tools in the pane tools, on the Mac's socket here and the host's devhub there, and no tmux", async () => {
      let shim = "";
      const here = fixture("cliplocal", undefined, {
        paneTools: {
          get directory() {
            return shim;
          },
        },
        controlSocketPath: "/sock/control.sock",
      });
      shim = join(here.home, "shim");
      // What an older DevHub left there.
      mkdirSync(shim, { recursive: true });
      writeFileSync(join(shim, "tmux"), "#!/bin/sh\n", { mode: 0o755 });
      await here.runtime.ensurePaneTools();
      for (const tool of CLIPBOARD_TOOLS) {
        const script = readFileSync(join(shim, tool), "utf8");
        expect(script).toContain("DEVHUB_CONTROL_SOCKET='/sock/control.sock'");
        expect(script).toContain(`clipboard --as ${tool} -- "$@"`);
      }
      // A terminal's `tmux` is the person's own: an older DevHub's is gone.
      expect(existsSync(join(shim, "tmux"))).toBe(false);

      let hostShim = "";
      const host = fixture("clipremote", undefined, {
        paneTools: {
          get directory() {
            return hostShim;
          },
        },
        paneBinDirectory: "/home/u/.devhub/terminal/bin-abc",
      });
      hostShim = join(host.home, "shim");
      await host.runtime.ensurePaneTools();
      expect(readFileSync(join(hostShim, "xclip"), "utf8")).toContain(
        `exec '/home/u/.devhub/terminal/bin-abc/devhub' clipboard --as xclip -- "$@"`,
      );
    });

    /**
     * The other half of the pair above: what a close ends, a quit keeps.
     *
     * Quitting detaches clients and kills nothing, so the sessions are still
     * on the socket afterwards and the next launch adopts them rather than
     * building new ones — which is what makes coming back find the same shells
     * with the same scrollback and the same Agents mid-turn.
     *
     * That quitting takes no other route is pinned in `surfaces.test.ts`,
     * where `detachAll` is shown never to reach the runtime at all. What is
     * proved here is the end of it that a person would notice: a second
     * runtime on the same socket finds everything, including which Agent
     * belongs to which workspace.
     */
    it("leaves its sessions on the socket for the next launch to adopt", async () => {
      const test = fixture("quitkeeps");
      mkdirSync(join(test.home, "workspace"), { recursive: true });
      const root = realpathSync(join(test.home, "workspace"));
      const workspaceId = "00000000-0000-4000-8000-000000000046";
      const agentId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaab0";

      const sessions = new AgentSessions(
        tmuxPtyServers(localAdapter(test.runtime)),
      );
      await sessions.launch({
        machine: "local",
        agentId,
        workspaceId,
        root,
        command: { file: "/bin/sh", args: ["-c", "sleep 30"], env: {} },
        runs: "cli",
      });

      // A fresh runtime on the same socket is what the next launch is: it
      // adopts what is there rather than rebuilding it, which is only true if
      // quitting left it there.
      const relaunched = fixture("quitkeeps2");
      const adopted = new TmuxTerminalRuntime({
        owner: OWNER,
        named: () => ({ workspaces: new Set(), agents: new Set() }),
        context: { home: test.home, environment: { ...process.env } },
        tmux: {
          kind: "resolved",
          value: { path: TMUX as string, basename: "tmux" },
        },
        shell: { path: "/bin/zsh", basename: "zsh" },
        tmuxArgs: [],
        effectiveSocketName: test.socket,
        timeoutMs: 10_000,
        scratchDirectory: relaunched.home,
      });

      const after = await adopted.listSessions(
        test.socket,
        test.cancel,
        deadline(adopted),
      );
      expect(after.map((entry) => entry.name)).toEqual([PTY_SESSION]);
      expect(
        await new AgentSessions(tmuxPtyServers(localAdapter(adopted))).list(
          "local",
        ),
      ).toEqual([
        // The activity marker is tmux's clock, so it is asserted by shape:
        // what matters here is that the listing carries one at all.
        { agentId, workspaceId, activity: expect.stringMatching(/^\d+$/) },
      ]);
    });

    it("closes for a sweep only what it made: another DevHub's PTY on the same server stays", async () => {
      const test = fixture("owners");
      await serverUp(test);
      // A second Mac's DevHub on the same host: the same socket and home,
      // another owner id.
      const other = new TmuxTerminalRuntime({
        owner: OTHER_OWNER,
        named: () => ({ workspaces: new Set(), agents: new Set() }),
        context: { home: test.home, environment: { ...process.env } },
        tmux: {
          kind: "resolved",
          value: { path: TMUX as string, basename: "tmux" },
        },
        shell: { path: "/bin/zsh", basename: "zsh" },
        tmuxArgs: [],
        effectiveSocketName: test.socket,
        timeoutMs: 10_000,
        scratchDirectory: fixture("owners2").home,
      });
      const listed = await other.markedSessions();
      const pty = listed.find((one) => one.record.kind === "pty");
      // Whose it is, said: the first DevHub's.
      expect(pty?.owner).toBe(OWNER);
      await expect(other.closeMarkedSession(pty!.record)).rejects.toMatchObject(
        { code: "conflict" },
      );
      expect((await listAgents(test.runtime)).map((one) => one.id)).toEqual([
        FIRST_PTY.agentId,
      ]);
      // The PTY session itself is the server's: no sweep closes it.
      const session = listed.find((one) => one.record.kind === "pty-session");
      await expect(
        test.runtime.closeMarkedSession(session!.record),
      ).rejects.toMatchObject({ code: "conflict" });
      // Its own DevHub closes it.
      await test.runtime.closeMarkedSession(pty!.record);
      expect(await listAgents(test.runtime)).toEqual([]);
    });

    it("adopts a session from before owners, and only then may close it", async () => {
      const test = fixture("adopt-owner");
      mkdirSync(join(test.home, "workspace"), { recursive: true });
      const root = realpathSync(join(test.home, "workspace"));
      const workspaceId = "00000000-0000-4000-8000-000000000072";
      await serverUp(test);
      // A Workspace's terminal as an older DevHub left it: every marker but
      // the owner.
      const name = `ws-${workspaceDigest(root).slice(0, 20)}`;
      tmuxOutside(test.socket, ["new-session", "-d", "-s", name, "-c", root]);
      for (const [option, value] of [
        ["@devhub-context", "workspace"],
        ["@devhub-workspace-id", workspaceId],
        ["@devhub-root", root],
        ["@devhub-agent-id", "none"],
      ] as const)
        tmuxOutside(test.socket, ["set-option", "-t", name, option, value]);
      const before = (await test.runtime.markedSessions()).find(
        (one) => one.record.sessionName === name,
      )!;
      expect(before.owner).toBeUndefined();
      await expect(
        test.runtime.closeMarkedSession(before.record),
      ).rejects.toMatchObject({ code: "conflict" });
      await test.runtime.adoptMarkedSession(before.record);
      const after = (await test.runtime.markedSessions()).find(
        (one) => one.record.sessionName === name,
      )!;
      expect(after.owner).toBe(OWNER);
      await test.runtime.closeMarkedSession(after.record);
      expect(
        (await test.runtime.markedSessions()).map(
          (one) => one.record.sessionName,
        ),
      ).not.toContain(name);
    });

    it("takes in, on its first listing, what a build from before owners left in its Workspaces, programs running on", async () => {
      const workspaceId = "00000000-0000-4000-8000-000000000081";
      const strangers = "00000000-0000-4000-8000-000000000082";
      const named = "00000000-0000-4000-8000-0000000000a1";
      const dropped = "00000000-0000-4000-8000-0000000000a2";
      const other = "00000000-0000-4000-8000-0000000000a3";
      const test = fixture("pre-owner-upgrade", undefined, {
        // The state: its Workspace, and one of its two Agents (the other's
        // row was dropped by a build that read it as ended).
        named: { workspaces: new Set([workspaceId]), agents: new Set([named]) },
      });
      mkdirSync(join(test.home, "workspace"), { recursive: true });
      const root = realpathSync(join(test.home, "workspace"));
      // The server and the sessions exactly as the build before owners left
      // them: its marker, `ws-` and `ag-` sessions with every marker but the
      // owner, each running its program.
      tmuxOutside(test.socket, [
        "new-session",
        "-d",
        "-s",
        SCRATCH_SESSION,
        "-c",
        test.home,
      ]);
      tmuxOutside(test.socket, ["set-option", "-g", "@devhub-protocol", "1"]);
      const made = (
        name: string,
        context: string,
        workspace: string,
        agent: string,
      ) => {
        tmuxOutside(test.socket, [
          "new-session",
          "-d",
          "-s",
          name,
          "-c",
          root,
          "sleep 300",
        ]);
        for (const [option, value] of [
          ["@devhub-context", context],
          ["@devhub-workspace-id", workspace],
          ["@devhub-root", root],
          ["@devhub-agent-id", agent],
        ] as const)
          tmuxOutside(test.socket, ["set-option", "-t", name, option, value]);
        return Number(
          tmuxRead(test.socket, [
            "display-message",
            "-p",
            "-t",
            `=${name}:`,
            "#{pane_pid}",
          ]).trim(),
        );
      };
      const terminal = made(
        `ws-${workspaceDigest(root).slice(0, 20)}`,
        "workspace",
        workspaceId,
        "none",
      );
      const agent = made(`ag-${named}`, "agent", workspaceId, named);
      const orphan = made(`ag-${dropped}`, "agent", workspaceId, dropped);
      // Another DevHub's, from before owners: a Workspace this state has not.
      const foreign = made(`ag-${other}`, "agent", strangers, other);

      const windows = await listAgents(test.runtime);
      const of = (pid: number) => windows.find((one) => one.pid === pid);
      // The Agent the state names is that Agent again, this DevHub's.
      expect(of(agent)).toMatchObject({
        id: named,
        kind: "agent",
        owner: OWNER,
        workspaceId,
      });
      // The Agent it no longer names runs on as a terminal of its Workspace.
      expect(of(orphan)).toMatchObject({
        kind: "terminal",
        owner: OWNER,
        workspaceId,
      });
      expect(of(terminal)).toMatchObject({
        kind: "terminal",
        owner: OWNER,
        workspaceId,
      });
      // Another DevHub's is neither taken nor touched.
      expect(of(foreign)).toBeUndefined();
      const sessions = tmuxRead(test.socket, [
        "list-sessions",
        "-F",
        "#{session_name}",
      ]);
      expect(sessions).toContain(`ag-${other}`);
      for (const pid of [terminal, agent, orphan, foreign])
        expect(() => process.kill(pid, 0)).not.toThrow();
    });

    it("costs the same number of tmux processes whatever the PTY count", async () => {
      const test = fixture("processes", undefined, { counting: true });
      const start = async (n: number) => {
        const before = test.tmuxRuns();
        await launchAgent(
          test.runtime,
          {
            agentId: `00000000-0000-4000-8000-00000000005${n}`,
            workspaceId: FIRST_PTY.workspaceId,
            root: realpathSync(test.home),
          },
          { file: "/bin/sh", args: ["-c", "exec sleep 600"], env: {} },
        );
        return test.tmuxRuns() - before;
      };
      await serverUp(test);
      // A PTY started on a server with one PTY on it costs what one started
      // on a server with eight does: what a start reads is the listing, in
      // one client, whatever its length.
      const second = await start(0);
      for (let n = 1; n < 7; n += 1) await start(n);
      expect(await start(7)).toBe(second);

      // And a reconcile round is one client: the whole of what an idle DevHub
      // spends on tmux once no Agent's screen needs reading.
      const listStart = test.tmuxRuns();
      await listAgents(test.runtime);
      expect(test.tmuxRuns() - listStart).toBe(1);
    });

    it("reads three Agents and one of their screens in one process", async () => {
      const test = fixture("roundcost", undefined, { counting: true });
      const sessions = new AgentSessions(
        tmuxPtyServers(localAdapter(test.runtime)),
      );
      const agentIds = [
        "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa61",
        "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa62",
        "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa63",
      ];
      const workspaceId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb61";
      for (const agentId of agentIds) {
        await sessions.launch({
          machine: "local",
          agentId,
          workspaceId,
          root: test.home,
          command: { file: "/bin/sh", args: ["-c", "sleep 30"], env: {} },
          runs: "cli",
        });
      }

      // The listing and every screen the round asked for come out of one tmux
      // client. It was one for the listing plus one per Agent whose pane had
      // moved — five times a second, for as long as an Agent was talking.
      const roundStart = test.tmuxRuns();
      const round = await sessions.round("local", [agentIds[1] as string]);
      expect(test.tmuxRuns() - roundStart).toBe(1);
      expect(round.live.map((one) => one.agentId).sort()).toEqual(
        [...agentIds].sort(),
      );
      expect([...round.screens.keys()]).toEqual([agentIds[1]]);

      // And a round that needs no screen is still exactly one.
      const idleStart = test.tmuxRuns();
      expect((await sessions.round("local", [])).screens.size).toBe(0);
      expect(test.tmuxRuns() - idleStart).toBe(1);
    });

    it("reads the Agents behind one whose PTY was killed from outside", async () => {
      const test = fixture("deadsession", undefined, { counting: true });
      const sessions = new AgentSessions(
        tmuxPtyServers(localAdapter(test.runtime)),
      );
      const agentIds = [
        "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa71",
        "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa72",
        "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa73",
      ];
      const workspaceId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb71";
      for (const agentId of agentIds) {
        await sessions.launch({
          machine: "local",
          agentId,
          workspaceId,
          root: test.home,
          command: { file: "/bin/sh", args: ["-c", "sleep 30"], env: {} },
          runs: "cli",
        });
      }
      // The failure the owner reported: an Agent DevHub still knows about
      // whose session is gone — cleanup that did not happen, a kill from
      // another terminal, a server restarted underneath it. It is asked about
      // in the middle of the batch, so everything queued behind it is what
      // used to be lost.
      tmuxOutside(test.socket, [
        "kill-window",
        "-t",
        ptyWindowTarget(agentIds[1] as string),
      ]);

      const roundStart = test.tmuxRuns();
      const round = await sessions.round("local", agentIds);
      // Still one client: the guard that skips a session that is not there is
      // a format test, not a shell, so isolating the failure costs nothing.
      expect(test.tmuxRuns() - roundStart).toBe(1);
      // The listing is the truth about which sessions exist, and it is the
      // only thing that says this Agent has ended.
      expect(round.live.map((one) => one.agentId).sort()).toEqual(
        [agentIds[0], agentIds[2]].sort(),
      );
      // And the Agents on either side of it were both read. Before the guard,
      // the `capture-pane` naming the dead session ended the queue and the
      // third Agent's screen was never reached — every round, for as long as
      // the model still asked about the second.
      expect([...round.screens.keys()].sort()).toEqual(
        [agentIds[0], agentIds[2]].sort(),
      );
      expect(round.screens.has(agentIds[1] as string)).toBe(false);
    });

    it("keeps a root that contains a newline whole", async () => {
      const test = fixture("newline-root");
      // The listing is delimited by DevHub's own record separator rather than
      // by tmux's newline, so a path that contains a newline is still one
      // PTY's and not two half-read ones.
      mkdirSync(join(test.home, "two\nlines"), { recursive: true });
      const root = realpathSync(join(test.home, "two\nlines"));
      await launchAgent(
        test.runtime,
        { ...FIRST_PTY, root },
        { file: "/bin/sh", args: ["-c", "exec sleep 600"], env: {} },
      );
      const listed = await listAgents(test.runtime);
      expect(listed.map((one) => [one.id, one.cwd])).toEqual([
        [FIRST_PTY.agentId, root],
      ]);
    });

    /**
     * An Agent belongs to a Workspace, so an Agent's pane is that Workspace's
     * window — and it is also the Agent's own pane, which is what lets an open
     * from it land *beside* the Agent. So the origin says both: the window in
     * the second field, the Agent in the third.
     */
    it("gives an Agent's PTY its Workspace's window and its own id", async () => {
      const test = fixture("origin-agent");
      const workspaceId = "00000000-0000-4000-8000-0000000000a2";
      const agentId = "00000000-0000-4000-8000-0000000000b2";
      const origin = join(test.home, "origin");
      // A window of the PTY session has no session environment of its own:
      // its program is given the origin, and says what it was given.
      await launchAgent(
        test.runtime,
        { agentId, workspaceId, root: realpathSync(test.home) },
        {
          file: "/bin/sh",
          args: [
            "-c",
            `${published('"$DEVHUB_ORIGIN"', origin)}; exec sleep 30`,
          ],
          env: {},
        },
      );

      expect(await paneWrote(origin)).toBe(`local\t${workspaceId}\t${agentId}`);
    });

    /**
     * The pane's process is the Agent's command itself — where a Continue in
     * GUI looks for the CLI's session — and it is read with the Agent id the
     * session carries.
     */
    it("names the pid of an Agent's command, and only for that Agent", async () => {
      const test = fixture("agent-pane-pid");
      const workspaceId = "00000000-0000-4000-8000-0000000000a4";
      const agentId = "00000000-0000-4000-8000-0000000000b4";
      const pidFile = join(test.home, "pid");
      await launchAgent(
        test.runtime,
        {
          machine: "local",
          agentId,
          workspaceId,
          root: realpathSync(test.home),
        },
        {
          file: "/bin/sh",
          args: ["-c", `echo $$ >'${pidFile}'; exec sleep 30`],
          env: {},
        },
      );
      const record = {
        kind: "agent" as const,
        agentId,
        workspaceId,
      };
      const pid = await agentPid(test.runtime, record);
      await expect
        .poll(() => readFileSync(pidFile, "utf8").trim())
        .toBe(String(pid));
      await expect(
        agentPid(test.runtime, {
          ...record,
          agentId: "00000000-0000-4000-8000-0000000000b5",
        }),
      ).rejects.toMatchObject({ code: "conflict" });
    });

    /**
     * Stop takes everything the Agent started with it. tmux's hang-up reaches
     * the pane's process group; a background process that ignores it (as a
     * tool's detached shell or an MCP server in a group of its own never even
     * gets it) outlived the Agent, re-parented to init, holding its memory
     * for as long as the machine stayed up.
     */
    it("stops what an Agent's command started along with its session, even what ignores the hang-up and SIGTERM", async () => {
      const test = fixture("agent-tree");
      const workspaceId = "00000000-0000-4000-8000-0000000000a6";
      const agentId = "00000000-0000-4000-8000-0000000000b6";
      const pidFile = join(test.home, "child");
      await launchAgent(
        test.runtime,
        {
          machine: "local",
          agentId,
          workspaceId,
          root: realpathSync(test.home),
        },
        {
          file: "/bin/sh",
          args: [
            "-c",
            `( trap '' HUP TERM; exec sleep 300 ) & echo $! >'${pidFile}.new'; mv '${pidFile}.new' '${pidFile}'; exec sleep 300`,
          ],
          env: {},
        },
      );
      await expect.poll(() => existsSync(pidFile)).toBe(true);
      const child = Number(readFileSync(pidFile, "utf8").trim());
      expect(living(child)).toBe(true);

      await closeAgent(test.runtime, {
        kind: "agent",
        agentId,
        workspaceId,
      });

      expect(living(child)).toBe(false);
    }, 20_000);

    /**
     * Restart Session for a terminal Agent: the pane's process is replaced by
     * the command given, in the same window and pane, with the profile's
     * variables — and only for the PTY that is this Agent's Workspace's.
     */
    it("respawns an Agent's command in its own pane, keeping the window", async () => {
      const test = fixture("agent-respawn");
      const workspaceId = "00000000-0000-4000-8000-0000000000a6";
      const agentId = "00000000-0000-4000-8000-0000000000b6";
      const pidFile = join(test.home, "pid");
      const root = realpathSync(test.home);
      const target = { machine: "local" as const, agentId, workspaceId, root };
      await launchAgent(test.runtime, target, {
        file: "/bin/sh",
        args: ["-c", "exec sleep 30"],
        env: {},
      });
      const record = {
        kind: "agent" as const,
        agentId,
        workspaceId,
      };
      const before = await agentPid(test.runtime, record);
      const paneBefore = paneId(test.socket, ptyWindowTarget(agentId));

      await respawnAgent(test.runtime, target, {
        file: "/bin/sh",
        args: [
          "-c",
          `echo "$$ $AGENT_OWN_VARIABLE" >'${pidFile}'; exec sleep 30`,
        ],
        env: { AGENT_OWN_VARIABLE: "again" },
      });

      const after = await agentPid(test.runtime, record);
      expect(after).not.toBe(before);
      await expect
        .poll(() => readFileSync(pidFile, "utf8").trim())
        .toBe(`${String(after)} again`);
      expect(paneId(test.socket, ptyWindowTarget(agentId))).toBe(paneBefore);
      expect(
        (await listAgents(test.runtime)).filter((one) => one.id === agentId),
      ).toHaveLength(1);
      await expect(
        respawnAgent(
          test.runtime,
          { ...target, workspaceId: "00000000-0000-4000-8000-0000000000a7" },
          { file: "/bin/sh", args: ["-c", "exec sleep 30"], env: {} },
        ),
      ).rejects.toMatchObject({ code: "conflict" });
      expect(await agentPid(test.runtime, record)).toBe(after);
    });

    /**
     * A command far over tmux's command line: a prompt over 64 KiB inline,
     * as a leader's charter was in `--append-system-prompt` (now a file), and
     * tmux takes at most `TMUX_COMMAND_LIMIT` bytes. The leader's
     * `new-session` was refused as `command too long`; the command now
     * reaches the pane as a script, byte for byte, from a launch or a
     * respawn, as the pane's own process, and leaves nothing on disk.
     */
    it("starts and restarts a command far over tmux's command limit", async () => {
      const test = fixture("agent-long", undefined, { counting: true });
      const workspaceId = "00000000-0000-4000-8000-0000000000a8";
      const agentId = "00000000-0000-4000-8000-0000000000b8";
      const root = realpathSync(test.home);
      const target = { machine: "local" as const, agentId, workspaceId, root };
      const record = {
        kind: "agent" as const,
        agentId,
        workspaceId,
      };
      const out = join(test.home, "argv");
      const guide = `指示 'quoted' "double" $HOME \\ \`tick\`\n`.repeat(1000);
      const leader = (round: string) => {
        const prompt = charterFor("fork", "devhub", guide);
        expect(Buffer.byteLength(prompt)).toBeGreaterThan(64 * 1024);
        return ["--model", round, "--append-system-prompt", prompt];
      };
      // The pane's command prints its pid and every argument it was given.
      const command = (args: readonly string[]) => ({
        file: "/bin/sh",
        args: [
          "-c",
          `printf '%s\\0' "$$" "$@" > '${out}.tmp' && mv '${out}.tmp' '${out}'; exec sleep 30`,
          "leader",
          ...args,
        ],
        env: { DEVHUB_CONTEXT: "role=router" },
      });
      const received = () => {
        const [pid, ...args] = readFileSync(out, "utf8")
          .split("\0")
          .slice(0, -1);
        return { pid: Number(pid), args };
      };
      const sent = (subcommand: string) =>
        test
          .tmuxArgvs()
          .map((argv) => argv.slice(argv.indexOf(test.socket) + 1))
          .filter((argv) => argv[0] === subcommand);

      const first = leader("first");
      await launchAgent(test.runtime, target, command(first));
      await expect.poll(() => existsSync(out)).toBe(true);
      expect(received().args).toEqual(first);
      expect(received().pid).toBe(await agentPid(test.runtime, record));
      const created = sent("new-session");
      expect(created).toHaveLength(1);
      expect(tmuxCommandBytes(created[0]!)).toBeLessThan(TMUX_COMMAND_LIMIT);
      expect(launchFiles(test.home)).toEqual([]);

      rmSync(out);
      const second = leader("second");
      await respawnAgent(test.runtime, target, command(second));
      await expect.poll(() => existsSync(out)).toBe(true);
      expect(received().args).toEqual(second);
      expect(received().pid).toBe(await agentPid(test.runtime, record));
      const respawned = sent("respawn-pane");
      expect(respawned).toHaveLength(1);
      expect(tmuxCommandBytes(respawned[0]!)).toBeLessThan(TMUX_COMMAND_LIMIT);
      expect(launchFiles(test.home)).toEqual([]);
    });

    /**
     * A `new-session` tmux refused for anything but the name being taken is
     * tmux's refusal, in its words — not "the session DevHub needs is not the
     * one that is there" — and its script is not left behind.
     */
    /**
     * A command with no arguments is a line for the pane's shell, as tmux
     * itself runs one (`$SHELL -c`), so a profile's `command = "x --flag"`,
     * `~/bin/x` or `$HOME/bin/x` means what it always meant. The shell is the
     * server's `default-shell`, here a marker that notes how it was asked.
     */
    it("runs a command with no arguments through the pane's default-shell", async () => {
      const test = fixture("agent-shell-line");
      const asked = join(test.home, "asked");
      const shell = join(test.home, "marker-shell");
      writeFileSync(
        shell,
        `#!/bin/sh\nprintf '%s\\n' "$@" > '${asked}'\nexec /bin/sh "$@"\n`,
        { mode: 0o755 },
      );
      mkdirSync(join(test.home, "bin"));
      writeFileSync(
        join(test.home, "bin", "tool"),
        `#!/bin/sh\nprintf '%s|' "$@" > '${test.home}/ran'\nexec sleep 30\n`,
        { mode: 0o755 },
      );
      const line = "$HOME/bin/tool --flag 'two words'";
      await serverUp(test);
      tmuxOutside(test.socket, ["set-option", "-g", "default-shell", shell]);
      await launchAgent(
        test.runtime,
        {
          machine: "local",
          agentId: "00000000-0000-4000-8000-0000000000bc",
          workspaceId: "00000000-0000-4000-8000-0000000000ac",
          root: realpathSync(test.home),
        },
        { file: line, args: [], env: { HOME: realpathSync(test.home) } },
      );
      await expect.poll(() => existsSync(join(test.home, "ran"))).toBe(true);
      expect(readFileSync(join(test.home, "ran"), "utf8")).toBe(
        "--flag|two words|",
      );
      expect(readFileSync(asked, "utf8")).toBe(`-c\n${line}\n`);
      expect(launchFiles(test.home)).toEqual([]);
    });

    it("says what tmux refused when the PTY session cannot be created", async () => {
      // tmux as it was for the leader: `new-session` refused for its size.
      const test = fixture("agent-refused", undefined, {
        tmux: (home) => {
          const path = join(home, "refusing-tmux");
          writeFileSync(
            path,
            `#!/bin/sh\ncase " $* " in *" new-session "*) echo "command too long" >&2; exit 1 ;; esac\nexec ${JSON.stringify(TMUX)} "$@"\n`,
            { mode: 0o755 },
          );
          return path;
        },
      });
      const target = {
        machine: "local" as const,
        agentId: "00000000-0000-4000-8000-0000000000b9",
        workspaceId: "00000000-0000-4000-8000-0000000000a9",
        root: realpathSync(test.home),
      };
      const command = {
        file: "/bin/sh",
        args: ["-c", "exec sleep 30"],
        env: {},
      };
      await expect(
        launchAgent(test.runtime, target, command),
      ).rejects.toMatchObject({
        code: "failed",
        detail: "tmux `new-session` failed: command too long",
      });
      expect(launchFiles(test.home)).toEqual([]);
    });

    /**
     * A second start under an id that is running is refused before anything
     * is made for it — no window, no script: DevHub never takes a PTY over
     * by its id, and the one running is left as it is.
     */
    it("calls an Agent id already running a conflict, before anything is made", async () => {
      const test = fixture("agent-taken");
      const target = {
        machine: "local" as const,
        agentId: "00000000-0000-4000-8000-0000000000ba",
        workspaceId: "00000000-0000-4000-8000-0000000000aa",
        root: realpathSync(test.home),
      };
      const command = {
        file: "/bin/sh",
        args: ["-c", "exec sleep 30"],
        env: {},
      };
      await launchAgent(test.runtime, target, command);
      const pid = await agentPid(test.runtime, target);
      await expect(
        launchAgent(test.runtime, target, command),
      ).rejects.toMatchObject({
        code: "conflict",
        detail: expect.stringContaining("already there"),
      });
      expect(launchFiles(test.home)).toEqual([]);
      expect(await agentPid(test.runtime, target)).toBe(pid);
      expect(await listAgents(test.runtime)).toHaveLength(1);
    });

    /**
     * One argument past what `exec` takes (`EXEC_ARGUMENT_LIMIT`) is refused
     * before anything is written or started, by its size: in a pane it would
     * die as `Argument list too long` with nobody told.
     */
    it("refuses an argument too long to exec, before tmux", async () => {
      const test = fixture("agent-arg-long", undefined, { counting: true });
      await expect(
        launchAgent(
          test.runtime,
          {
            machine: "local",
            agentId: "00000000-0000-4000-8000-0000000000bd",
            workspaceId: "00000000-0000-4000-8000-0000000000ad",
            root: realpathSync(test.home),
          },
          {
            file: "/bin/sh",
            args: [
              "-c",
              "exec sleep 30",
              "x",
              "a".repeat(EXEC_ARGUMENT_LIMIT + 1),
            ],
            env: {},
          },
        ),
      ).rejects.toMatchObject({
        code: "failed",
        detail: `An argument of the command would be ${EXEC_ARGUMENT_LIMIT + 1} bytes, over the ${EXEC_ARGUMENT_LIMIT} bytes one argument can be, so DevHub did not start it`,
      });
      expect(
        test.tmuxArgvs().some((argv) => argv.includes("new-session")),
      ).toBe(false);
      expect(launchFiles(test.home)).toEqual([]);
    });

    /** A tmux that answers some commands itself and is tmux for the rest. */
    function scriptedTmux(cases: string): (home: string) => string {
      return (home) => {
        const path = join(home, "scripted-tmux");
        writeFileSync(
          path,
          `#!/bin/sh\nH=${JSON.stringify(home)}\n${cases}\nexec ${JSON.stringify(TMUX)} "$@"\n`,
          { mode: 0o755 },
        );
        return path;
      };
    }

    const sleeper = {
      file: "/bin/sh",
      args: ["-c", "exec sleep 30"],
      env: {},
    };

    function agentTarget(home: string, n: string) {
      return {
        machine: "local" as const,
        agentId: `00000000-0000-4000-8000-0000000000${n}`,
        workspaceId: `00000000-0000-4000-8000-0000000001${n}`,
        root: realpathSync(home),
      };
    }

    /**
     * A create that timed out after tmux made the session: the pane has the
     * script, so DevHub leaves it to the pane — which removes it and runs.
     */
    it("leaves a script to a pane that has it when a create times out", async () => {
      const test = fixture("agent-timeout", undefined, {
        timeoutMs: 2_000,
        tmux: scriptedTmux(
          `case " $* " in *" new-session "*) "${TMUX}" "$@"; s=$?; sleep 4; exit $s ;; esac`,
        ),
      });
      const out = join(test.home, "ran");
      await expect(
        launchAgent(test.runtime, agentTarget(test.home, "c1"), {
          file: "/bin/sh",
          args: ["-c", `: > '${out}'; exec sleep 30`],
          env: {},
        }),
      ).rejects.toMatchObject({ code: "timed_out" });
      await expect.poll(() => existsSync(out)).toBe(true);
      expect(launchFiles(test.home)).toEqual([]);
    });

    /**
     * tmux refused, and DevHub cannot read back whether the session is
     * there: tmux's own words are still what it says, and the script is
     * left for the sweep rather than guessed about.
     */
    it("keeps tmux's words when the read after a refused create fails too", async () => {
      const test = fixture("agent-refused-unread", undefined, {
        tmux: scriptedTmux(
          [
            `case " $* " in *" new-session "*) : > "$H/refused"; echo "command too long" >&2; exit 1 ;; esac`,
            `case " $* " in *" list-panes "*) if [ -e "$H/refused" ]; then echo "server exploded" >&2; exit 1; fi ;; esac`,
          ].join("\n"),
        ),
      });
      await expect(
        launchAgent(test.runtime, agentTarget(test.home, "c2"), sleeper),
      ).rejects.toMatchObject({
        code: "failed",
        detail: "tmux `new-session` failed: command too long",
      });
      expect(launchFiles(test.home)).toHaveLength(1);
    });

    /** A respawn tmux refused left the pane as it was: its script goes. */
    it("removes the script of a respawn tmux refused", async () => {
      const test = fixture("agent-respawn-refused", undefined, {
        tmux: scriptedTmux(
          `case " $* " in *" respawn-pane "*) echo "no thanks" >&2; exit 1 ;; esac`,
        ),
      });
      const target = agentTarget(test.home, "c3");
      await launchAgent(test.runtime, target, sleeper);
      await expect(
        respawnAgent(test.runtime, target, sleeper),
      ).rejects.toMatchObject({
        code: "failed",
        detail: "tmux `respawn-pane` failed: no thanks",
      });
      expect(launchFiles(test.home)).toEqual([]);
    });

    /**
     * A crash's leftovers: this DevHub's scripts over a minute old go before
     * its first launch; a fresh one, and another DevHub's, stay.
     */
    it("sweeps its own stale launch scripts before the first launch", async () => {
      const test = fixture("agent-sweep");
      const stale = join(test.home, "devhub-launch-local-1-aaaaaaaaaaaa");
      const fresh = join(test.home, "devhub-launch-local-1-bbbbbbbbbbbb");
      const other = join(
        test.home,
        "devhub-launch-0123456789ab-1-cccccccccccc",
      );
      for (const path of [stale, fresh, other])
        writeFileSync(path, "exit 0\n", { mode: 0o600 });
      const old = new Date(Date.now() - 5 * 60_000);
      utimesSync(stale, old, old);
      utimesSync(other, old, old);
      await launchAgent(test.runtime, agentTarget(test.home, "c4"), sleeper);
      expect(existsSync(stale)).toBe(false);
      expect(existsSync(fresh)).toBe(true);
      expect(existsSync(other)).toBe(true);
    });

    /** A sweep that could not run is said, and the launch goes on. */
    it("reports a sweep it could not run", async () => {
      const reported: string[] = [];
      const here = localRuntime();
      const test = fixture("agent-sweep-fails", undefined, {
        reportAnomaly: (failure, what) =>
          reported.push(`${what}: ${String(failure)}`),
        host: new Proxy(here, {
          get(target, property) {
            const value = Reflect.get(target, property, target) as unknown;
            if (property === "exec")
              return (spec: Parameters<Runtime["exec"]>[0]) =>
                spec.argv[0] === "find"
                  ? target.exec({
                      ...spec,
                      argv: [
                        "/bin/sh",
                        "-c",
                        "echo 'find: denied' >&2; exit 1",
                      ],
                    })
                  : target.exec(spec);
            return typeof value === "function" ? value.bind(target) : value;
          },
        }) as Runtime,
      });
      await launchAgent(test.runtime, agentTarget(test.home, "c5"), sleeper);
      expect(reported).toEqual([
        `Removing the launch scripts a crash left in ${test.home}: Error: find: denied`,
      ]);
    });

    /**
     * What `TMUX_COMMAND_LIMIT` guards: a variable of the session's too long
     * for any tmux command is refused by DevHub, by size, and tmux never
     * sees it.
     */
    it("refuses a session environment too long for tmux, before tmux", async () => {
      const test = fixture("agent-env-long", undefined, { counting: true });
      const target = {
        machine: "local" as const,
        agentId: "00000000-0000-4000-8000-0000000000bb",
        workspaceId: "00000000-0000-4000-8000-0000000000ab",
        root: realpathSync(test.home),
      };
      await expect(
        launchAgent(test.runtime, target, {
          file: "/bin/sh",
          args: ["-c", "exec sleep 30"],
          env: { LONG: "x".repeat(TMUX_COMMAND_LIMIT) },
        }),
      ).rejects.toMatchObject({
        code: "failed",
        detail: expect.stringMatching(
          new RegExp(
            `^tmux \`new-session\` would be \\d+ bytes, over the ${TMUX_COMMAND_LIMIT} bytes a tmux command can carry, so DevHub did not send it$`,
            "u",
          ),
        ),
      });
      expect(
        test.tmuxArgvs().some((argv) => argv.includes("new-session")),
      ).toBe(false);
      expect(launchFiles(test.home)).toEqual([]);
    });

    /** An Agent profile's own variables sit beside the origin, never over it. */
    it("does not let an Agent profile's environment take the origin's name", async () => {
      const test = fixture("origin-agent-env");
      const workspaceId = "00000000-0000-4000-8000-0000000000a3";
      const agentId = "00000000-0000-4000-8000-0000000000b3";
      const written = join(test.home, "environment");
      await launchAgent(
        test.runtime,
        { agentId, workspaceId, root: realpathSync(test.home) },
        {
          file: "/bin/sh",
          args: [
            "-c",
            `${published('"$DEVHUB_ORIGIN|$AGENT_OWN_VARIABLE"', written)}; sleep 30`,
          ],
          env: { AGENT_OWN_VARIABLE: "yes" },
        },
      );

      expect(await paneWrote(written)).toBe(
        `local\t${workspaceId}\t${agentId}|yes`,
      );
    });

    /**
     * The machine is half of the origin, and it is the half that keeps two
     * hosts' identical roots apart once a `devhub` on one of them can ask.
     */
    it("names the machine the PTY is on, not the machine DevHub is on", async () => {
      const test = fixture("origin-remote", undefined, {
        host: machineNamed("ssh:build.example.com"),
      });
      const origin = join(test.home, "origin");
      await launchAgent(
        test.runtime,
        {
          machine: "ssh:build.example.com",
          ...FIRST_PTY,
          root: realpathSync(test.home),
        },
        {
          file: "/bin/sh",
          args: [
            "-c",
            `${published('"$DEVHUB_ORIGIN"', origin)}; exec sleep 30`,
          ],
          env: {},
        },
      );
      expect(await paneWrote(origin)).toBe(
        `ssh:build.example.com\t${FIRST_PTY.workspaceId}\t${FIRST_PTY.agentId}`,
      );
    });

    /**
     * The `devhub` command on a host, reachable from its panes.
     *
     * Read out of a **pane**, and that is the whole point. This used to be
     * asserted with `show-environment -t`, which agreed with DevHub and with
     * nothing else: tmux takes a new pane's PATH from the client that created
     * the session, over the server's environment and over `new-session -e`
     * alike, so on the host the session environment named the tagged directory
     * and `command -v devhub` in the pane was empty. The only honest question
     * is what the process in the pane actually got, so the pane's own command
     * writes it down.
     */
    it("puts DevHub's own bin directory in front of a pane's PATH, on a machine that is not this one", async () => {
      const test = fixture("pane-path", undefined, {
        host: machineNamed("ssh:build.example.com"),
        paneBinDirectory: "/home/dev/.devhub/terminal/bin-abcdef",
      });
      const written = join(test.home, "pane-path");
      await launchAgent(
        test.runtime,
        {
          machine: "ssh:build.example.com",
          agentId: "00000000-0000-4000-8000-0000000000c1",
          workspaceId: "00000000-0000-4000-8000-0000000000a4",
          root: realpathSync(test.home),
        },
        {
          file: "/bin/sh",
          args: ["-c", `${published('"$PATH"', written)}; sleep 30`],
          env: {},
        },
      );

      const path = await paneWrote(written);
      expect(path.startsWith("/home/dev/.devhub/terminal/bin-abcdef:")).toBe(
        true,
      );
      // In *front* of, and not instead of: a pane that can run `devhub` and
      // not `ls` would be worse than a pane with no `devhub`, and it would be
      // DevHub that broke it.
      expect(path).toContain(process.env.PATH as string);
    });

    /**
     * On this machine `devhub` is whatever the person installed on their own
     * PATH, and DevHub does not get to put a second one in front of it.
     */
    it("leaves this machine's panes' PATH exactly as the server's", async () => {
      const test = fixture("pane-path-local");
      const written = join(test.home, "pane-path");
      await launchAgent(
        test.runtime,
        {
          machine: "local",
          agentId: "00000000-0000-4000-8000-0000000000c2",
          workspaceId: "00000000-0000-4000-8000-0000000000a5",
          root: realpathSync(test.home),
        },
        {
          file: "/bin/sh",
          args: ["-c", `${published('"$PATH"', written)}; sleep 30`],
          env: {},
        },
      );

      // Not "PATH is right" but "PATH was never touched": the pane gets this
      // machine's own, with nothing of DevHub's in front of it.
      expect(await paneWrote(written)).toBe(process.env.PATH as string);
      // And the session states no PATH of its own, on either machine: stating
      // it there is what did not work.
      expect(
        sessionEnvironment(test.socket, PTY_SESSION, "PATH"),
      ).toBeUndefined();
    });

    it("refuses a server whose marker is not DevHub's, and leaves it alone", async () => {
      const test = fixture("wrong-marker");
      tmuxOutside(test.socket, [
        "new-session",
        "-d",
        "-s",
        "foreign",
        "-c",
        test.home,
      ]);
      tmuxOutside(test.socket, ["set-option", "-g", "@devhub-protocol", "999"]);

      expect((await test.runtime.preflight(test.socket)).state).toBe(
        "wrong_marker",
      );
      await expect(serverUp(test)).rejects.toThrowError(
        expect.objectContaining({ code: "conflict" }) as unknown as Error,
      );
      await expect(test.runtime.markedSessions()).rejects.toThrowError(
        expect.objectContaining({ code: "conflict" }) as unknown as Error,
      );
      const sessions = await test.runtime.listSessions(
        test.socket,
        test.cancel,
        deadline(test.runtime),
      );
      expect(sessions.map((session) => session.name)).toEqual(["foreign"]);
    });

    it("treats a live server with no marker as foreign, not as absent", async () => {
      const test = fixture("no-marker");
      tmuxOutside(test.socket, [
        "new-session",
        "-d",
        "-s",
        "foreign",
        "-c",
        test.home,
      ]);
      // Absent would mean "create a server here"; this one is already
      // somebody's, so it fails closed instead.
      expect((await test.runtime.preflight(test.socket)).state).toBe(
        "wrong_marker",
      );
    });

    /**
     * The report this was written for, against the tmux that produced it. A
     * `TMUX_TMPDIR` deep enough that `<dir>/tmux-<uid>/<socket>` does not fit
     * in a socket address used to reach the person as a conflict with another
     * DevHub. There is no server there at all; tmux says why, and so does
     * DevHub.
     *
     * The directory is made under `/tmp` and removed here, so nothing this
     * case does can reach the run's socket directory or anybody else's.
     */
    it("names a socket path too long for a socket address instead of a conflict", async () => {
      const root = makeSocketDir("toolong");
      try {
        const deep = join(root, "a".repeat(90));
        mkdirSync(deep);
        const test = fixture("toolong", { TMUX_TMPDIR: deep });
        const socketPath = join(
          realpathSync(deep),
          `tmux-${process.getuid?.() ?? 0}`,
          test.socket,
        );
        expect(Buffer.byteLength(socketPath)).toBeGreaterThan(103);
        const tooLong = expect.objectContaining({
          code: "socket_path_too_long",
          detail: `${socketPath} is ${String(Buffer.byteLength(socketPath))} bytes; macOS allows 103 and Linux 107. Set TMUX_TMPDIR to a shorter directory.`,
        }) as unknown as Error;
        await expect(test.runtime.ptyList([])).rejects.toThrowError(tooLong);
        await expect(test.runtime.preflight(test.socket)).rejects.toThrowError(
          tooLong,
        );
        // Bringing a server up is refused the same way, not taken for a
        // server somebody else started.
        await expect(serverUp(test)).rejects.toThrowError(tooLong);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    it("names a socket directory it may not create instead of a conflict", async () => {
      const root = makeSocketDir("locked");
      const locked = join(root, "locked");
      try {
        mkdirSync(locked, { mode: 0o500 });
        const test = fixture("locked", { TMUX_TMPDIR: locked });
        const unusable = expect.objectContaining({
          code: "socket_unusable",
          detail: `tmux could not use its socket: couldn't create directory ${join(
            realpathSync(locked),
            `tmux-${process.getuid?.() ?? 0}`,
          )} (Permission denied)`,
        }) as unknown as Error;
        await expect(test.runtime.ptyList([])).rejects.toThrowError(unusable);
        await expect(serverUp(test)).rejects.toThrowError(unusable);
      } finally {
        chmodSync(locked, 0o700);
        rmSync(root, { recursive: true, force: true });
      }
    });

    it("follows a socket change once the transition commits it", async () => {
      const test = fixture("rebind");
      await serverUp(test);
      sequence += 1;
      const rebound = socketName(`dhrebind${process.pid}${sequence}`);
      fixtures.push({ ...test, socket: rebound });

      // A transition holds the gate: inventory the old socket, close what
      // is DevHub's there, then commit the effective name.
      const release = await test.runtime.beginTransition();
      try {
        const inventory = await test.runtime.transitionInspectOwnedSessions(
          test.socket,
          test.cancel,
        );
        expect(inventory.sessions).toEqual([
          { kind: "pty-session", sessionName: PTY_SESSION },
        ]);
        test.runtime.setEffectiveSocket(rebound);
      } finally {
        release();
      }

      // Ordinary operations now go to the new socket without being told:
      // the next PTY makes the server there.
      expect((await test.runtime.preflight(rebound)).state).toBe(
        "target_absent",
      );
      await launchAgent(
        test.runtime,
        {
          agentId: "00000000-0000-4000-8000-0000000000f8",
          workspaceId: FIRST_PTY.workspaceId,
          root: realpathSync(test.home),
        },
        { file: "/bin/sh", args: ["-c", "exec sleep 600"], env: {} },
      );
      const sessions = await test.runtime.listSessions(
        rebound,
        test.cancel,
        deadline(test.runtime),
      );
      expect(sessions.map((one) => one.name)).toEqual([PTY_SESSION]);
      expect((await listAgents(test.runtime)).map((one) => one.id)).toEqual([
        "00000000-0000-4000-8000-0000000000f8",
      ]);
    });

    /**
     * The property this whole transport exists for: an Agent's session ends
     * exactly when its command does, and nothing has to be told about it.
     */
    it("ends an Agent session when the Agent's own command exits", async () => {
      const test = fixture("agentexit");
      const sessions = new AgentSessions(
        tmuxPtyServers(localAdapter(test.runtime)),
      );
      const agentId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
      const workspaceId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1";

      await sessions.launch({
        machine: "local",
        agentId,
        workspaceId,
        root: test.home,
        // `sleep` stands in for an agent CLI: a real command, run directly
        // as the session command, that ends on its own.
        command: { file: "/bin/sh", args: ["-c", "sleep 30"], env: {} },
        runs: "cli",
      });

      expect(await sessions.list("local")).toEqual([
        { agentId, workspaceId, activity: expect.stringMatching(/^\d+$/) },
      ]);
      const window = (await listAgents(test.runtime)).find(
        (candidate) => candidate.id === agentId,
      );
      expect(window).toMatchObject({
        owner: OWNER,
        workspaceId,
        kind: "agent",
      });

      // Kill the Agent's process, not its window. tmux takes the window
      // with it, and the next list is the only signal the row needs. C-c
      // is a signal only once the command has the pane's terminal as its
      // own (tmux names it then): typed before, on a loaded machine, it was
      // input nobody read, and the command ran on.
      await untilRunning(test.socket, ptyWindowTarget(agentId), [
        "sh",
        "sleep",
      ]);
      tmuxOutside(test.socket, [
        "send-keys",
        "-t",
        ptyWindowTarget(agentId),
        "C-c",
      ]);
      await untilGone(sessions, agentId);
      expect(await sessions.list("local")).toEqual([]);
    });

    it("carries the profile's environment into the Agent's pane", async () => {
      const test = fixture("agentenv");
      const sessions = new AgentSessions(
        tmuxPtyServers(localAdapter(test.runtime)),
      );
      const agentId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
      const workspaceId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2";
      const marker = join(test.home, "agent-env.txt");

      await sessions.launch({
        machine: "local",
        agentId,
        workspaceId,
        root: test.home,
        command: {
          file: "/bin/sh",
          args: [
            "-c",
            `${published('"$DEVHUB_TEST_VALUE"', marker)}; sleep 30`,
          ],
          env: { DEVHUB_TEST_VALUE: "carried" },
        },
        runs: "cli",
      });
      expect(await paneWrote(marker)).toBe("carried");

      // Terminating is the exact-record kill, and it takes the pane with it.
      await sessions.terminate("local", agentId);
      expect(await sessions.list("local")).toEqual([]);
    });

    /**
     * A profile's secret reaches the program as its variable, read by the
     * launch script from where the store keeps it, and nowhere on the way:
     * not in any tmux argv, not in the session's environment, not in a file
     * DevHub leaves.
     */
    it("gives an Agent its secrets from the store, in no argv and no session variable", async () => {
      const test = fixture("agentsecret", undefined, { counting: true });
      const value = "sk-test-DEVHUB-real-tmux-secret";
      const stored = join(test.home, "secrets", "slot.CURSOR_API_KEY");
      mkdirSync(join(test.home, "secrets"), { mode: 0o700 });
      writeFileSync(stored, value, { mode: 0o600 });
      const marker = join(test.home, "agent-secret.txt");
      const agentId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaab3";

      await launchAgent(
        test.runtime,
        {
          machine: "local",
          agentId,
          workspaceId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3",
          root: test.home,
        },
        {
          file: "/bin/sh",
          args: ["-c", `${published('"$CURSOR_API_KEY"', marker)}; sleep 30`],
          env: {},
          secrets: { CURSOR_API_KEY: stored },
        },
      );
      expect(await paneWrote(marker)).toBe(value);
      for (const argv of test.tmuxArgvs())
        expect(argv.join("\0")).not.toContain(value);
      expect(
        sessionEnvironment(test.socket, PTY_SESSION, "CURSOR_API_KEY"),
      ).toBeUndefined();
      expect(launchFiles(test.home)).toEqual([]);
    });

    it("reads an Agent's own screen and title, and only that Agent's", async () => {
      const test = fixture("agentcap");
      const sessions = new AgentSessions(
        tmuxPtyServers(localAdapter(test.runtime)),
      );
      const agentId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4";
      const other = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5";
      const workspaceId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb4";

      await sessions.launch({
        machine: "local",
        agentId,
        workspaceId,
        root: test.home,
        // Print a line, set an OSC 2 title, then stay alive.
        command: {
          file: "/bin/sh",
          args: [
            "-c",
            "printf 'on the screen\\n'; printf '\\033]2;a title\\007'; sleep 30",
          ],
          env: {},
        },
        runs: "cli",
      });
      await untilTitle(sessions, agentId);
      const screen = (await sessions.round("local", [agentId])).screens.get(
        agentId,
      );
      expect(screen?.oscTitle).toBe("a title");
      expect(screen?.screen).toContain("on the screen");

      // The id is checked in the same tmux command as the read, so asking
      // about an Agent whose session is not there answers with no screen at
      // all rather than with somebody else's pane.
      const missing = await sessions.round("local", [other]);
      expect(missing.screens.has(other)).toBe(false);
      expect(missing.live.map((one) => one.agentId)).toEqual([agentId]);
    });

    /**
     * A server left by a DevHub from before `@devhub-agent-id` existed.
     *
     * This is the shape that took the whole runtime down: `ensureScratch`
     * compares the complete marker tuple, `scratch` carried only the three
     * markers that existed when it was created, and the mismatch was a
     * conflict. Every operation goes through `ensureServer`, so no agent could
     * launch and no workbench terminal could attach — on a socket holding
     * DevHub's own sessions, with DevHub's own protocol marker on it.
     */
    it("adopts its own sessions from before the agent-id marker existed", async () => {
      const test = fixture("premarker");
      const workspaceId = "cccccccc-cccc-4ccc-8ccc-ccccccccccc1";
      const agentId = "dddddddd-dddd-4ddd-8ddd-ddddddddddd1";
      const digest = workspaceDigest(test.home);

      // Built from outside, exactly as the older DevHub wrote it: the server
      // protocol marker, and sessions carrying context, workspace id and root
      // — and no agent-id option at all.
      tmuxOutside(test.socket, [
        "new-session",
        "-d",
        "-s",
        SCRATCH_SESSION,
        "-c",
        test.home,
      ]);
      tmuxOutside(test.socket, ["set-option", "-g", "@devhub-protocol", "1"]);
      for (const [option, value] of [
        ["@devhub-context", "global"],
        ["@devhub-workspace-id", "global"],
        ["@devhub-root", test.home],
      ]) {
        tmuxOutside(test.socket, [
          "set-option",
          "-t",
          SCRATCH_SESSION,
          option,
          value,
        ]);
      }
      const workspaceSession = `ws-${digest.slice(0, 20)}`;
      tmuxOutside(test.socket, [
        "new-session",
        "-d",
        "-s",
        workspaceSession,
        "-c",
        test.home,
      ]);
      for (const [option, value] of [
        ["@devhub-context", "workspace"],
        ["@devhub-workspace-id", workspaceId],
        ["@devhub-root", test.home],
      ]) {
        tmuxOutside(test.socket, [
          "set-option",
          "-t",
          workspaceSession,
          option,
          value,
        ]);
      }

      // An absent agent-id marker reads as `none`, so these are DevHub's own
      // sessions and the tuple matches.
      const sessions = await test.runtime.listSessions(
        test.socket,
        test.cancel,
        deadline(test.runtime),
      );
      for (const session of sessions) {
        expect(isMarked(session, test.home)).toBe(true);
      }

      // The operation the user could not perform: an Agent launching at all.
      // It goes through `ensureServer`, which is what the mismatch was
      // taking down.
      await launchAgent(
        test.runtime,
        { machine: "local", agentId, workspaceId, root: test.home },
        { file: "/bin/sh", args: ["-c", "sleep 30"], env: {} },
      );

      const live = await listAgents(test.runtime);
      expect(live.map((one) => one.id)).toContain(agentId);

      // The pre-existing sessions are still the ones that were there: adopting
      // them must not have replaced or renamed anything.
      const after = await test.runtime.listSessions(
        test.socket,
        test.cancel,
        deadline(test.runtime),
      );
      expect(after.map((one) => one.name)).toContain(SCRATCH_SESSION);
      expect(after.map((one) => one.name)).toContain(workspaceSession);
    });

    /**
     * Queued text reaches a real pane, and only once its prompt has settled.
     *
     * The Agent here is a script rather than Claude Code: it prints the very
     * screen the fixtures captured from a real one — so the detector reads it
     * as idle for the same reason it reads the real thing as idle — and then
     * waits on a line of input and writes down exactly what arrived. That
     * makes the whole path testable without a paid CLI: real tmux, real
     * `send-keys`, real bracketed paste, the real detector and the real queue.
     *
     * The one thing a fake cannot prove is how Claude Code itself renders a
     * paste, and that was measured by hand against 2.1.257: three lines went
     * into the prompt box as one message and nothing was submitted until the
     * Enter that follows.
     */
    it("types queued text into an Agent once its prompt has settled", async () => {
      const test = fixture("inject");
      const sessions = new AgentSessions(
        tmuxPtyServers(localAdapter(test.runtime)),
      );
      const detector = new AgentStatusDetector();
      const queue = new AgentInjectionQueue();
      const agentId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5";
      const workspaceId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb5";
      const landed = join(test.home, "received.txt");
      const screenFile = join(test.home, "screen.txt");
      const script = join(test.home, "fake-agent.py");
      writeFileSync(screenFile, CLAUDE_IDLE.screen);
      // Raw bytes, verbatim: a shell's `read` would eat the carriage returns
      // that are the whole point, and the markers have to be seen as sent.
      writeFileSync(
        script,
        [
          "import os, select, sys, termios, time, tty",
          // A TUI puts its terminal in raw mode; a cooked one would have the
          // line discipline turn the carriage returns into newlines before
          // the program ever saw them.
          "tty.setraw(sys.stdin.fileno())",
          "sys.stdout.write(open(sys.argv[1]).read())",
          "sys.stdout.flush()",
          "buf = b''",
          "end = time.time() + 25",
          "closed_at = None",
          "enter_at = None",
          "while time.time() < end:",
          "    r, _, _ = select.select([sys.stdin], [], [], 0.05)",
          "    if r:",
          "        chunk = os.read(sys.stdin.fileno(), 65536)",
          "        if not chunk: break",
          "        buf += chunk",
          "        if closed_at is None and b'\\x1b[201~' in buf:",
          "            closed_at = time.time()",
          "        elif closed_at is not None and b'\\r' in chunk:",
          "            enter_at = time.time()",
          "            break",
          "gap = -1 if (closed_at is None or enter_at is None) else int((enter_at - closed_at) * 1000)",
          // Renamed into place, so the file exists only once it is whole.
          "open(sys.argv[2] + '.part', 'wb').write(buf + b'\\n--GAP--' + str(gap).encode())",
          "os.replace(sys.argv[2] + '.part', sys.argv[2])",
          "time.sleep(30)",
          "",
        ].join("\n"),
      );

      await sessions.launch({
        machine: "local",
        agentId,
        workspaceId,
        root: test.home,
        command: {
          file: "/usr/bin/python3",
          args: [script, screenFile, landed],
          env: {},
        },
        runs: "cli",
      });

      const text =
        "First line.\nSecond line, which must not submit on its own.";
      queue.queue(agentId, {
        id: "intent-1",
        text,
        origin: "injection",
        state: "confirmed",
      });

      let sends = 0;
      const firstIdleAt = { at: 0 };
      let sentAt = 0;
      for (let round = 0; round < 80; round += 1) {
        const screen = (await sessions.round("local", [agentId])).screens.get(
          agentId,
        );
        if (screen) {
          const status = detector.status("claude", screen);
          if (status === "idle" && firstIdleAt.at === 0) {
            firstIdleAt.at = Date.now();
          }
          const due = queue.due(agentId, status);
          if (due !== undefined) {
            await sessions.inject("local", agentId, due.text);
            queue.sent(agentId, { kind: "terminal" });
            sends += 1;
            sentAt = Date.now();
          }
        }
        if (existsSync(landed)) break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }

      // The prompt had to look free for a whole second before anything went
      // into it — the real clock, not a count of rounds.
      expect(sentAt - firstIdleAt.at).toBeGreaterThanOrEqual(IDLE_SETTLE_MS);

      expect(existsSync(landed)).toBe(true);
      const received = readFileSync(landed, "utf8");
      // Wrapped as a paste, so the program on the other end knows the lines
      // arrived together rather than as two submissions.
      expect(received).toContain("\u001b[200~");
      expect(received).toContain("\u001b[201~");
      expect(received).toContain("First line.");
      expect(received).toContain(
        "Second line, which must not submit on its own.",
      );
      // A line break inside a paste travels as a carriage return; a bare
      // newline is dropped, which is two lines arriving as one sentence.
      expect(received).toContain("First line.\rSecond line");
      // Once. The queue empties on the send, so a later idle round is not a
      // second delivery.
      expect(sends).toBe(1);

      /*
       * And the Return came well after the paste finished.
       *
       * A TUI that never saw the bracketed-paste markers decides for itself
       * whether a fast run of characters was typed or pasted, and while it
       * thinks a paste is in progress a Return inserts a newline instead of
       * submitting. Codex's window for that is 120ms
       * (`PASTE_ENTER_SUPPRESS_WINDOW`), so the gap has to clear it — which is
       * the difference between the instruction being sent and it sitting in
       * the box with a blank line under it.
       */
      const gap = Number(received.split("--GAP--").at(-1));
      expect(gap).toBeGreaterThan(120);
    });

    /** The gate itself, against the states a real Agent actually passes through. */
    it("holds text back while an Agent is busy or asking", async () => {
      const queue = new AgentInjectionQueue();
      const agentId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa6";
      queue.queue(agentId, {
        id: "intent-1",
        text: "do the thing",
        origin: "injection",
        state: "confirmed",
      });
      for (let round = 0; round < 30; round += 1) {
        expect(queue.due(agentId, "working")).toBeUndefined();
        expect(queue.due(agentId, "waiting")).toBeUndefined();
        expect(queue.due(agentId, "unknown")).toBeUndefined();
      }
      expect(queue.state(agentId, "waiting").waitingFor).toBe("agent_asking");
    });

    /**
     * An Agent's pane starts with nothing in its title.
     *
     * The whole of "has this Agent said anything?" rests on this: tmux gives a
     * new pane the host name, and if that were left there DevHub would have to
     * guess which titles were the Agent's own. It is blanked at creation, so
     * an empty title means silence and anything else is the Agent speaking.
     */
    it("gives an Agent a blank pane title", async () => {
      const test = fixture("panetitle");
      const sessions = new AgentSessions(
        tmuxPtyServers(localAdapter(test.runtime)),
      );
      const agentId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3";
      const workspaceId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3";
      await sessions.launch({
        machine: "local",
        agentId,
        workspaceId,
        root: test.home,
        command: { file: "/bin/sh", args: ["-c", "sleep 30"], env: {} },
        runs: "cli",
      });

      expect(paneTitle(test.socket, ptyWindowTarget(agentId))).toBe("");
    });

    /**
     * The PTY session is not a tmux anybody drives, so it carries no status
     * bar: a window's size is its PTY's, whole.
     */
    it("turns the status bar off on the PTY session", async () => {
      const test = fixture("agentstatus");
      await serverUp(test);
      expect(sessionStatus(test.socket, PTY_SESSION)).toBe("off");
      expect(effectiveStatus(test.socket, PTY_SESSION)).toBe("off");
    });
  },
);

function showOption(
  socket: string,
  session: string,
  args: readonly string[],
): string {
  return execFileSync(
    TMUX as string,
    ["-L", socket, "show-options", "-t", session, ...args, "status"],
    {
      encoding: "utf8",
      env: { ...process.env, TMUX: undefined, TMUX_PANE: undefined } as never,
    },
  ).trim();
}

/**
 * What the session itself says about its status bar — empty when it says
 * nothing, which is how "DevHub declared nothing here" is spelled.
 */
function sessionStatus(socket: string, session: string): string {
  return showOption(socket, session, ["-v"]);
}

/** What the session ends up with, inherited values included. */
function effectiveStatus(socket: string, session: string): string {
  return showOption(socket, session, ["-A", "-v"]);
}

/** Until the pane's foreground process is one of `names` (`pane_current_command`). */
async function untilRunning(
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
function living(pid: number): boolean {
  try {
    const stat = execFileSync("ps", ["-o", "stat=", "-p", String(pid)], {
      encoding: "utf8",
    }).trim();
    return stat.length > 0 && !stat.startsWith("Z");
  } catch {
    return false;
  }
}

async function untilGone(
  sessions: AgentSessions,
  agentId: string,
): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const live = await sessions.list("local");
    if (!live.some((one) => one.agentId === agentId)) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("the Agent session outlived its command");
}

async function untilTitle(
  sessions: AgentSessions,
  agentId: string,
): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const screen = (await sessions.round("local", [agentId])).screens.get(
      agentId,
    );
    if (screen !== undefined && screen.oscTitle.length > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("the Agent never set a title");
}

/** One pane's title, read from outside the runtime under test. */
function paneTitle(socket: string, session: string): string {
  return execFileSync(
    TMUX as string,
    ["-L", socket, "display-message", "-p", "-t", session, "#{pane_title}"],
    {
      encoding: "utf8",
      env: { ...process.env, TMUX: undefined, TMUX_PANE: undefined } as never,
    },
  ).trim();
}

/**
 * What DevHub puts on a machine that is not the one it runs on.
 *
 * Live against the NAS, a `New Agent` on an ssh Workspace failed every time
 * with "terminal runtime conflict", and the host's tmux held exactly one
 * session: `scratch`. Two facts in one screenshot — the Agent's session was
 * never created there, and a session that belongs to the app was.
 *
 * The machine here is this one wearing an `ssh:` id, because that id is the
 * whole of what the adapter branches on. A real host would prove the same
 * thing over a slower wire.
 */
describe.skipIf(TMUX === undefined)(
  "a machine that is not this one",
  { timeout: 30_000 },
  () => {
    const REMOTE = "ssh:build.example.com";

    function remoteFixture(label: string): Fixture {
      return fixture(label, undefined, { host: machineNamed(REMOTE) });
    }

    function sessionNames(socket: string): readonly string[] {
      return execFileSync(
        TMUX as string,
        ["-L", socket, "list-sessions", "-F", "#{session_name}"],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            TMUX: undefined,
            TMUX_PANE: undefined,
          } as never,
        },
      )
        .split("\n")
        .filter((line) => line.length > 0);
    }

    // Scratch is the app's own terminal and the app runs on one machine. On a
    // host it is a session nothing will ever attach to, in a directory chosen
    // here, held for the life of that server.
    // A server, here or on a host, is the PTY server: the PTY session is
    // the one session on it.
    it("brings a server up with the PTY session alone on it", async () => {
      const test = remoteFixture("remote-scratch");
      mkdirSync(join(test.home, "api"), { recursive: true });
      const root = realpathSync(join(test.home, "api"));
      await launchAgent(
        test.runtime,
        { machine: REMOTE, ...FIRST_PTY, root },
        { file: "/bin/sh", args: ["-c", "exec sleep 600"], env: {} },
      );
      expect(sessionNames(test.socket)).toEqual([PTY_SESSION]);
    });

    // The launch creates the PTY and the view finds it. When the launch did
    // not happen, the view is what reported the trouble — a missing PTY
    // means the Agent ended — so a create that never ran arrived as a
    // conflict on a host where nothing was in conflict.
    it("creates an Agent's PTY there, and then finds it to show", async () => {
      const test = remoteFixture("remote-agent");
      mkdirSync(join(test.home, "api"), { recursive: true });
      const root = realpathSync(join(test.home, "api"));
      const workspaceId = "00000000-0000-4000-8000-0000000000c2";
      const agentId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaac2";
      const sessions = new AgentSessions(
        tmuxPtyServers((machine) => {
          expect(machine).toBe(REMOTE);
          return Promise.resolve(test.runtime);
        }),
      );

      await sessions.launch({
        machine: REMOTE,
        agentId,
        workspaceId,
        root,
        command: { file: "/bin/sh", args: ["-c", "sleep 30"], env: {} },
        runs: "cli",
      });

      // The server is brought up with the PTY session alone.
      expect(sessionNames(test.socket)).toEqual([PTY_SESSION]);
      expect((await sessions.list(REMOTE)).map((one) => one.agentId)).toEqual([
        agentId,
      ]);
      // The look a view takes before it shows the Agent, which is what
      // failed live: it must find the PTY the launch made.
      expect(
        (await test.runtime.ptyList([])).windows.map((one) => one.id),
      ).toEqual([agentId]);
      expect(sessionNames(test.socket)).toEqual([PTY_SESSION]);
    });
  },
);

/**
 * A GUI Agent's host, as the Agent session it is.
 *
 * `hostLink.test.ts` runs the host as a bare process group; this is the part
 * only tmux can show. The session *is* the host, so DevHub's Stop — the same
 * `terminate` a TUI Agent gets — has to end it without an `exit` written,
 * which is how "stopped" stays distinguishable from "ended"; and an agent that
 * exits on its own has to take the session with it and leave its status
 * behind.
 */
describe.skipIf(TMUX === undefined)(
  "a GUI Agent's host in its tmux session",
  { timeout: 30_000 },
  () => {
    const FAKE_AGENT = fileURLToPath(
      new URL("../fixtures/agent-conversation/fake-agent.sh", import.meta.url),
    );

    async function launched(label: string, agentId: string) {
      const test = fixture(label);
      const root = realpathSync(test.home);
      const directory = agentStateDirectory(root, "0123456789ab", agentId);
      mkdirSync(directory, { recursive: true });
      const sessions = new AgentSessions(
        tmuxPtyServers(localAdapter(test.runtime)),
      );
      await sessions.launch({
        machine: "local",
        agentId,
        workspaceId: "00000000-0000-4000-8000-0000000000f0",
        root,
        command: hostSessionCommand(directory, {
          file: "/bin/sh",
          args: [FAKE_AGENT],
          env: {},
        }),
        runs: "host",
      });
      return {
        test,
        sessions,
        link: new HostLink(localRuntime(), directory),
        directory,
      };
    }

    async function next(
      lines: AsyncGenerator<JournalLine>,
    ): Promise<JournalLine> {
      const got = await lines.next();
      if (got.done === true) throw new Error("the journal ended");
      return got.value;
    }

    it("talks to the agent in the session, and a Stop leaves no ending written", async () => {
      const agentId = "00000000-0000-4000-8000-0000000000f1";
      const { test, sessions, link, directory } = await launched(
        "host-stop",
        agentId,
      );
      const lines = link.lines(0, new CancellationToken());
      expect((await next(lines)).line).toBe('{"type":"hello","argc":0}');
      await link.write('{"through":"tmux"}', 0);
      expect((await next(lines)).line).toBe('{"echo":{"through":"tmux"}}');

      await sessions.terminate("local", agentId);

      const rest: JournalLine[] = [];
      for await (const line of lines) rest.push(line);
      expect(rest).toEqual([]);
      expect(await listAgents(test.runtime)).toEqual([]);
      expect(await link.ending()).toMatchObject({ kind: "vanished" });
      expect(existsSync(join(directory, "exit"))).toBe(false);
    });

    it("gives the agent its secret through the session, read by the host where it is", async () => {
      const agentId = "00000000-0000-4000-8000-0000000000f3";
      const test = fixture("host-secret", undefined, { counting: true });
      const root = realpathSync(test.home);
      const directory = agentStateDirectory(root, "0123456789ab", agentId);
      mkdirSync(directory, { recursive: true });
      const value = "sk-test-DEVHUB-gui-host-secret";
      const stored = join(root, "openai-key");
      writeFileSync(stored, value, { mode: 0o600 });
      await new AgentSessions(
        tmuxPtyServers(localAdapter(test.runtime)),
      ).launch({
        machine: "local",
        agentId,
        workspaceId: "00000000-0000-4000-8000-0000000000f0",
        root,
        command: hostSessionCommand(
          directory,
          {
            file: "/bin/sh",
            args: [
              "-c",
              'printf \'{"key":"%s"}\\n\' "$K"; exec cat >/dev/null',
            ],
            env: {},
          },
          { K: stored },
        ),
        runs: "host",
      });
      const lines = new HostLink(localRuntime(), directory).lines(
        0,
        new CancellationToken(),
      );
      expect((await next(lines)).line).toBe(`{"key":"${value}"}`);
      for (const argv of test.tmuxArgvs())
        expect(argv.join("\0")).not.toContain(value);
    });

    it("ends the session when the agent exits, and keeps the status and the reason", async () => {
      const agentId = "00000000-0000-4000-8000-0000000000f2";
      const { test, link } = await launched("host-exit", agentId);
      const lines = link.lines(0, new CancellationToken());
      await next(lines);
      await link.write('{"fake":"exit","code":3}', 0);

      for await (const line of lines) {
        throw new Error(`nothing more was written, and yet: ${line.line}`);
      }
      // The session goes when its command does, which is the host writing
      // its ending and returning: the reconcile round's one signal.
      for (let attempt = 0; attempt < 100; attempt += 1) {
        if ((await listAgents(test.runtime)).length === 0) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(await listAgents(test.runtime)).toEqual([]);
      const ending = await link.ending();
      expect(ending).toMatchObject({ kind: "exited", code: 3 });
      expect(ending.stderrTail).toContain("fake-agent: exiting with 3");
    });
  },
);

/**
 * A GUI Agent across a restart of DevHub, as the wiring lives it: launched,
 * read by the round, then DevHub gone and a new one wired up on the same
 * tmux and the same host files — which must find the conversation again from
 * the journal, by itself, with nobody attaching.
 */
describe.skipIf(TMUX === undefined)(
  "a GUI Agent across a restart of DevHub",
  { timeout: 60_000 },
  () => {
    const FAKE_AGENT = fileURLToPath(
      new URL("../fixtures/agent-conversation/fake-agent.sh", import.meta.url),
    );
    const FIXTURE = fileURLToPath(
      new URL(
        "../../src/main/agent/conversation/fixtures/claude-permission-turn.ndjson",
        import.meta.url,
      ),
    );
    const WORKSPACE = workspaceId("00000000-0000-4000-8000-0000000000f5");
    const AGENT = agentId("00000000-0000-4000-8000-0000000000f6");

    /** This machine, with its home where the fixture's is. */
    function machineAt(home: string, broken = false): Runtime {
      const local = localRuntime();
      return new Proxy(local, {
        get(target, key) {
          if (key === "home") {
            return () =>
              broken
                ? Promise.reject(
                    new Error("this machine did not say where home is"),
                  )
                : Promise.resolve(home);
          }
          const value = Reflect.get(target, key, target) as unknown;
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    }

    /** One DevHub's wiring of the Agents, over the same model, tmux and home. */
    function devhub(
      model: AppModel,
      tmux: TmuxTerminalRuntime,
      machine: Runtime,
      /** tmux refuses to respawn a pane: the reason it gives. */
      noRespawn?: string,
    ) {
      const reports: string[] = [];
      const servers = tmuxPtyServers(localAdapter(tmux));
      const wiring = wireAgents({
        ptys:
          noRespawn === undefined
            ? servers
            : async (machineId) => {
                const server = await servers(machineId);
                return new Proxy(server, {
                  get(target, key) {
                    if (key === "respawn")
                      return () => Promise.reject(new Error(noRespawn));
                    const value = Reflect.get(target, key, target) as unknown;
                    return typeof value === "function"
                      ? value.bind(target)
                      : value;
                  },
                });
              },
        model: () => model,
        machineOf: () => "local",
        machineRuntime: () => machine,
        report: (said) => reports.push(said.summary),
        clientVersion: "0.0.0-test",
        profileTag: "0123456789ab",
        settings: AGENTS_OFF,
        limitResumes: memoryRecords(),
        heldMessages: memoryRecords(),
        injections: memoryRecords(),
        folderTrust: {
          check: () =>
            Promise.resolve({ servers: [], leftOut: [], projectRoot: "/" }),
        },
      });
      const adapter = agents();
      if (!adapter) throw new Error("the Agent adapter was not registered");
      return { wiring, adapter, reports };
    }

    /** The session the fixture's `system/init` names. */
    const SESSION = "00000000-0000-4000-8000-000000000001";

    /**
     * Rounds until the Agent reads as `status` and `also` holds of its
     * conversation, or the reason it never did.
     */
    async function roundsUntil(
      one: ReturnType<typeof devhub>,
      status: string,
      also: (facts: ConversationFacts) => boolean = () => true,
    ) {
      let last: unknown;
      for (let round = 0; round < 60; round += 1) {
        const reconciliation = await one.adapter.reconcile("local");
        last = reconciliation.observations.find(
          (each) => each.agentId === AGENT,
        );
        if (
          (last as { status?: string } | undefined)?.status === status &&
          also((await one.wiring.conversations.of(AGENT)).facts())
        ) {
          return last;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error(
        `the Agent never read as ${status} with its conversation where it was waited for: ${JSON.stringify(last)}`,
      );
    }

    /**
     * The conversation has read all the fake CLI prints before it waits for a
     * turn. `idle` alone is not that: the Agent is idle from the answer to
     * `initialize` on, and the answer to `mcp_status` and then `system/init`
     * — the line that names the session, and the last one — come after it, in
     * the journal the round may be reading while they are written.
     */
    function sessionNamed(facts: ConversationFacts): boolean {
      return facts.sessionId === SESSION;
    }

    async function launchedGui(
      label: string,
      environment: ReadonlyMap<string, string> = new Map([
        ["FAKE_AGENT_SCRIPT", FIXTURE],
      ]),
    ) {
      const test = fixture(label);
      const home = realpathSync(test.home);
      const model = new AppModel(
        new Workspace(
          WORKSPACE,
          workspaceLocation({ kind: "local", path: home }),
          displayPath(home),
        ),
      );
      const profile = AgentProfile.create(
        agentProfileId("fake-claude"),
        "Fake Claude",
        "claude",
        FAKE_AGENT,
        [],
        new Map(environment),
        "gui",
      );
      const first = devhub(model, test.runtime, machineAt(home));
      expect(
        await first.adapter.launch(
          WORKSPACE,
          AGENT,
          profile,
          "gui",
          home,
          "Claude",
        ),
      ).toEqual({ kind: "started" });
      model.addAgent(WORKSPACE, AGENT, profile, "gui");
      return { test, home, model, first };
    }

    it("starts a host in the pane of one an earlier DevHub left, on the same session, and says nothing", async () => {
      const RESTART = fileURLToPath(
        new URL("../fixtures/agent-conversation/", import.meta.url),
      );
      const session = "00000000-0000-4000-8000-0000000000e5";
      const { test, home, first } = await launchedGui(
        "gui-replace",
        new Map([
          ["FAKE_AGENT_SCRIPT", join(RESTART, "claude-restart.first.ndjson")],
          [
            "FAKE_AGENT_RESUME_SCRIPT",
            join(RESTART, "claude-restart.restarted-idle.ndjson"),
          ],
          // Started again on any other session, the fake exits instead.
          ["FAKE_AGENT_RESUME_SESSION", session],
        ]),
      );
      const directory = agentStateDirectory(home, "0123456789ab", AGENT);
      const conversation = await first.wiring.conversations.of(AGENT);
      const said = async (text: string) => {
        for (let attempt = 0; attempt < 200; attempt += 1) {
          if (
            JSON.stringify((await conversation.snapshot()).transcript).includes(
              text,
            )
          )
            return;
          await first.adapter.reconcile("local");
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        throw new Error(
          `the conversation never said ${text}: ${JSON.stringify(conversation.facts().observation)}`,
        );
      };
      const say = (text: string) =>
        conversation.command({
          kind: "send",
          images: [],
          text,
          origin: "person",
        });
      await roundsUntil(first, "idle");
      await say("Say one");
      await said("One.");
      await roundsUntil(first, "idle", (facts) => facts.sessionId === session);

      // The host as a DevHub from before the CLI's start was recorded left
      // it: running, with nothing that says its `cli` pid is still its CLI's.
      const pidIn = (name: string) =>
        Number(readFileSync(join(directory, name), "utf8").trim());
      const oldHost = pidIn("pid");
      const oldCli = pidIn("cli");
      rmSync(join(directory, "cli.start"));
      rmSync(join(directory, "pid.start"));
      const journal = statSync(join(directory, "out")).size;
      const before = (await listAgents(test.runtime)).map((each) => each.id);

      await conversation.restart();

      // Nothing for the person: no notice, the Agent as it was.
      expect(first.reports).toEqual([]);
      expect(conversation.facts().observation.failure).toBeUndefined();
      expect(conversation.facts().sessionId).toBe(session);
      // The same session of tmux, a host of this DevHub's in it.
      expect((await listAgents(test.runtime)).map((each) => each.id)).toEqual(
        before,
      );
      expect(before).toHaveLength(1);
      expect(pidIn("pid")).not.toBe(oldHost);
      expect(await first.wiring.sessions.panePid("local", AGENT)).toBe(
        pidIn("pid"),
      );
      expect(pidIn("cli")).not.toBe(oldCli);
      expect(existsSync(join(directory, "cli.start"))).toBe(true);
      expect(existsSync(join(directory, "replacing"))).toBe(false);
      // The same journal, gone on with.
      expect(statSync(join(directory, "out")).size).toBeGreaterThan(journal);
      // The old host and its CLI are gone (a zombie has ended).
      const running = (pid: number) =>
        existsSync(`/proc/${String(pid)}/stat`) &&
        !/\) Z /u.test(readFileSync(`/proc/${String(pid)}/stat`, "utf8"));
      if (existsSync("/proc/self/stat"))
        for (const pid of [oldHost, oldCli]) expect(running(pid)).toBe(false);

      // The new CLI is on the session (the fake plays this only when it
      // was started with `--resume` of that one), and takes the next turn.
      await say("Go on");
      await said("Going on.");
      expect(first.reports).toEqual([]);

      await first.wiring.conversations.registry.close(AGENT);
      await first.wiring.sessions.terminate("local", AGENT);
    });

    it("says once, in the person's words, when no host could be started in its place, and leaves the host as it was", async () => {
      const { test, home, model, first } = await launchedGui("gui-noreplace");
      await roundsUntil(first, "idle", sessionNamed);
      await first.wiring.conversations.registry.close(AGENT);
      const second = devhub(
        model,
        test.runtime,
        machineAt(home),
        "tmux would not respawn pane %7",
      );
      await roundsUntil(second, "idle", sessionNamed);
      const directory = agentStateDirectory(home, "0123456789ab", AGENT);
      const cli = readFileSync(join(directory, "cli"), "utf8");
      rmSync(join(directory, "cli.start"));

      const failure = await (await second.wiring.conversations.of(AGENT))
        .restart()
        .then(
          () => undefined,
          (error: unknown) => error,
        );
      const sentence = "「Fake Claude」の CLI を起動し直せませんでした。";
      expect(failure).toBeInstanceOf(HostLinkFailure);
      expect((failure as HostLinkFailure).code).toBe("not_replaced");
      // The sentence, and nothing of the program's: no path, pid or tmux text.
      expect((failure as HostLinkFailure).message).toBe(
        `${sentence}このエージェントを閉じて、新しいエージェントの「セッションを再開」から同じ会話を続けられます。`,
      );
      expect(second.reports).toEqual([sentence]);
      // The host is as it was: nothing signalled, nothing left behind.
      expect(existsSync(join(directory, "replacing"))).toBe(false);
      expect(readFileSync(join(directory, "cli"), "utf8")).toBe(cli);
      expect(await roundsUntil(second, "idle", sessionNamed)).toMatchObject({
        status: "idle",
      });

      await second.wiring.conversations.registry.close(AGENT);
      await second.wiring.sessions.terminate("local", AGENT);
    });

    it("finds its conversation again from the journal, and reads as it did", async () => {
      const { test, home, model, first } = await launchedGui("gui-restart");
      await roundsUntil(first, "idle", sessionNamed);
      const before = await (
        await first.wiring.conversations.of(AGENT)
      ).snapshot();

      // DevHub goes: its conversation stops following, the host keeps running.
      await first.wiring.conversations.registry.close(AGENT);

      // The journal holds nothing after `system/init` until a turn is sent, so
      // a conversation that has named the session has replayed all of it.
      const second = devhub(model, test.runtime, machineAt(home));
      const reading = await roundsUntil(second, "idle", sessionNamed);
      expect(reading).toMatchObject({ status: "idle", failure: undefined });
      const after = await (
        await second.wiring.conversations.of(AGENT)
      ).snapshot();
      // The same transcript; only the moment each was read differs.
      expect(after.transcript).toEqual({
        ...before.transcript,
        asOf: after.transcript.asOf,
      });
      expect(after.transcript.asOf).toBeGreaterThanOrEqual(
        before.transcript.asOf!,
      );
      // It was not greeted a second time: the greeting, and the one
      // question about its MCP servers the greeting's answer asked.
      const sent = await new HostLink(
        localRuntime(),
        agentStateDirectory(home, "0123456789ab", AGENT),
      ).sentLog();
      expect(
        sent.map(
          (each) =>
            (JSON.parse(each.line) as { request?: { subtype?: string } })
              .request?.subtype,
        ),
      ).toEqual(["initialize", "mcp_status"]);

      await second.wiring.conversations.registry.close(AGENT);
      await second.wiring.sessions.terminate("local", AGENT);
    });

    it("says on the Agent, not in a failed round, when the conversation cannot be opened", async () => {
      const { test, home, model, first } = await launchedGui("gui-unopenable");
      await roundsUntil(first, "idle", sessionNamed);
      await first.wiring.conversations.registry.close(AGENT);

      const second = devhub(model, test.runtime, machineAt(home, true));
      const reading = await roundsUntil(second, "error");
      expect(reading).toMatchObject({
        status: "error",
        failure: {
          code: "conversation_failed",
          detail: "this machine did not say where home is",
        },
      });

      await second.wiring.conversations.registry.close(AGENT);
      await second.wiring.sessions.terminate("local", AGENT);
    });
  },
);

describe.skipIf(TMUX === undefined)(
  "what the Task Manager reads",
  { timeout: 30_000 },
  () => {
    it("names every PTY's process and the server's", async () => {
      const test = fixture("procs");
      await serverUp(test);
      await launchAgent(
        test.runtime,
        {
          agentId: "00000000-0000-4000-8000-0000000000f9",
          workspaceId: FIRST_PTY.workspaceId,
          root: realpathSync(test.home),
        },
        { file: "/bin/sh", args: ["-c", "exec sleep 600"], env: {} },
      );
      const read = await new TmuxPtyServer(test.runtime).processes();
      const tmux = (args: readonly string[]) =>
        execFileSync(
          TMUX as string,
          ["-f", "/dev/null", "-L", test.socket, ...args],
          {
            encoding: "utf8",
            env: { ...process.env, TMUX: undefined } as never,
          },
        ).trim();
      expect(read.server).toBe(
        Number(tmux(["display-message", "-p", "#{pid}"])),
      );
      const ptys = tmux([
        "list-panes",
        "-s",
        "-t",
        `=${PTY_SESSION}:`,
        "-F",
        "#{window_name} #{pane_pid}",
      ])
        .split("\n")
        .map((line) => line.split(" "))
        .map(([id, pid]) => [id, Number(pid)]);
      expect(ptys.length).toBe(2);
      expect(read.ptys.map((one) => [one.id, one.pid])).toEqual(ptys);
      expect(read.clients).toEqual(
        tmux(["list-clients", "-F", "#{client_pid}"])
          .split("\n")
          .filter((line) => line !== "")
          .map(Number),
      );
    });
  },
);

/** One variable of the server's global environment. */
function globalEnvironment(socket: string, name: string): string | undefined {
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

describe.skipIf(TMUX === undefined)(
  "the colour theme in tmux's environment",
  { timeout: 30_000 },
  () => {
    it("is in a new server from its first pane, and stated again when it changes", async () => {
      let theme: Record<string, string> = {
        DEVHUB_THEME: "Nord",
        DEVHUB_FZF_COLORS: "fg:#d8dee9,bg:#2e3440",
      };
      const test = fixture("theme", undefined, {
        themeEnvironment: () => theme,
      });
      // Nothing is started for this when there is no server.
      await test.runtime.publishThemeEnvironment();
      expect(tmuxSocketFiles()).not.toContain(test.socket);

      // The first PTY, which brings the server up, has it.
      const out = join(test.home, "first-theme");
      await launchAgent(
        test.runtime,
        { ...FIRST_PTY, root: realpathSync(test.home) },
        {
          file: "/bin/sh",
          args: ["-c", `${published('"$DEVHUB_THEME"', out)}; exec sleep 30`],
          env: {},
        },
      );
      expect(await paneWrote(out)).toBe("Nord");
      expect(globalEnvironment(test.socket, "DEVHUB_THEME")).toBe("Nord");

      theme = { DEVHUB_THEME: "Light 2026;", DEVHUB_FZF_COLORS: "fg:#000000" };
      await test.runtime.publishThemeEnvironment();
      expect(globalEnvironment(test.socket, "DEVHUB_THEME")).toBe(
        "Light 2026;",
      );
      expect(globalEnvironment(test.socket, "DEVHUB_FZF_COLORS")).toBe(
        "fg:#000000",
      );
    });
  },
);

describe.skipIf(TMUX === undefined)(
  "the environment a server an earlier DevHub started gives a pane",
  { timeout: 30_000 },
  () => {
    // #394: the server outlives DevHub, and its global environment was the
    // DevHub's that started it. A DevHub started again with another
    // environment (a login environment fixed since) is what a pane it makes
    // there — a new Agent's, or an Agent's restarted — has to get.
    it("is this DevHub's, told to the server before it makes or restarts a pane", async () => {
      const earlier = fixture("env-earlier", {
        DEVHUB_TEST_TOOLS: "broken",
        DEVHUB_TEST_STALE: "left over",
      });
      await serverUp(earlier);
      expect(globalEnvironment(earlier.socket, "DEVHUB_TEST_TOOLS")).toBe(
        "broken",
      );
      // The session keeps none of what its first pane was given.
      expect(
        sessionEnvironment(earlier.socket, PTY_SESSION, "DEVHUB_ORIGIN"),
      ).toBeUndefined();
      // As an earlier DevHub's session could: a variable of its own, which
      // would shadow the server's in every later pane.
      tmuxOutside(earlier.socket, [
        "set-environment",
        "-t",
        PTY_SESSION,
        "DEVHUB_TEST_TOOLS",
        "session copy",
      ]);

      const now = fixture(
        "env-now",
        { DEVHUB_TEST_TOOLS: "fixed" },
        { socket: earlier.socket },
      );
      const root = realpathSync(now.home);
      const target = {
        agentId: "00000000-0000-4000-8000-0000000000e1",
        workspaceId: FIRST_PTY.workspaceId,
        root,
      };
      const wrote = (out: string) => ({
        file: "/bin/sh",
        args: [
          "-c",
          `${published('"$DEVHUB_TEST_TOOLS/${DEVHUB_TEST_STALE-unset}"', out)}; exec sleep 30`,
        ],
        env: {},
      });
      const launched = join(now.home, "launched");
      await launchAgent(now.runtime, target, wrote(launched));
      expect(await paneWrote(launched)).toBe("fixed/unset");
      expect(
        globalEnvironment(now.socket, "DEVHUB_TEST_STALE"),
      ).toBeUndefined();
      expect(
        sessionEnvironment(now.socket, PTY_SESSION, "DEVHUB_TEST_TOOLS"),
      ).toBeUndefined();

      // A restart as the first pane a DevHub makes on the server.
      const later = fixture(
        "env-later",
        { DEVHUB_TEST_TOOLS: "fixed again" },
        { socket: earlier.socket },
      );
      const respawned = join(now.home, "respawned");
      await respawnAgent(later.runtime, target, wrote(respawned));
      expect(await paneWrote(respawned)).toBe("fixed again/unset");
    });
  },
);
