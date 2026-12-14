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
  SCRATCH_TARGET,
  socketName,
  workspaceTarget,
  type AgentSessionCommand,
  type SocketName,
} from "../../src/main/terminal/ports";
import {
  EXEC_ARGUMENT_LIMIT,
  SCRATCH_SESSION,
  ptyWindowTarget,
  type PtyWindow,
  type PtyWindowSpec,
  TMUX_COMMAND_LIMIT,
  TmuxTerminalRuntime,
  agentSessionName,
  tmuxCommandBytes,
  isMarked,
  workspaceDigest,
} from "../../src/main/terminal/tmux";
import { AgentSessions } from "../../src/main/agent/sessions";
import { PTY_SESSION } from "../../src/main/pty/tmux/names";
import { tmuxPtyServers } from "../../src/main/pty/tmux/tmuxPtyServer";
import { CLIPBOARD_TOOLS } from "../../src/main/terminal/clipboardShims";
import {
  agentStateDirectory,
  hostSessionCommand,
} from "../../src/main/agent/conversation/hostCommand";
import {
  HostLink,
  type JournalLine,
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
    // The one user tmux config, where DevHub's config directory would put it,
    // as the path on the machine DevHub runs on. A path and never a search:
    // DevHub owns the location, and "there is no such file" is the ordinary
    // case rather than a failure.
    userTmuxConfigSource: join(home, "config", "tmux.conf"),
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

function sessionOrigin(socket: string, session: string): string | undefined {
  return sessionEnvironment(socket, session, "DEVHUB_ORIGIN");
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
    /**
     * The isolation itself, asserted once rather than assumed everywhere.
     *
     * Every other case here proves something about tmux; this one proves the
     * ground they all stand on. If `TMUX_TMPDIR` stopped reaching the child
     * processes, nothing would fail — the servers would come up fine, in the
     * developer's own socket directory, and quietly litter it again.
     */
    it("puts its sockets in the run's own directory, not the shared one", async () => {
      const test = fixture("isolated");
      await test.runtime.ensure(SCRATCH_TARGET);

      // The run's own directory is under /tmp too, where a socket's path is
      // short enough; what it must not be is tmux's shared one there.
      const shared = join("/tmp", `tmux-${process.getuid?.() ?? 0}`);
      expect(tmuxSocketDirectory()).not.toBe(shared);
      expect(tmuxSocketFiles()).toContain(test.socket);
      expect(existsSync(join(shared, test.socket))).toBe(false);
    });

    /**
     * A HOME reached through a symlink — a short alias for a deep directory,
     * or macOS's `/var` -> `/private/var` — is the same place. Given as the
     * literal alias, every bring-up was a session "conflict" with DevHub's
     * own Scratch; `canonicalHome` is what the adapter is now built with.
     */
    it("brings Scratch up for a home given through a symlink once it is canonical", async () => {
      // The adapter's home as `TerminalRuntimes` builds it.
      const alias = (real: string) => {
        const link = `${real}-alias`;
        symlinkSync(real, link);
        return link;
      };
      const literal = fixture("aliashome", undefined, { home: alias });
      const canonical = await canonicalHome(localRuntime(), literal.home);
      expect(canonical).toBe(realpathSync(literal.home));

      // One DevHub that took the alias literally made Scratch with it as the
      // root; one that holds the canonical path meets it as a session that is
      // not its own, and says which field and why — never silently.
      await literal.runtime.ensure(SCRATCH_TARGET);
      const other = fixture("aliasother", undefined, {
        home: () => canonical,
        socket: literal.socket,
      });
      const refused = await other.runtime.ensure(SCRATCH_TARGET).then(
        () => undefined,
        (failure: unknown) => failure,
      );
      expect(refused).toMatchObject({ code: "conflict" });
      expect((refused as { detail?: string }).detail).toContain(
        `root is ${literal.home}, not ${canonical}`,
      );

      // Both canonical: the same place, the same Scratch.
      const resolved = fixture("aliasok", undefined, { home: () => canonical });
      await resolved.runtime.ensure(SCRATCH_TARGET);
      const again = fixture("aliasok2", undefined, {
        home: () => canonical,
        socket: resolved.socket,
      });
      await again.runtime.ensure(SCRATCH_TARGET);
    });

    it("adopts an absent socket by creating exactly one marked Scratch", async () => {
      const test = fixture("absent");
      mkdirSync(join(test.home, "config"), { recursive: true });
      writeFileSync(
        join(test.home, "config", "tmux.conf"),
        "set-option -g @devhub-test-user-config home\n",
      );

      expect((await test.runtime.preflight(test.socket)).state).toBe(
        "target_absent",
      );
      await test.runtime.ensure(SCRATCH_TARGET);

      const preflight = await test.runtime.preflight(test.socket);
      expect(preflight.state).toBe("marked_sessions");
      expect(preflight.ownedSessionCount).toBe(1);
      expect(preflight.unknownSessionCount).toBe(0);

      const sessions = await test.runtime.listSessions(
        test.socket,
        test.cancel,
        deadline(test.runtime),
      );
      expect(sessions).toHaveLength(1);
      expect(sessions[0].name).toBe(SCRATCH_SESSION);
      expect(sessions[0].context).toBe("global");
      expect(isMarked(sessions[0], test.home)).toBe(true);

      // The viewer's own tmux config is sourced by the bootstrap, so their
      // key bindings and options are the ones they already have.
      const userConfig = await test.runtime.runTmux(
        test.socket,
        ["show-options", "-gqv", "@devhub-test-user-config"],
        test.home,
        test.cancel,
        deadline(test.runtime),
      );
      expect(userConfig.stdout.toString("utf8")).toBe("home\n");
    });

    /**
     * A tmux server outlives DevHub, and `-f` is read once, while it starts.
     *
     * So the fresh-machine order — DevHub launched, dotfiles put `tmux.conf`
     * in place afterwards — left a server running without the config for as
     * long as it lived, and nothing about it said so. These cases are the one
     * rule that replaces every ordering assumption: the server DevHub is
     * attached to runs DevHub's current config.
     */
    describe("the config the running server is running", () => {
      function userConfig(test: Fixture, text: string): void {
        mkdirSync(join(test.home, "config"), { recursive: true });
        writeFileSync(join(test.home, "config", "tmux.conf"), text);
      }

      async function serverOption(
        test: Fixture,
        option: string,
      ): Promise<string> {
        const output = await test.runtime.runTmux(
          test.socket,
          ["show-options", "-gqv", option],
          test.home,
          test.cancel,
          deadline(test.runtime),
        );
        return output.stdout.toString("utf8").trim();
      }

      it("applies a config that was written after the server started", async () => {
        const test = fixture("configlate");
        await test.runtime.ensure(SCRATCH_TARGET);
        expect(await serverOption(test, "@devhub-test-user-config")).toBe("");

        userConfig(test, "set-option -g @devhub-test-user-config late\n");
        await test.runtime.ensure(SCRATCH_TARGET);

        expect(await serverOption(test, "@devhub-test-user-config")).toBe(
          "late",
        );
      });

      it("re-applies the config when it changes under the running server", async () => {
        const test = fixture("configedit");
        userConfig(test, "set-option -g @devhub-test-user-config first\n");
        await test.runtime.ensure(SCRATCH_TARGET);
        expect(await serverOption(test, "@devhub-test-user-config")).toBe(
          "first",
        );

        userConfig(test, "set-option -g @devhub-test-user-config second\n");
        await test.runtime.ensure(SCRATCH_TARGET);

        expect(await serverOption(test, "@devhub-test-user-config")).toBe(
          "second",
        );
      });

      /**
       * The digest is what makes that not a `source-file` per attach.
       *
       * Observed rather than counted: something else changes the option the
       * config sets, and an attach that left it alone is an attach that did
       * not source an unchanged file.
       */
      it("leaves an unchanged config alone rather than sourcing it again", async () => {
        const test = fixture("configsame");
        userConfig(test, "set-option -g @devhub-test-user-config once\n");
        await test.runtime.ensure(SCRATCH_TARGET);
        await test.runtime.runTmux(
          test.socket,
          ["set-option", "-g", "@devhub-test-user-config", "touched"],
          test.home,
          test.cancel,
          deadline(test.runtime),
        );

        await test.runtime.ensure(SCRATCH_TARGET);

        expect(await serverOption(test, "@devhub-test-user-config")).toBe(
          "touched",
        );
      });

      /**
       * tmux runs *none* of a file it cannot parse.
       *
       * So a config with one bad line is a config that does nothing at all,
       * and the bootstrap's `source-file -q` said nothing about it — the one
       * failure that has to be visible was the one being swallowed.
       */
      it("refuses, and says so, when the config does not parse", async () => {
        const test = fixture("configbroken");
        userConfig(
          test,
          "set-option -g @devhub-test-user-config good\nnot-a-tmux-command\n",
        );

        await expect(test.runtime.ensure(SCRATCH_TARGET)).rejects.toThrow(
          /not-a-tmux-command/u,
        );
        // And it is still refused on the next attach: a config that failed was
        // never recorded as the one the server is running.
        await expect(test.runtime.ensure(SCRATCH_TARGET)).rejects.toThrow(
          /not-a-tmux-command/u,
        );
      });
    });

    it("declares RGB on the server it creates, so colour is not quantised", async () => {
      const test = fixture("truecolor");
      await test.runtime.ensure(SCRATCH_TARGET);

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

    it("starts with set-clipboard on, which the person's config can still turn off", async () => {
      const show = async (test: ReturnType<typeof fixture>) =>
        (
          await test.runtime.runTmux(
            test.socket,
            ["show-options", "-sqv", "set-clipboard"],
            test.home,
            test.cancel,
            deadline(test.runtime),
          )
        ).stdout
          .toString("utf8")
          .trim();
      // A program's OSC 52 makes a buffer, and so reaches the Mac
      // (docs/clipboard.md); tmux's own default, external, makes none.
      const on = fixture("clipboard-on");
      await on.runtime.ensure(SCRATCH_TARGET);
      expect(await show(on)).toBe("on");
      const off = fixture("clipboard-off");
      mkdirSync(join(off.home, "config"), { recursive: true });
      writeFileSync(
        join(off.home, "config", "tmux.conf"),
        "set -s set-clipboard external\n",
      );
      await off.runtime.ensure(SCRATCH_TARGET);
      expect(await show(off)).toBe("external");
    });

    it("leaves none of its own bootstrap variables in the server's environment", async () => {
      const test = fixture("bootenv");
      await test.runtime.ensure(SCRATCH_TARGET);

      const environment = await test.runtime.runTmux(
        test.socket,
        ["show-environment", "-g"],
        test.home,
        test.cancel,
        deadline(test.runtime),
      );
      // A tmux server hands its whole environment to every shell it starts.
      // The two variables the bootstrap config needed are DevHub's own, and
      // would otherwise appear in `env` in every pane for the life of the
      // server.
      const text = environment.stdout.toString("utf8");
      expect(text).not.toContain("DEVHUB_BOOTSTRAP_ROOT");
      expect(text).not.toContain("DEVHUB_USER_TMUX_CONFIG");
    });

    it("counts a foreign session, never names it, and never kills it", async () => {
      const test = fixture("foreign-count");
      await test.runtime.ensure(SCRATCH_TARGET);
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

      const inventory = await test.runtime.inspectOwnedSessions(test.socket);
      expect(inventory.sessions).toEqual([
        { kind: "scratch", sessionName: SCRATCH_SESSION },
      ]);
      expect(inventory.unknownSessionCount).toBe(1);

      await test.runtime.closeOwnedSession(test.socket, {
        kind: "scratch",
        sessionName: SCRATCH_SESSION,
      });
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
        test.runtime.closeOwnedSession(test.socket, {
          kind: "scratch",
          sessionName: SCRATCH_SESSION,
        }),
      ).resolves.toBeUndefined();
    });

    it("recreates a Scratch that disappeared from a server it owns", async () => {
      const test = fixture("recreate");
      await test.runtime.ensure(SCRATCH_TARGET);
      // Scratch must not be the server's last session: tmux ends a server
      // whose last session goes, so killing it would leave a server on its way
      // out rather than one that is up without its Scratch.
      tmuxOutside(test.socket, ["new-session", "-d", "-s", "keeps-it-up"]);
      await test.runtime.runTmux(
        test.socket,
        ["kill-session", "-t", SCRATCH_SESSION],
        test.home,
        test.cancel,
        deadline(test.runtime),
      );
      // A marker alone is not ownership: the exact session has to be there,
      // and if it is not, it is created through the same metadata chain.
      await test.runtime.ensure(SCRATCH_TARGET);
      const sessions = await test.runtime.listSessions(
        test.socket,
        test.cancel,
        deadline(test.runtime),
      );
      expect(sessions.some((session) => isMarked(session, test.home))).toBe(
        true,
      );
    });

    it("makes a workspace's session once when it is asked for several times at once", async () => {
      // `devhub <folder>` twice at once, or the terminal making its ended
      // session again as it is opened: each finds no session, and each
      // creates it. The ones that lose find the session they asked for
      // there, with its identity, and go on.
      const test = fixture("racedsession");
      mkdirSync(join(test.home, "workspace"), { recursive: true });
      const root = realpathSync(join(test.home, "workspace"));
      const workspaceId = "00000000-0000-4000-8000-000000000044";
      const target = workspaceTarget("local", workspaceId, root);
      for (let round = 0; round < 5; round += 1) {
        await Promise.all([
          test.runtime.ensure(target),
          test.runtime.ensure(target),
          test.runtime.ensure(target),
        ]);
        const sessions = await test.runtime.listSessions(
          test.socket,
          test.cancel,
          deadline(test.runtime),
        );
        const name = `ws-${workspaceDigest(root).slice(0, 20)}`;
        expect(sessions.filter((one) => one.name === name)).toHaveLength(1);
        await test.runtime.closeWorkspace({
          machine: "local",
          workspaceId,
          root,
        });
      }
    });

    it("puts the clipboard tools beside DevHub's tmux, on the Mac's socket here and the host's devhub there", async () => {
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
      await here.runtime.ensure(SCRATCH_TARGET);
      await here.runtime.ensurePaneTools();
      for (const tool of CLIPBOARD_TOOLS) {
        const script = readFileSync(join(shim, tool), "utf8");
        expect(script).toContain("DEVHUB_CONTROL_SOCKET='/sock/control.sock'");
        expect(script).toContain(`clipboard --as ${tool} -- "$@"`);
      }
      // The pane's tmux answers refresh-client -l with the Mac's clipboard.
      expect(readFileSync(join(shim, "tmux"), "utf8")).toContain(
        `'${join(shim, "pbpaste")}' && printf .`,
      );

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
      await host.runtime.ensure(SCRATCH_TARGET);
      await host.runtime.ensurePaneTools();
      expect(readFileSync(join(hostShim, "xclip"), "utf8")).toContain(
        `exec '/home/u/.devhub/terminal/bin-abc/devhub' clipboard --as xclip -- "$@"`,
      );
    });

    it("gives a session made before the pane tools were written their PATH and zsh's ZDOTDIR", async () => {
      // An older DevHub, or one without the tools, made the session.
      const before = fixture("toolslate");
      mkdirSync(join(before.home, "workspace"), { recursive: true });
      const root = realpathSync(join(before.home, "workspace"));
      const target = workspaceTarget(
        "local",
        "00000000-0000-4000-8000-000000000043",
        root,
      );
      await before.runtime.ensure(target);
      const session = `ws-${workspaceDigest(root).slice(0, 20)}`;
      expect(
        sessionEnvironment(before.socket, session, "DEVHUB_PANE_TOOLS"),
      ).toBe(undefined);

      // A DevHub with them meets the old session on the same server: a
      // pane made in it from now on (tmux's own new-window among them) has
      // the tools first.
      const shim = join(before.home, "shim");
      const after = fixture("toolslate2", undefined, {
        socket: before.socket,
        home: () => before.home,
        paneTools: { directory: shim },
      });
      await after.runtime.ensure(target);
      expect(
        sessionEnvironment(before.socket, session, "DEVHUB_PANE_TOOLS"),
      ).toBe(shim);
      expect(sessionEnvironment(before.socket, session, "ZDOTDIR")).toBe(
        join(shim, "zsh"),
      );
      expect(
        sessionEnvironment(before.socket, session, "PATH")?.split(":")[0],
      ).toBe(shim);
    });

    it("creates and closes a workspace session by its own digest name", async () => {
      const test = fixture("workspace");
      mkdirSync(join(test.home, "workspace"), { recursive: true });
      const root = realpathSync(join(test.home, "workspace"));
      const workspaceId = "00000000-0000-4000-8000-000000000042";
      const target = workspaceTarget("local", workspaceId, root);
      await test.runtime.ensure(target);

      const sessions = await test.runtime.listSessions(
        test.socket,
        test.cancel,
        deadline(test.runtime),
      );
      expect(sessions).toHaveLength(2);
      const expected = `ws-${workspaceDigest(root).slice(0, 20)}`;
      const session = sessions.find((candidate) => candidate.name === expected);
      expect(session?.context).toBe("workspace");
      expect(session?.workspaceId).toBe(workspaceId);
      expect(session?.root).toBe(root);

      // Asking again is idempotent: the same workspace is the same session.
      await test.runtime.ensure(target);
      expect(
        await test.runtime.listSessions(
          test.socket,
          test.cancel,
          deadline(test.runtime),
        ),
      ).toHaveLength(2);

      await test.runtime.closeWorkspace({
        machine: "local",
        workspaceId,
        root,
      });
      const afterClose = await test.runtime.listSessions(
        test.socket,
        test.cancel,
        deadline(test.runtime),
      );
      expect(afterClose.map((entry) => entry.name)).toEqual([SCRATCH_SESSION]);
    });

    /**
     * Closing a workspace on purpose ends its work, all of it.
     *
     * A DevHub session outliving the app is the point of the runtime, but that
     * is about *quitting* — see the case below. Closing one particular
     * workspace is the opposite instruction: the person is done with it, and
     * leaving its shell and its Agents running on the socket means they are
     * still there, still holding their directory, at the next launch of an app
     * that no longer has a row for them.
     *
     * The Scratch and a session belonging to another workspace are the control:
     * "close this workspace" must reach exactly this workspace's sessions.
     */
    it("takes a workspace's Agents with it when the workspace is closed", async () => {
      const test = fixture("closeagents");
      mkdirSync(join(test.home, "workspace"), { recursive: true });
      const root = realpathSync(join(test.home, "workspace"));
      const workspaceId = "00000000-0000-4000-8000-000000000044";
      const agentId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa9";
      // Another workspace, which nothing here may touch.
      mkdirSync(join(test.home, "other"), { recursive: true });
      const otherRoot = realpathSync(join(test.home, "other"));
      const otherId = "00000000-0000-4000-8000-000000000045";

      const sessions = new AgentSessions(
        tmuxPtyServers(localAdapter(test.runtime)),
      );
      await test.runtime.ensure(SCRATCH_TARGET);
      await test.runtime.ensure(workspaceTarget("local", workspaceId, root));
      await test.runtime.ensure(workspaceTarget("local", otherId, otherRoot));
      await sessions.launch({
        machine: "local",
        agentId,
        workspaceId,
        root,
        command: { file: "/bin/sh", args: ["-c", "sleep 30"], env: {} },
        runs: "cli",
      });

      const before = await test.runtime.listSessions(
        test.socket,
        test.cancel,
        deadline(test.runtime),
      );
      expect(before).toHaveLength(4);

      // What an explicit close does, in the order the app does it: the Agents
      // first, then the workspace's own terminal.
      await sessions.terminate("local", agentId);
      await test.runtime.closeWorkspace({
        machine: "local",
        workspaceId,
        root,
      });

      const after = await test.runtime.listSessions(
        test.socket,
        test.cancel,
        deadline(test.runtime),
      );
      expect(after.map((entry) => entry.name).sort()).toEqual(
        [
          SCRATCH_SESSION,
          `ws-${workspaceDigest(otherRoot).slice(0, 20)}`,
        ].sort(),
      );
      expect(await sessions.list("local")).toEqual([]);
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
      await test.runtime.ensure(SCRATCH_TARGET);
      await test.runtime.ensure(workspaceTarget("local", workspaceId, root));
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
      expect(after.map((entry) => entry.name).sort()).toEqual(
        [
          SCRATCH_SESSION,
          PTY_SESSION,
          `ws-${workspaceDigest(root).slice(0, 20)}`,
        ].sort(),
      );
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

    it("closes for a sweep only what it made: another DevHub's session on the same server stays", async () => {
      const test = fixture("owners");
      mkdirSync(join(test.home, "workspace"), { recursive: true });
      const root = realpathSync(join(test.home, "workspace"));
      const workspaceId = "00000000-0000-4000-8000-000000000071";
      await test.runtime.ensure(workspaceTarget("local", workspaceId, root));
      // A second Mac's DevHub on the same host: the same socket and home,
      // another owner id.
      const other = new TmuxTerminalRuntime({
        owner: OTHER_OWNER,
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
      const workspace = listed.find((one) => one.record.kind === "workspace");
      // Whose it is, said: the first DevHub's.
      expect(workspace?.owner).toBe(OWNER);
      await expect(
        other.closeMarkedSession(workspace!.record),
      ).rejects.toMatchObject({ code: "conflict" });
      expect(
        (await test.runtime.markedSessions()).map((one) => one.record.kind),
      ).toContain("workspace");
      // Its own DevHub closes it.
      await test.runtime.closeMarkedSession(workspace!.record);
      expect(
        (await test.runtime.markedSessions()).map((one) => one.record.kind),
      ).not.toContain("workspace");
    });

    it("adopts a session from before owners, and only then may close it", async () => {
      const test = fixture("adopt-owner");
      mkdirSync(join(test.home, "workspace"), { recursive: true });
      const root = realpathSync(join(test.home, "workspace"));
      const workspaceId = "00000000-0000-4000-8000-000000000072";
      await test.runtime.ensure(workspaceTarget("local", workspaceId, root));
      const name = `ws-${workspaceDigest(root).slice(0, 20)}`;
      // As an older DevHub left it: every marker but the owner.
      await test.runtime.runTmux(
        test.socket,
        ["set-option", "-u", "-t", name, "@devhub-owner"],
        test.home,
        test.cancel,
        deadline(test.runtime),
      );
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

    it("reports what a workspace terminal would destroy", async () => {
      const test = fixture("inspect");
      mkdirSync(join(test.home, "workspace"), { recursive: true });
      const root = realpathSync(join(test.home, "workspace"));
      const target = workspaceTarget(
        "local",
        "00000000-0000-4000-8000-000000000043",
        root,
      );
      await test.runtime.ensure(target);
      // A session that is only a shell is clean; nothing would be lost.
      const inspection = await test.runtime.inspect(target);
      expect(inspection.extraPanes).toEqual({ kind: "clean" });
      expect(inspection.extraWindows).toEqual({ kind: "clean" });
    });

    it("costs the same number of tmux processes whatever the session count", async () => {
      const test = fixture("processes", undefined, { counting: true });
      const targets = [];
      for (let index = 0; index < 8; index += 1) {
        const root = join(test.home, `workspace-${index}`);
        mkdirSync(root, { recursive: true });
        targets.push(
          workspaceTarget(
            "local",
            `00000000-0000-4000-8000-00000000005${index}`,
            realpathSync(root),
          ),
        );
      }
      await test.runtime.ensure(SCRATCH_TARGET);
      for (const target of targets) await test.runtime.ensure(target);

      // Nine marked sessions exist. Attaching to one that is already there
      // takes a fixed two commands whatever the count is: one client reads
      // the marker, the config the server runs, its pid and the listing; one
      // states the session's options and reads the listing back, which is
      // the listing the attach's client is pointed by. Reading the markers a
      // field at a time cost `4N` per inventory instead: the same attach
      // measured 78 processes here, and grew by eight with every workspace
      // the viewer had open. It was five, and a listing more in the attach,
      // while each of those was a client of its own — over SSH, a round trip
      // to the host each — and the theme was stated on every one.
      const attachStart = test.tmuxRuns();
      await test.runtime.ensure(targets[0]);
      expect(test.tmuxRuns() - attachStart).toBe(2);

      // An inspection reads the inventory — marker and listing in one client —
      // and then both of its listings, the windows and the panes sharing one
      // command. It measured 41 before, and 3 while the marker was a client of
      // its own.
      const inspectStart = test.tmuxRuns();
      const inspection = await test.runtime.inspect(targets[0]);
      expect(inspection.extraPanes).toEqual({ kind: "clean" });
      expect(test.tmuxRuns() - inspectStart).toBe(2);

      // And a reconcile round is one client: the whole of what an idle DevHub
      // spends on tmux once no Agent's screen needs reading. It was two.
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
      await test.runtime.ensure(SCRATCH_TARGET);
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
      await test.runtime.ensure(SCRATCH_TARGET);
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

    it("keeps a root that contains a newline whole in the inventory", async () => {
      const test = fixture("newline-root");
      // The listing is delimited by DevHub's own record separator rather than
      // by tmux's newline, so a path that contains a newline is still one
      // marker and not two half-read sessions.
      mkdirSync(join(test.home, "two\nlines"), { recursive: true });
      const root = realpathSync(join(test.home, "two\nlines"));
      const target = workspaceTarget(
        "local",
        "00000000-0000-4000-8000-000000000044",
        root,
      );
      await test.runtime.ensure(target);

      const sessions = await test.runtime.listSessions(
        test.socket,
        test.cancel,
        deadline(test.runtime),
      );
      const created = sessions.find((session) => session.root === root);
      expect(created).toBeDefined();
      expect(created?.context).toBe("workspace");
      // And the identity it read back is the one an attach accepts.
      await test.runtime.ensure(target);
    });

    /**
     * The fact a pane needs in order for `devhub <file>` to mean "here".
     *
     * Read out of a real tmux rather than out of the argv DevHub composed,
     * because what matters is not that `-e` was passed — it is that a process
     * started in that pane sees it. `show-environment -t` reads exactly what
     * tmux will hand the next one.
     */
    it("gives every session it creates its own DEVHUB_ORIGIN", async () => {
      const test = fixture("origin");
      const workspaceId = "00000000-0000-4000-8000-0000000000a1";
      const root = realpathSync(test.home);
      await test.runtime.ensure(workspaceTarget("local", workspaceId, root));

      // Scratch is created by the bootstrap config and a Workspace session by
      // `createSession` — two different code paths, and the pane cannot tell
      // which one made it, so neither may leave the variable out.
      expect(sessionOrigin(test.socket, SCRATCH_SESSION)).toBe(
        "local\tscratch\tnone",
      );
      const workspaceSession = `ws-${workspaceDigest(root).slice(0, 20)}`;
      expect(sessionOrigin(test.socket, workspaceSession)).toBe(
        `local\t${workspaceId}\tnone`,
      );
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
      await test.runtime.ensure(SCRATCH_TARGET);
      // A window of the PTY session has no session environment of its own:
      // its program is given the origin, and says what it was given.
      await launchAgent(
        test.runtime,
        { agentId, workspaceId, root: realpathSync(test.home) },
        {
          file: "/bin/sh",
          args: ["-c", `${published('"$DEVHUB_ORIGIN"', origin)}; exec sleep 30`],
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
      await test.runtime.ensure(SCRATCH_TARGET);
      await launchAgent(test.runtime, {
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
        sessionName: agentSessionName(agentId),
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
      await test.runtime.ensure(SCRATCH_TARGET);
      await launchAgent(test.runtime, {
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
        sessionName: agentSessionName(agentId),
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
      await test.runtime.ensure(SCRATCH_TARGET);
      await launchAgent(test.runtime, target, {
        file: "/bin/sh",
        args: ["-c", "exec sleep 30"],
        env: {},
      });
      const record = {
        kind: "agent" as const,
        agentId,
        workspaceId,
        sessionName: agentSessionName(agentId),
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
        respawnAgent(test.runtime, { ...target, workspaceId: "00000000-0000-4000-8000-0000000000a7" },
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
        sessionName: agentSessionName(agentId),
      };
      const out = join(test.home, "argv");
      const guide = `指示 'quoted' "double" $HOME \\ \`tick\`\n`.repeat(500);
      const leader = (round: string) => {
        const prompt = charterFor("fork", guide);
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

      await test.runtime.ensure(SCRATCH_TARGET);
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
     * session's `default-shell`, here a marker that notes how it was asked.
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
      mkdirSync(join(test.home, "config"), { recursive: true });
      writeFileSync(
        join(test.home, "config", "tmux.conf"),
        `set-option -g default-shell '${shell}'\n`,
      );
      mkdirSync(join(test.home, "bin"));
      writeFileSync(
        join(test.home, "bin", "tool"),
        `#!/bin/sh\nprintf '%s|' "$@" > '${test.home}/ran'\nexec sleep 30\n`,
        { mode: 0o755 },
      );
      const line = "$HOME/bin/tool --flag 'two words'";
      await test.runtime.ensure(SCRATCH_TARGET);
      await launchAgent(test.runtime, {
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
      await test.runtime.ensure(SCRATCH_TARGET);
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
      await test.runtime.ensure(SCRATCH_TARGET);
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
      await test.runtime.ensure(SCRATCH_TARGET);
      await expect(
        launchAgent(test.runtime, {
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
      await test.runtime.ensure(SCRATCH_TARGET);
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
      await test.runtime.ensure(SCRATCH_TARGET);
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
      await test.runtime.ensure(SCRATCH_TARGET);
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
      await test.runtime.ensure(SCRATCH_TARGET);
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
      await test.runtime.ensure(SCRATCH_TARGET);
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
      await test.runtime.ensure(SCRATCH_TARGET);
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
      await test.runtime.ensure(SCRATCH_TARGET);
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
    it("names the machine the session is on, not the machine DevHub is on", async () => {
      const test = fixture("origin-remote", undefined, {
        host: machineNamed("ssh:build.example.com"),
      });
      await test.runtime.ensure(SCRATCH_TARGET);

      expect(sessionOrigin(test.socket, SCRATCH_SESSION)).toBe(
        "ssh:build.example.com\tscratch\tnone",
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
      await test.runtime.ensure(SCRATCH_TARGET);
      await launchAgent(test.runtime, {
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
      await test.runtime.ensure(SCRATCH_TARGET);
      await launchAgent(test.runtime, {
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
        sessionEnvironment(test.socket, SCRATCH_SESSION, "PATH"),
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
      await expect(test.runtime.ensure(SCRATCH_TARGET)).rejects.toThrowError(
        expect.objectContaining({ code: "conflict" }) as unknown as Error,
      );
      await expect(
        test.runtime.inspectOwnedSessions(test.socket),
      ).rejects.toThrowError(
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
        await expect(test.runtime.ensure(SCRATCH_TARGET)).rejects.toThrowError(
          tooLong,
        );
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
        await expect(test.runtime.ptyList([])).rejects.toThrowError(
          unusable,
        );
        await expect(test.runtime.ensure(SCRATCH_TARGET)).rejects.toThrowError(
          unusable,
        );
      } finally {
        chmodSync(locked, 0o700);
        rmSync(root, { recursive: true, force: true });
      }
    });

    it("never claims a Scratch a trusted user config created first", async () => {
      const test = fixture("foreign-scratch");
      mkdirSync(join(test.home, "config"), { recursive: true });
      writeFileSync(
        join(test.home, "config", "tmux.conf"),
        [
          `new-session -d -s ${SCRATCH_SESSION} -c "$DEVHUB_BOOTSTRAP_ROOT"`,
          `set-option -t ${SCRATCH_SESSION} @devhub-context foreign`,
          `set-option -t ${SCRATCH_SESSION} @devhub-workspace-id foreign`,
          `set-option -t ${SCRATCH_SESSION} @devhub-root /foreign`,
          "",
        ].join("\n"),
      );

      // The ownership transaction is one command sequence, so the duplicate
      // new-session stops it before the global marker is ever committed.
      await expect(test.runtime.ensure(SCRATCH_TARGET)).rejects.toThrowError(
        expect.objectContaining({ code: "conflict" }) as unknown as Error,
      );
      const sessions = await test.runtime.listSessions(
        test.socket,
        test.cancel,
        deadline(test.runtime),
      );
      expect(sessions).toHaveLength(1);
      expect(sessions[0].name).toBe(SCRATCH_SESSION);
      expect(sessions[0].context).toBe("foreign");
      expect(sessions[0].root).toBe("/foreign");
      const marker = await test.runtime.runTmux(
        test.socket,
        ["show-options", "-gqv", "@devhub-protocol"],
        test.home,
        test.cancel,
        deadline(test.runtime),
      );
      expect(marker.stdout.toString("utf8")).not.toBe("1\n");
    });

    it("follows a socket change once the transition commits it", async () => {
      const test = fixture("rebind");
      await test.runtime.ensure(SCRATCH_TARGET);
      sequence += 1;
      const rebound = socketName(`dhrebind${process.pid}${sequence}`);
      fixtures.push({ ...test, socket: rebound });

      // A transition holds the gate: inventory the old socket, adopt the new
      // one, then commit the effective name.
      const release = await test.runtime.beginTransition();
      try {
        // Inside a transition the gate is already held, so these are the
        // ungated variants — the same ones the settings flow uses.
        const inventory = await test.runtime.transitionInspectOwnedSessions(
          test.socket,
          test.cancel,
        );
        expect(inventory.sessions).toHaveLength(1);
        expect(
          (await test.runtime.transitionPreflight(rebound, test.cancel)).state,
        ).toBe("target_absent");
        await test.runtime.transitionEnsureOnSocket(
          rebound,
          SCRATCH_TARGET,
          test.cancel,
        );
        test.runtime.setEffectiveSocket(rebound);
      } finally {
        release();
      }

      // Ordinary operations now go to the new socket without being told.
      await test.runtime.ensure(SCRATCH_TARGET);
      const sessions = await test.runtime.listSessions(
        rebound,
        test.cancel,
        deadline(test.runtime),
      );
      expect(sessions.some((session) => session.name === SCRATCH_SESSION)).toBe(
        true,
      );
      // The sessions on the socket being left behind are still there: the
      // viewer decides whether to close them.
      const old = await test.runtime.listSessions(
        test.socket,
        test.cancel,
        deadline(test.runtime),
      );
      expect(old.some((session) => session.name === SCRATCH_SESSION)).toBe(
        true,
      );
    });

    it("answers a health recheck from the live socket", async () => {
      const test = fixture("health");
      expect(await test.runtime.recheckHealth()).toBe(true);
      await test.runtime.ensure(SCRATCH_TARGET);
      expect(await test.runtime.recheckHealth()).toBe(true);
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
      await test.runtime.ensure(SCRATCH_TARGET);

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
      await test.runtime.ensure(SCRATCH_TARGET);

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
      const stored = join(test.home, "secrets", "cursor-api-key");
      mkdirSync(join(test.home, "secrets"), { mode: 0o700 });
      writeFileSync(stored, value, { mode: 0o600 });
      const marker = join(test.home, "agent-secret.txt");
      const agentId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaab3";
      await test.runtime.ensure(SCRATCH_TARGET);

      await launchAgent(test.runtime, {
          machine: "local",
          agentId,
          workspaceId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3",
          root: test.home,
        },
        {
          file: "/bin/sh",
          args: ["-c", `${published('"$CURSOR_API_KEY"', marker)}; sleep 30`],
          env: {},
          secrets: { CURSOR_API_KEY: { kind: "file", path: stored } },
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
      await test.runtime.ensure(SCRATCH_TARGET);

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

    it("refuses to resurrect an Agent whose session has ended", async () => {
      const test = fixture("agentgone");
      const agentId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3";
      const workspaceId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3";
      await test.runtime.ensure(SCRATCH_TARGET);

      // `ensure` creates a terminal, because a terminal is a place. An Agent
      // is a process, so the same call must refuse rather than hand back an
      // empty shell wearing the Agent's name.
      await expect(
        test.runtime.ensure({
          kind: "agent",
          machine: "local",
          agentId,
          workspaceId,
          root: test.home,
        }),
      ).rejects.toThrow();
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

      // The two operations the user could not perform: a workbench terminal
      // attaching to the workspace session that is already there, and an Agent
      // launching at all. Both go through `ensureServer`, which is what the
      // mismatch was taking down.
      await test.runtime.ensure(SCRATCH_TARGET);
      await test.runtime.ensure(
        workspaceTarget("local", workspaceId, test.home),
      );
      await launchAgent(test.runtime, { machine: "local", agentId, workspaceId, root: test.home },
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
      await test.runtime.ensure(SCRATCH_TARGET);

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
     * The size latch an earlier build left behind, cleared on the next open.
     *
     * That build resized the session's window explicitly whenever its client
     * resized, and an explicit `resize-window` pins the window to
     * `window-size manual` permanently. Removing the call does not undo the
     * pin: it is held in the tmux server, and the server outlives the app — so
     * a person who closed DevHub and reopened it at a different size kept
     * getting the old one. The repair has to happen on a session that already
     * exists, which is every session a person actually has.
     */
    it("frees a window an older build pinned to a fixed size", async () => {
      const test = fixture("windowsize");
      const workspaceId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb4";
      const target = workspaceTarget("local", workspaceId, test.home);
      await test.runtime.ensure(SCRATCH_TARGET);
      await test.runtime.ensure(target);
      const session = `ws-${workspaceDigest(test.home).slice(0, 20)}`;

      // Exactly what the old build did on every client resize.
      tmuxOutside(test.socket, [
        "resize-window",
        "-t",
        session,
        "-x",
        "80",
        "-y",
        "24",
      ]);
      expect(windowSize(test.socket, session)).toBe("manual");

      // The path every open takes.
      await test.runtime.ensure(target);

      expect(windowSize(test.socket, session)).toBe("latest");
    });

    /**
     * An Agent's pane starts with nothing in its title.
     *
     * The whole of "has this Agent said anything?" rests on this: tmux gives a
     * new pane the host name, and if that were left there DevHub would have to
     * guess which titles were the Agent's own. It is blanked at creation, so
     * an empty title means silence and anything else is the Agent speaking.
     *
     * A workspace session is left alone, because tmux names the person's own
     * windows after the pane title and those names are theirs.
     */
    it("gives an Agent a blank pane title, and leaves a workspace's alone", async () => {
      const test = fixture("panetitle");
      const sessions = new AgentSessions(
        tmuxPtyServers(localAdapter(test.runtime)),
      );
      const agentId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3";
      const workspaceId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3";
      await test.runtime.ensure(SCRATCH_TARGET);
      await test.runtime.ensure(
        workspaceTarget("local", workspaceId, test.home),
      );

      await sessions.launch({
        machine: "local",
        agentId,
        workspaceId,
        root: test.home,
        command: { file: "/bin/sh", args: ["-c", "sleep 30"], env: {} },
        runs: "cli",
      });

      expect(paneTitle(test.socket, ptyWindowTarget(agentId))).toBe("");
      // tmux's own default, untouched: the host name it gives every new pane.
      expect(
        paneTitle(test.socket, `ws-${workspaceDigest(test.home).slice(0, 20)}`),
      ).not.toBe("");
    });

    /**
     * The PTY session is not a tmux the user drives, so it carries no status
     * bar; the sessions the user *does* drive are left as their own config
     * made them.
     */
    it("turns the status bar off for an Agent, and leaves it alone elsewhere", async () => {
      const test = fixture("agentstatus");
      const sessions = new AgentSessions(
        tmuxPtyServers(localAdapter(test.runtime)),
      );
      const agentId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa7";
      const workspaceId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb7";
      await test.runtime.ensure(SCRATCH_TARGET);
      await test.runtime.ensure(
        workspaceTarget("local", workspaceId, test.home),
      );

      await sessions.launch({
        machine: "local",
        agentId,
        workspaceId,
        root: test.home,
        command: { file: "/bin/sh", args: ["-c", "sleep 30"], env: {} },
        runs: "cli",
      });

      expect(sessionStatus(test.socket, PTY_SESSION)).toBe("off");
      // Scratch and the workspace terminal are the user's own tmux. DevHub
      // sets nothing on them — an unset session option reads as empty — so
      // whatever the user's own config asked for is what they get, which with
      // no config of their own is tmux's default of a visible bar.
      expect(sessionStatus(test.socket, SCRATCH_SESSION)).toBe("");
      expect(
        sessionStatus(
          test.socket,
          `ws-${workspaceDigest(test.home).slice(0, 20)}`,
        ),
      ).toBe("");
      expect(effectiveStatus(test.socket, SCRATCH_SESSION)).toBe("on");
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

/** Whether a window still follows its client, read from outside. */
function windowSize(socket: string, session: string): string {
  return execFileSync(
    TMUX as string,
    ["-L", socket, "display-message", "-p", "-t", session, "#{window-size}"],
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
    it("brings a server up with no Scratch session on it", async () => {
      const test = remoteFixture("remote-scratch");
      mkdirSync(join(test.home, "api"), { recursive: true });
      const root = realpathSync(join(test.home, "api"));
      const workspaceId = "00000000-0000-4000-8000-0000000000c1";

      await test.runtime.ensure(workspaceTarget(REMOTE, workspaceId, root));

      expect(sessionNames(test.socket)).not.toContain(SCRATCH_SESSION);
      expect(sessionNames(test.socket)).toHaveLength(1);
    });

    it("still keeps one on the machine DevHub is running on", async () => {
      const test = fixture("local-scratch");
      await test.runtime.ensure(SCRATCH_TARGET);
      expect(sessionNames(test.socket)).toEqual([SCRATCH_SESSION]);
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

      // The server is brought up with its anchor, as every server is.
      expect([...sessionNames(test.socket)].sort()).toEqual(
        [PTY_SESSION, SCRATCH_SESSION].sort(),
      );
      expect((await sessions.list(REMOTE)).map((one) => one.agentId)).toEqual([
        agentId,
      ]);
      // The look a view takes before it shows the Agent, which is what
      // failed live: it must find the PTY the launch made.
      expect(
        (await test.runtime.ptyList([])).windows.map((one) => one.id),
      ).toEqual([agentId]);
      expect([...sessionNames(test.socket)].sort()).toEqual(
        [PTY_SESSION, SCRATCH_SESSION].sort(),
      );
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
      await test.runtime.ensure(SCRATCH_TARGET);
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
      await test.runtime.ensure(SCRATCH_TARGET);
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
          { K: { kind: "file", path: stored } },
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
    ) {
      const reports: string[] = [];
      const wiring = wireAgents({
        ptys: tmuxPtyServers(localAdapter(tmux)),
        model: () => model,
        machineOf: () => "local",
        machineRuntime: () => machine,
        report: (message) => reports.push(message),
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

    async function launchedGui(label: string) {
      const test = fixture(label);
      const home = realpathSync(test.home);
      await test.runtime.ensure(SCRATCH_TARGET);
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
        new Map([["FAKE_AGENT_SCRIPT", FIXTURE]]),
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
      expect(after.transcript).toEqual(before.transcript);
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
  "an editor terminal's pane and an Agent's terminal",
  { timeout: 30_000 },
  () => {
    const WS = "550e8400-e29b-41d4-a716-446655440000";
    const TERMINAL = "11111111-1111-4111-8111-111111111111";

    function tmux(socket: string, args: readonly string[]): string {
      return execFileSync(
        TMUX as string,
        ["-f", "/dev/null", "-L", socket, ...args],
        {
          encoding: "utf8",
          env: { ...process.env, TMUX: undefined } as never,
        },
      ).trim();
    }

    async function editorWithTwoWindows(label: string) {
      const test = fixture(label);
      const root = test.home;
      await test.runtime.ensure(workspaceTarget("local", WS, root));
      const ws = `ws-${workspaceDigest(root).slice(0, 20)}`;
      tmuxOutside(test.socket, ["split-window", "-t", ws]);
      tmuxOutside(test.socket, ["new-window", "-t", ws]);
      const panes = tmux(test.socket, [
        "list-panes",
        "-s",
        "-t",
        ws,
        "-F",
        "#{pane_id}",
      ]).split("\n");
      const target = {
        machine: "local" as const,
        terminalId: TERMINAL,
        workspaceId: WS,
        root,
      };
      return { test, ws, panes, target };
    }

    it("lists the editor's panes with what runs in front, and brings them", async () => {
      const { test, ws, panes, target } = await editorWithTwoWindows("bring");
      const [first, second, third] = panes as [string, string, string];
      tmuxOutside(test.socket, [
        "send-keys",
        "-t",
        first,
        "exec sleep 600",
        "Enter",
      ]);
      let listed = await test.runtime.workspacePanes();
      for (let round = 0; round < 50; round += 1) {
        if (listed.find((pane) => pane.paneId === first)?.argv === "sleep 600")
          break;
        await new Promise((resolve) => setTimeout(resolve, 50));
        listed = await test.runtime.workspacePanes();
      }
      expect(listed.map((pane) => [pane.sessionName, pane.paneId])).toEqual(
        panes.map((pane) => [ws, pane]),
      );
      expect(listed.find((pane) => pane.paneId === first)?.argv).toBe(
        "sleep 600",
      );

      // A fresh terminal: the pane takes the place of its new shell.
      await test.runtime.launchTerminal(target);
      await test.runtime.joinIntoTerminal(target, first, true);
      expect(
        (await test.runtime.paneTerminals()).map((pane) => [
          pane.paneId,
          pane.command,
        ]),
      ).toEqual([[first, "sleep"]]);
      // An open one: the pane is added, and the window it leaves goes.
      await test.runtime.joinIntoTerminal(target, third, false);
      expect(
        (await test.runtime.paneTerminals()).map((pane) => pane.paneId).sort(),
      ).toEqual([first, third].sort());
      expect(
        (await test.runtime.workspacePanes()).map((pane) => pane.paneId),
      ).toEqual([second]);
      // Only an editor's pane is brought: not one of the terminal's own.
      await expect(
        test.runtime.joinIntoTerminal(target, first, false),
      ).rejects.toBeDefined();
    });

    it("names every marked pane's process and the server's, for the Task Manager", async () => {
      const { test, ws, panes, target } = await editorWithTwoWindows("procs");
      await test.runtime.launchTerminal(target);
      const read = await test.runtime.processPanes();
      const pid = (name: string) =>
        Number(
          tmux(test.socket, [
            "display-message",
            "-p",
            "-t",
            name,
            "#{pane_pid}",
          ]).trim(),
        );
      expect(read.serverPid).toBe(
        Number(tmux(test.socket, ["display-message", "-p", "#{pid}"]).trim()),
      );
      expect(
        read.panes
          .filter((pane) => pane.context === "workspace")
          .map((pane) => [pane.sessionName, pane.paneId, pane.pid]),
      ).toEqual(panes.map((pane) => [ws, pane, pid(pane)]));
      expect(
        read.panes
          .filter((pane) => pane.context === "terminal")
          .map((pane) => pane.sessionName),
      ).toEqual([`tm-${TERMINAL}`]);
    });

    it("moves the terminal's windows to the editor's session, running", async () => {
      const { test, ws, panes, target } = await editorWithTwoWindows("move");
      await test.runtime.launchTerminal(target);
      await test.runtime.joinIntoTerminal(target, panes[0]!, true);
      tmuxOutside(test.socket, ["new-window", "-t", `tm-${TERMINAL}`]);
      await test.runtime.moveTerminalToWorkspace(target);
      expect(await test.runtime.paneTerminals()).toEqual([]);
      expect(
        tmux(test.socket, ["list-panes", "-s", "-t", ws, "-F", "#{pane_id}"])
          .split("\n")
          .includes(panes[0]!),
      ).toBe(true);
      // With no editor session left, the move makes one to move into.
      tmuxOutside(test.socket, ["kill-session", "-t", ws]);
      await test.runtime.launchTerminal(target);
      await test.runtime.moveTerminalToWorkspace(target);
      expect(await test.runtime.paneTerminals()).toEqual([]);
      expect(
        tmux(test.socket, [
          "list-windows",
          "-t",
          ws,
          "-F",
          "#{window_id}",
        ]).split("\n"),
      ).toHaveLength(2);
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

      await test.runtime.ensure(SCRATCH_TARGET);
      expect(globalEnvironment(test.socket, "DEVHUB_THEME")).toBe("Nord");
      // Scratch's own first pane, made by the bootstrap config, has it too.
      const out = join(test.home, "scratch-theme");
      tmuxOutside(test.socket, [
        "send-keys",
        "-t",
        SCRATCH_SESSION,
        published('"$DEVHUB_THEME"', out),
        "Enter",
      ]);
      expect(await paneWrote(out)).toBe("Nord");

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
