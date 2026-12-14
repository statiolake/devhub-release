/**
 * The tmux runtime's seams, without a tmux server.
 *
 * Ported from the pure `#[test]`s in the Rust `terminal/mod.rs`: session naming,
 * what counts as ownership, version acceptance, config precedence, the bounded
 * runner's refusals, and the operation gate. The tests that need a real server
 * are in `tmux.real.test.ts`.
 */

import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  OperationDeadline,
  MAX_OUTPUT_BYTES,
  MAX_STDERR_BYTES,
  parseLines,
  parseOptionValue,
  parseRecords,
  resolveExecutable,
  runBounded,
  serverReach,
} from "../../src/main/terminal/command";
import type { ExecLimits } from "../../src/main/runtime/runtime";
import {
  CancellationToken,
  SCRATCH_TARGET,
  isSafeTmuxArgument,
  isValidSocketName,
  requiredTerminalSet,
  portFailure,
  socketName,
  terminalPreflight,
  workspaceTarget,
} from "../../src/main/terminal/ports";
import { terminalFailureFromPort } from "../../src/main/terminal/surfaces";
import { APP_ERROR_SUMMARY } from "../../src/ipc/appShell";
import {
  TMUX_COMMAND_LIMIT,
  TmuxTerminalRuntime,
  isMarked,
  launchScriptText,
  tmuxCommandBytes,
  tmuxSubcommand,
  isRootMetadata,
  isWorkspaceSessionName,
  parseNumericPrefix,
  serverDiedDetail,
  serverVersionMismatch,
  tmuxRelease,
  sessionMatches,
  workspaceDigest,
} from "../../src/main/terminal/tmux";
import { scratchDirectory, SCRATCH_ROOT } from "./scratch";
import { charterFor } from "../../src/main/orchestrator/orchestratorCharter";

const created: string[] = [];

function home(): string {
  const directory = scratchDirectory("tmux-unit");
  created.push(directory);
  return directory;
}

afterEach(() => {
  while (created.length > 0) {
    rmSync(created.pop() as string, { recursive: true, force: true });
  }
});

function runtime(overrides: {
  home?: string;
  tmux?: { path: string; basename: string };

  shell?: { path: string; basename: string };
  tmuxArgs?: readonly string[];
  socket?: string;
  environment?: Record<string, string | undefined>;
  timeoutMs?: number;
  serverVersion?: string;
  reportAnomaly?: (failure: unknown, what: string) => void;
}) {
  const root = overrides.home ?? SCRATCH_ROOT;
  return new TmuxTerminalRuntime({
    owner: "0123456789abcdef0123456789abcdef",
    context: {
      home: root,
      environment: overrides.environment ?? { PATH: "/usr/bin:/bin" },
    },
    tmux:
      overrides.tmux === undefined
        ? {
            kind: "unavailable",
            reason:
              "DevHub could not find 'tmux' on PATH (looked in: /usr/bin, /bin).",
          }
        : { kind: "resolved", value: overrides.tmux },
    shell: overrides.shell,
    tmuxArgs: overrides.tmuxArgs ?? [],
    effectiveSocketName: overrides.socket ?? "devhub",
    timeoutMs: overrides.timeoutMs ?? 1,
    ...(overrides.serverVersion === undefined
      ? {}
      : { serverVersion: overrides.serverVersion }),
    ...(overrides.reportAnomaly === undefined
      ? {}
      : { reportAnomaly: overrides.reportAnomaly }),
  });
}

/** A stand-in tmux that does exactly what the script says and nothing else. */
function fakeTmux(script: string): { path: string; basename: string } {
  const directory = home();
  const path = join(directory, "tmux");
  writeFileSync(path, `#!/bin/sh\n${script}\n`);
  chmodSync(path, 0o755);
  return { path, basename: "tmux" };
}

describe("session naming", () => {
  it("is stable, bounded, and derived only from the root", () => {
    const root = "/workspaces/devhub-terminal-test";
    const digest = workspaceDigest(root);
    expect(digest).toHaveLength(64);
    expect(`ws-${digest.slice(0, 20)}`.length).toBeLessThanOrEqual(256);
    expect(`ws-${digest.slice(0, 32)}`.length).toBeLessThanOrEqual(256);
    // The same root is the same session on the next launch. That is what
    // makes a terminal findable again after a restart.
    expect(workspaceDigest(root)).toBe(digest);
    expect(isWorkspaceSessionName(`ws-${digest.slice(0, 20)}`, root)).toBe(
      true,
    );
    expect(isWorkspaceSessionName(`ws-${digest.slice(0, 32)}`, root)).toBe(
      true,
    );
    expect(isWorkspaceSessionName("ws-whatever", root)).toBe(false);
  });

  it("keeps root metadata bounded and unambiguous", () => {
    // A newline in a path is part of the path, not a record separator.
    const first = "/workspaces/a\nb";
    const second = "/workspaces/ab";
    expect(first).not.toBe(second);
    expect(isRootMetadata(first)).toBe(true);
    expect(
      sessionMatches(
        {
          name: "workspace",
          context: "global",
          workspaceId: "global",
          root: first,
          agentId: "none",
        },
        {
          sessionName: "workspace",
          context: "global",
          workspaceId: "global",
          root: first,
          agentId: "none",
        },
      ),
    ).toBe(true);
    expect(isRootMetadata("hex:2f746d70")).toBe(false);
    expect(isRootMetadata("")).toBe(false);
    expect(isRootMetadata("relative/path")).toBe(false);
  });
});

describe("ownership", () => {
  it("owns an Agent session only when the whole marker tuple is its own", () => {
    const agentId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const workspaceId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const root = "/workspaces/project";
    const session = {
      name: `ag-${agentId}`,
      context: "agent",
      workspaceId,
      root,
      agentId,
    };
    expect(isMarked(session, "/workspaces")).toBe(true);
    // The name is the id. A session claiming to be this Agent under another
    // name is a session DevHub did not create.
    expect(isMarked({ ...session, name: "ag-other" }, "/workspaces")).toBe(
      false,
    );
    // An Agent context with no Agent id is a half-written marker, not an
    // Agent whose id happens to be missing.
    expect(isMarked({ ...session, agentId: "none" }, "/workspaces")).toBe(
      false,
    );
    // A workspace terminal that has picked up an Agent id is not a terminal
    // DevHub wrote, so it is nobody's to touch.
    expect(
      isMarked(
        {
          name: `ws-${workspaceDigest(root).slice(0, 20)}`,
          context: "workspace",
          workspaceId,
          root,
          agentId,
        },
        "/workspaces",
      ),
    ).toBe(false);
  });

  it("never treats unknown metadata as owned", () => {
    const session = {
      name: "scratch",
      context: "other",
      workspaceId: "secret",
      root: "/elsewhere/secret",
      agentId: "none",
    };
    expect(isMarked(session, "/workspaces")).toBe(false);
    expect(
      sessionMatches(session, {
        sessionName: "scratch",
        context: "global",
        workspaceId: "global",
        root: "/workspaces",
        agentId: "none",
      }),
    ).toBe(false);
  });

  it("requires the whole marker triple, not just a matching name", () => {
    const root = "/workspaces/project";
    const name = `ws-${workspaceDigest(root).slice(0, 20)}`;
    expect(
      isMarked(
        {
          name,
          context: "workspace",
          workspaceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          root,
          agentId: "none",
        },
        "/workspaces",
      ),
    ).toBe(true);
    // The right name with a workspace id that is not an id is not ownership.
    expect(
      isMarked(
        {
          name,
          context: "workspace",
          workspaceId: "not-a-uuid",
          root,
          agentId: "none",
        },
        "/workspaces",
      ),
    ).toBe(false);
    // A scratch session rooted somewhere other than this launch's home is
    // another DevHub's, or another user's.
    expect(
      isMarked(
        {
          name: "scratch",
          context: "global",
          workspaceId: "global",
          root: "/elsewhere",
          agentId: "none",
        },
        "/workspaces",
      ),
    ).toBe(false);
  });
});

describe("configuration", () => {
  it("disables the adapter when the socket selector is passed as an argument", () => {
    // `-L evil` in tmux_args would silently move every session to another
    // socket, so a config containing it disables the runtime outright
    // instead of being filtered into a config nobody asked for.
    expect(isSafeTmuxArgument("-u")).toBe(true);
    expect(isSafeTmuxArgument("-2")).toBe(true);
    expect(isSafeTmuxArgument("-L")).toBe(false);
    const disabled = runtime({
      tmux: { path: "/usr/bin/tmux", basename: "tmux" },
      tmuxArgs: ["-L", "evil"],
    });
    expect(disabled.adapterAvailable).toBe(false);
    const enabled = runtime({
      tmux: { path: "/usr/bin/tmux", basename: "tmux" },
      tmuxArgs: ["-u"],
    });
    expect(enabled.adapterAvailable).toBe(true);
  });

  it("refuses a socket name that is not one", () => {
    expect(isValidSocketName("devhub")).toBe(true);
    expect(isValidSocketName("dev-hub_1.0")).toBe(true);
    for (const invalid of ["", "dev/hub", "dev hub", "a".repeat(65)]) {
      expect(isValidSocketName(invalid)).toBe(false);
      expect(() => socketName(invalid)).toThrow();
    }
    expect(runtime({ socket: "dev/hub" }).adapterAvailable).toBe(false);
  });

  it("accepts numeric version suffixes but rejects versions before 3.3", () => {
    for (const version of ["3.3", "3.7b", "4.0"]) {
      const [major, minor] = version.split(".").map(parseNumericPrefix);
      expect(major > 3 || (major === 3 && minor >= 3)).toBe(true);
    }
    const [major, minor] = "3.2".split(".").map(parseNumericPrefix);
    expect(major < 3 || (major === 3 && minor < 3)).toBe(true);
    expect(parseNumericPrefix("next")).toBe(0);
  });
});

describe("the required terminal set", () => {
  it("is rebuilt from the snapshot alone and always contains Scratch", () => {
    const set = runtime({}).requiredTerminalSet([
      {
        workspaceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        canonicalPath: "/workspaces/one",
      },
    ]);
    expect(set.sessions[0]).toEqual({
      kind: "scratch",
      sessionName: "scratch",
    });
    expect(set.sessions[1]).toEqual({
      kind: "workspace",
      workspaceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      sessionName: `ws-${workspaceDigest("/workspaces/one").slice(0, 20)}`,
    });
    expect(() =>
      runtime({}).requiredTerminalSet([
        { workspaceId: "not-a-uuid", canonicalPath: "/workspaces/one" },
      ]),
    ).toThrow();
    // A set with no Scratch could not describe a running DevHub.
    expect(() => requiredTerminalSet([])).toThrow();
  });

  it("refuses a preflight whose counts contradict its state", () => {
    const socket = socketName("devhub");
    expect(terminalPreflight(socket, "target_absent", 0, 0).state).toBe(
      "target_absent",
    );
    expect(() => terminalPreflight(socket, "target_absent", 1, 0)).toThrow();
    expect(() =>
      terminalPreflight(socket, "target_devhub_empty", 1, 0),
    ).toThrow();
  });
});

describe("inspection", () => {
  it("projects a provider failure as unknown, never as clean", async () => {
    // Fail-closed: an unverified terminal must never look empty to a close
    // confirmation, or the viewer loses work to a dialog that said "clean".
    const inspection = await runtime({}).inspect(SCRATCH_TARGET);
    expect(inspection.process.kind).toBe("unknown");
    expect(
      inspection.process.kind === "unknown"
        ? inspection.process.diagnostic
        : undefined,
    ).toBe("close_terminal_unknown");
    // And the provider's own words come with it. The category alone was all
    // a close confirmation could draw, which for a Workspace on another
    // machine was three rows of "Could not verify terminal state" and no
    // way to tell a refusing tmux from an unreachable host.
    expect(
      inspection.process.kind === "unknown"
        ? inspection.process.reason
        : undefined,
    ).toContain("tmux");
    expect(inspection.extraPanes.kind).toBe("unknown");
    expect(inspection.extraWindows.kind).toBe("unknown");
  });

  it("still reports cancellation as a failure, not as unknown", async () => {
    const cancel = new CancellationToken();
    cancel.cancel();
    await expect(
      runtime({}).inspect(workspaceTarget("local", "a", "/ws"), cancel),
    ).rejects.toThrowError(
      expect.objectContaining({ code: "cancelled" }) as unknown as Error,
    );
  });
});

describe("the bounded runner", () => {
  // The caps and the over-long rule are the caller's, not the runner's, so
  // every case here states the ones tmux states.
  const limits: ExecLimits = {
    stdoutBytes: MAX_OUTPUT_BYTES,
    stderrBytes: MAX_STDERR_BYTES,
    overflow: { kind: "fail", failure: () => new Error("too much") },
  };

  it("checks cancellation and the deadline before spawning anything", async () => {
    const expired = OperationDeadline.in(0);
    expect(() =>
      runBounded(
        { file: "not-spawned", args: [], cwd: ".", env: {} },
        expired,
        new CancellationToken(),
        limits,
      ),
    ).toThrowError(
      expect.objectContaining({ code: "timed_out" }) as unknown as Error,
    );

    const cancelled = new CancellationToken();
    cancelled.cancel();
    expect(() =>
      runBounded(
        { file: "not-spawned", args: [], cwd: ".", env: {} },
        OperationDeadline.in(1_000),
        cancelled,
        limits,
      ),
    ).toThrowError(
      expect.objectContaining({ code: "cancelled" }) as unknown as Error,
    );
  });

  it("hands no output to its caller once it has settled", async () => {
    // A child that never stops talking, cancelled: what it still had in its
    // pipe when it was killed arrives after the caller has its answer, and
    // a caller that reads output as state (a sign-in's prompt) would be
    // moved by it.
    const cancel = new CancellationToken();
    let settled = false;
    let late = 0;
    const run = runBounded(
      {
        file: "/bin/sh",
        args: ["-c", "while :; do echo talking >&2; done"],
        cwd: ".",
        env: {},
      },
      OperationDeadline.in(10_000),
      cancel,
      { ...limits, stderrBytes: 256 * 1024 * 1024 },
      undefined,
      () => {
        if (settled) late += 1;
      },
    ).catch((error: unknown) => error);
    await new Promise((resolve) => setTimeout(resolve, 100));
    cancel.cancel();
    const outcome = await run;
    settled = true;
    expect(outcome).toEqual(expect.objectContaining({ code: "cancelled" }));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(late).toBe(0);
  });

  it("reports a missing executable as unavailable, not as a failure", async () => {
    await expect(
      runBounded(
        {
          file: join(SCRATCH_ROOT, "no-such-program"),
          args: [],
          cwd: ".",
          env: {},
        },
        OperationDeadline.in(2_000),
        new CancellationToken(),
        limits,
      ),
    ).rejects.toThrowError(
      expect.objectContaining({ code: "unavailable" }) as unknown as Error,
    );
  });

  it("gives the next command a full budget once one has answered", async () => {
    // The budget is a watchdog on silence, not a ration of commands. An
    // attach runs a sequence of these; a cold start with several Agents
    // ran hundreds, every one of them answering in milliseconds, and the
    // operation still failed as "the terminal runtime did not answer in
    // time".
    //
    // The clock is the test's: each command starts with 6 s of a 10 s
    // budget gone, three of them 18 s in all, so only a budget given back
    // by each answer lets the last one run. The 4 s left to each is real
    // time, for a loaded machine to spawn `echo` in.
    const deadline = OperationDeadline.in(10_000);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      for (let round = 0; round < 3; round += 1) {
        vi.setSystemTime(Date.now() + 6_000);
        const output = await runBounded(
          {
            file: "/bin/echo",
            args: [String(round)],
            cwd: SCRATCH_ROOT,
            env: { PATH: "/usr/bin:/bin" },
          },
          deadline,
          new CancellationToken(),
          limits,
        );
        expect(output.success).toBe(true);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("still times out a command that goes quiet for the whole budget", async () => {
    await expect(
      runBounded(
        {
          file: "/bin/sleep",
          args: ["5"],
          cwd: SCRATCH_ROOT,
          env: { PATH: "/usr/bin:/bin" },
        },
        OperationDeadline.in(200),
        new CancellationToken(),
        limits,
      ),
    ).rejects.toThrowError(
      expect.objectContaining({ code: "timed_out" }) as unknown as Error,
    );
  });

  it("collects a real child's output within the budget", async () => {
    const output = await runBounded(
      {
        file: "/bin/echo",
        args: ["devhub"],
        cwd: SCRATCH_ROOT,
        env: { PATH: "/usr/bin:/bin" },
      },
      OperationDeadline.in(5_000),
      new CancellationToken(),
      limits,
    );
    expect(output.success).toBe(true);
    expect(output.stdout.toString("utf8")).toBe("devhub\n");
  });
});

describe("provider output parsing", () => {
  it("refuses malformed records rather than using part of them", () => {
    expect(parseLines(Buffer.from("a\nb\r\n\nc\n"))).toEqual(["a", "b", "c"]);
    expect(() => parseLines(Buffer.from("a\0b"))).toThrow();
    expect(() => parseLines(Buffer.from(`${"x".repeat(4097)}\n`))).toThrow();
  });

  it("keeps a newline inside one option value", () => {
    expect(parseOptionValue(Buffer.from("/workspaces/a\nb\n"))).toBe(
      "/workspaces/a\nb",
    );
    // tmux always terminates the value; output without it is truncated.
    expect(() => parseOptionValue(Buffer.from("/workspaces"))).toThrow();
    expect(() => parseOptionValue(Buffer.from("/works\0paces\n"))).toThrow();
  });

  it("reads a listing by its record separator, not by tmux's newline", () => {
    const field = "\u001f";
    const record = "\u001e";
    const listing =
      `scratch${field}global${field}/a${record}\n` +
      `ws${field}${field}/x\ny${record}\n`;
    expect(parseRecords(Buffer.from(listing), 3)).toEqual([
      ["scratch", "global", "/a"],
      // A value containing a newline stays one field of one record, and
      // an unset marker is the empty string rather than a missing field.
      ["ws", "", "/x\ny"],
    ]);
    // A record of the wrong width, and a listing that stops mid-record, are
    // malformed answers rather than partial ones.
    expect(() =>
      parseRecords(Buffer.from(`a${field}b${record}\n`), 3),
    ).toThrow();
    expect(() =>
      parseRecords(Buffer.from(`a${field}b${field}c\n`), 3),
    ).toThrow();
    expect(parseRecords(Buffer.from(""), 3)).toEqual([]);
  });
});

describe("executable resolution", () => {
  it("looks a bare name up in absolute PATH entries only", () => {
    const context = {
      home: SCRATCH_ROOT,
      environment: { PATH: `relative/bin:${""}:/bin` },
    };
    expect(resolveExecutable(context, "echo")?.basename).toBe("echo");
    expect(
      resolveExecutable(context, "definitely-not-a-program"),
    ).toBeUndefined();
    // A relative path with a separator is never resolved against the
    // process's own working directory.
    expect(resolveExecutable(context, "bin/echo")).toBeUndefined();
    expect(resolveExecutable(context, "")).toBeUndefined();
    // The resolved path is canonical: on a merged-/usr Linux /bin/echo is
    // /usr/bin/echo.
    expect(resolveExecutable(context, "/bin/echo")?.path).toBe(
      realpathSync("/bin/echo"),
    );
  });
});

describe("the operation gate", () => {
  it("excludes ordinary operations during a transition and honours cancellation", async () => {
    const gate = runtime({});
    const transition = await gate.beginTransition();
    const cancel = new CancellationToken();
    const waiting = gate.acquireOperation(cancel);
    let settled = false;
    void waiting.then(
      () => (settled = true),
      () => (settled = true),
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
    // A socket transition must be able to inventory the old socket without
    // an ordinary operation creating a session on it underneath.
    expect(settled).toBe(false);

    cancel.cancel();
    await expect(waiting).rejects.toThrowError(
      expect.objectContaining({ code: "cancelled" }) as unknown as Error,
    );

    transition();
    const release = await gate.acquireOperation(new CancellationToken());
    release();
  });

  it("lets a transition wait for the operations already running", async () => {
    const gate = runtime({});
    const release = await gate.acquireOperation(new CancellationToken());
    let acquired = false;
    const transition = gate.beginTransition().then((done) => {
      acquired = true;
      return done;
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(acquired).toBe(false);
    release();
    (await transition)();
    expect(acquired).toBe(true);
  });
});

describe("scratch directories", () => {
  it("are created inside the repository, never in the OS temp directory", () => {
    const directory = mkdtempSync(join(SCRATCH_ROOT, "probe-"));
    created.push(directory);
    expect(directory.startsWith(SCRATCH_ROOT)).toBe(true);
  });
});

describe("what a failed tmux client says about its server", () => {
  const reach = (stderr: string) => serverReach(Buffer.from(stderr, "utf8"));

  /**
   * Everything read as `reached` is a foreign server to a marker probe and
   * refuses the socket, so each of these sentences is one way DevHub could
   * declare its own tmux somebody else's.
   */
  it("covers every way tmux says the server is gone", () => {
    for (const stderr of [
      "no server running on /tmp/tmux-501/devhub",
      "error connecting to /tmp/tmux-501/devhub (No such file or directory)",
    ]) {
      expect(reach(`${stderr}\n`)).toEqual({ kind: "no_server" });
    }
  });

  /**
   * The client connected and the server went away under it: no server now,
   * but one was there — the end DevHub gave it, or a death, which the
   * runtime tells apart and reports.
   */
  it("reads a server that went away under the client as lost, not absent", () => {
    expect(reach("server exited unexpectedly\n")).toEqual({
      kind: "server_lost",
    });
  });

  /**
   * The case that used to be a conflict: a `TMUX_TMPDIR` deep enough that
   * the socket's path does not fit in a socket address. There is no server
   * on the other end to be another DevHub's.
   */
  it("names a socket path too long for a socket address, with its length and the fix", () => {
    const path = `/private/tmp/${"a".repeat(90)}/tmux-501/devhub`;
    for (const stderr of [
      `error connecting to ${path} (File name too long)\n`,
      // What a server that could not bind the socket says instead.
      `error creating ${path} (File name too long)\n`,
    ]) {
      const answer = reach(stderr);
      expect(answer.kind).toBe("socket_unusable");
      if (answer.kind !== "socket_unusable") return;
      expect(answer.failure.code).toBe("socket_path_too_long");
      expect(answer.failure.detail).toBe(
        `${path} is ${String(Buffer.byteLength(path))} bytes; macOS allows 103 and Linux 107. Set TMUX_TMPDIR to a shorter directory.`,
      );
    }
  });

  it("reads every other socket tmux could not use as that, in tmux's words", () => {
    for (const stderr of [
      "couldn't create directory /tmp/locked/tmux-501 (Permission denied)",
      "error creating /tmp/locked/tmux-501 (Permission denied)",
      "error connecting to /tmp/x/tmux-501/devhub (Permission denied)",
      "error connecting to /tmp/x/tmux-501/devhub (Socket operation on non-socket)",
      "directory /tmp/x/tmux-501 has unsafe permissions",
      "no suitable socket path",
    ]) {
      const answer = reach(`${stderr}\n`);
      expect(answer.kind, stderr).toBe("socket_unusable");
      if (answer.kind !== "socket_unusable") return;
      expect(answer.failure.code).toBe("socket_unusable");
      expect(answer.failure.detail).toBe(
        `tmux could not use its socket: ${stderr}`,
      );
    }
  });

  it("still reads a server that answered as a server", () => {
    for (const stderr of [
      "",
      "can't find session: scratch",
      "lost server",
      "unknown command: show-options",
    ]) {
      expect(reach(stderr)).toEqual({ kind: "reached" });
    }
  });

  it("reads the last line, which is the one tmux stopped on", () => {
    expect(
      reach(
        "/home/alice/.tmux.conf:3: unknown option: foo\nno server running on /tmp/tmux-501/devhub\n",
      ),
    ).toEqual({ kind: "no_server" });
  });
});

/**
 * What a failure is *called* when it reaches a person.
 *
 * This is the one place a provider-level reason becomes the wire's vocabulary,
 * so it is the one place a condition can be given the wrong name — and a wrong
 * name here is expensive in a way a wrong message usually is not. Somebody told
 * "the terminal runtime is unavailable" goes and looks at tmux. If what
 * actually happened is that their worktree folder was removed, or that a
 * command ran out of its three seconds while the runtime answered every other
 * one, they are looking in a place where nothing is wrong.
 */
describe("naming a runtime failure for the person who reads it", () => {
  it("blames the folder, not the runtime, when the root is gone", () => {
    expect(terminalFailureFromPort(portFailure("root_missing")).code).toBe(
      "workspace_root_missing",
    );
    expect(terminalFailureFromPort(portFailure("root_inaccessible")).code).toBe(
      "workspace_root_inaccessible",
    );
  });

  /**
   * Removing a worktree deletes the folder before the workspace it held is
   * closed, so for a moment the workspace is open and its root is not there.
   * A terminal operation landing in that window is what produced the report:
   * an error, on a close that worked, naming the runtime.
   */
  it("does not call a missing folder an unavailable runtime", () => {
    expect(terminalFailureFromPort(portFailure("root_missing")).code).not.toBe(
      "runtime_unavailable",
    );
  });

  it("keeps a timeout apart from a runtime that is not there", () => {
    expect(terminalFailureFromPort(portFailure("timed_out")).code).toBe(
      "runtime_timed_out",
    );
    expect(terminalFailureFromPort(portFailure("unavailable")).code).toBe(
      "runtime_unavailable",
    );
  });

  it("says a version it cannot work with is a version, not an absence", () => {
    expect(terminalFailureFromPort(portFailure("incompatible")).code).toBe(
      "runtime_incompatible",
    );
  });

  /**
   * A socket tmux cannot use is drawn under its own title, never as a
   * conflict: there was no server on the other end to be another DevHub's.
   */
  it("gives a socket tmux cannot use its own title, and calls it the runtime not being there", () => {
    const tooLong = portFailure("socket_path_too_long", {
      detail:
        "/tmp/x/tmux-501/devhub is 120 bytes; macOS allows 103 and Linux 107. Set TMUX_TMPDIR to a shorter directory.",
    });
    expect(tooLong.wire.code).toBe("terminal_socket_path_too_long");
    expect(APP_ERROR_SUMMARY[tooLong.wire.code]).toBe(
      "ターミナルのソケットのパスが長すぎます。",
    );
    expect(tooLong.wire.detail).toBe(tooLong.detail);
    expect(portFailure("socket_unusable").wire.code).toBe(
      "terminal_socket_unusable",
    );
    for (const code of ["socket_path_too_long", "socket_unusable"] as const) {
      const drawn = terminalFailureFromPort(
        portFailure(code, { detail: "which socket, and why" }),
      );
      expect(drawn.code).toBe("runtime_unavailable");
      expect(drawn.summary).toBe("which socket, and why");
    }
  });

  /** Unchanged, and the reason lifecycle code can still tell an abort apart. */
  it("still reports a cancelled operation as a stale target", () => {
    expect(terminalFailureFromPort(portFailure("cancelled")).code).toBe(
      "stale_target",
    );
    expect(terminalFailureFromPort(portFailure("conflict")).code).toBe(
      "session_unavailable",
    );
  });
});

/**
 * What a refused or silent tmux tells the person looking at the pane.
 *
 * Run against a real child, because the whole point is that the argv and the
 * stderr meet at one place: a fake that returned a `CommandOutput` would be
 * asserting the shape of the test's own object.
 */
describe("what a tmux command says when it goes wrong", () => {
  it("names the subcommand, whatever flags come before or after it", () => {
    expect(tmuxSubcommand(["kill-session", "-t", "a"])).toBe("kill-session");
    expect(tmuxSubcommand(["-u", "capture-pane", "-p"])).toBe("capture-pane");
    // A queue is named by the command that says what the queue was for.
    expect(
      tmuxSubcommand(["display-message", "-p", "x", ";", "list-sessions"]),
    ).toBe("display-message");
  });

  it("carries the subcommand and tmux's last word out of a refusal", async () => {
    const runner = runtime({
      tmux: fakeTmux(
        'echo "usage: kill-session [-t target-session]" >&2\n' +
          'echo "can\'t find session: nope" >&2\nexit 1',
      ),
    });
    const output = await runner.runTmux(
      socketName("devhub"),
      ["kill-session", "-t", "nope"],
      SCRATCH_ROOT,
      new CancellationToken(),
      OperationDeadline.in(5_000),
    );
    expect(output.success).toBe(false);
    // The last line, not the first: tmux prints the usage line before the
    // reason it actually stopped.
    expect(output.refusal()).toMatchObject({
      code: "failed",
      detail: "tmux `kill-session` failed: can't find session: nope",
    });
  });

  /**
   * The report this was written for: a socket path too long for a socket
   * address reached the person as a conflict with "another DevHub", because
   * the marker probe read every failure that was not "no server" as a
   * foreign server. The listing now says what tmux said.
   */
  it("reports a socket it could not connect through as that, not as a conflict", async () => {
    const path = `/private/tmp/${"a".repeat(90)}/tmux-501/devhub`;
    for (const [said, code] of [
      [
        `error connecting to ${path} (File name too long)`,
        "socket_path_too_long",
      ],
      [
        "couldn't create directory /tmp/locked/tmux-501 (Permission denied)",
        "socket_unusable",
      ],
    ] as const) {
      const runner = runtime({
        timeoutMs: 5_000,
        tmux: fakeTmux(
          `case " $* " in *" -V "*) echo "tmux 3.4"; exit 0 ;; esac\necho ${JSON.stringify(said)} >&2\nexit 1`,
        ),
      });
      await expect(runner.ptyList([])).rejects.toMatchObject({ code });
      await expect(
        runner.preflight(socketName("devhub")),
      ).rejects.toMatchObject({ code });
    }
  });

  it("still reads a server that refused the marker probe as a conflict", async () => {
    const runner = runtime({
      timeoutMs: 5_000,
      tmux: fakeTmux(
        'case " $* " in *" -V "*) echo "tmux 3.4"; exit 0 ;; esac\necho "unknown command: display-message" >&2\nexit 1',
      ),
    });
    await expect(runner.ptyList([])).rejects.toMatchObject({
      code: "conflict",
    });
    expect((await runner.preflight(socketName("devhub"))).state).toBe(
      "wrong_marker",
    );
  });

  /**
   * A server an older DevHub started with the PATH's tmux keeps that tmux's
   * behaviour under DevHub's own client, so it is refused — named, with the
   * command that stops it — and never driven or stopped by DevHub.
   */
  it("refuses a running server of another tmux version, and stops nothing", async () => {
    const log = join(home(), "argv");
    const runner = runtime({
      timeoutMs: 5_000,
      serverVersion: "3.7c",
      tmux: fakeTmux(
        `echo "$*" >> ${JSON.stringify(log)}\ncase " $* " in *" #{version} "*) echo "3.4"; exit 0 ;; esac\nexit 1`,
      ),
    });
    const refused = runner.preflight(socketName("devhub"));
    await expect(refused).rejects.toMatchObject({ code: "incompatible" });
    await expect(refused).rejects.toMatchObject({
      detail: expect.stringContaining(
        'The tmux server on socket "devhub" is tmux 3.4, not DevHub\'s own 3.7c',
      ),
    });
    await expect(runner.ptyList([])).rejects.toMatchObject({
      code: "incompatible",
    });
    const asked = readFileSync(log, "utf8");
    expect(asked).not.toContain("kill-server");
    expect(asked).not.toContain("kill-session");
    expect(
      terminalFailureFromPort(
        portFailure("incompatible", {
          detail: serverVersionMismatch(
            "devhub",
            "3.4",
            "3.7c",
            "",
            "/a b/tmux",
          ),
        }),
      ).summary,
    ).toContain("`'/a b/tmux' -L devhub kill-server`");
  });

  it("drives a server of its own version, and asks it once", async () => {
    const log = join(home(), "argv");
    const runner = runtime({
      timeoutMs: 5_000,
      serverVersion: "3.7c",
      tmux: fakeTmux(
        `echo "$*" >> ${JSON.stringify(log)}\ncase " $* " in *" #{version} "*) echo "3.7c"; exit 0 ;; esac\necho "unknown command: display-message" >&2\nexit 1`,
      ),
    });
    expect((await runner.preflight(socketName("devhub"))).state).toBe(
      "wrong_marker",
    );
    await runner.preflight(socketName("devhub"));
    expect(
      readFileSync(log, "utf8")
        .split("\n")
        .filter((line) => line.includes("#{version}")),
    ).toHaveLength(1);
  });

  /**
   * DevHub's build is the release plus the fixes it carries; a server an
   * earlier DevHub started from the release itself behaves as the release
   * does, so it is driven, not refused. Another release still is.
   */
  it("drives a server of its release built without DevHub's fixes", async () => {
    const answering = (version: string) =>
      runtime({
        timeoutMs: 5_000,
        serverVersion: "3.7c+devhub.1",
        tmux: fakeTmux(
          `case " $* " in *" #{version} "*) echo "${version}"; exit 0 ;; esac\necho "unknown command: display-message" >&2\nexit 1`,
        ),
      });
    expect(
      (await answering("3.7c").preflight(socketName("devhub"))).state,
    ).toBe("wrong_marker");
    await expect(
      answering("3.4").preflight(socketName("devhub")),
    ).rejects.toMatchObject({
      code: "incompatible",
      detail: expect.stringContaining(
        "is tmux 3.4, not DevHub's own 3.7c+devhub.1",
      ),
    });
    expect(tmuxRelease("3.7c+devhub.1")).toBe("3.7c");
    expect(tmuxRelease("3.7c")).toBe("3.7c");
  });

  /**
   * A server that dies takes every terminal and Agent on it, and the next
   * thing opened starts a new, empty one: without a word, the loss would
   * look like nothing at all. Not every server going away is a death,
   * though: no server yet is not, nor the end DevHub itself gave it.
   */
  it("says so when the server it was using dies, and only then", async () => {
    const reported: { failure: unknown; what: string }[] = [];
    const answering = (said: string) =>
      runtime({
        timeoutMs: 5_000,
        tmux: fakeTmux(`echo ${JSON.stringify(said)} >&2\nexit 1`),
        reportAnomaly: (failure, what) => reported.push({ failure, what }),
      });
    const run = (said: string, ...args: string[]) =>
      answering(said).runTmux(
        socketName("devhub"),
        args,
        SCRATCH_ROOT,
        new CancellationToken(),
        OperationDeadline.in(5_000),
      );

    const lost = await run("server exited unexpectedly", "list-sessions");
    expect(lost).toMatchObject({ noServer: true, serverLost: true });
    expect(reported).toHaveLength(1);
    expect(reported[0]?.what).toBe(
      'Keeping the terminal server on socket "devhub" running',
    );
    expect(String(reported[0]?.failure)).toContain(
      'The tmux server on socket "devhub" ended unexpectedly while DevHub was using it',
    );

    reported.length = 0;
    expect(
      await run("no server running on /tmp/tmux-501/devhub", "list-sessions"),
    ).toMatchObject({ noServer: true, serverLost: false });
    await run("server exited unexpectedly", "kill-session", "-t", "x");
    expect(reported).toHaveLength(0);

    // Ending the last session ends the server, a moment after the kill
    // answers: the command after it may see the server go. Until a command
    // there succeeds again, that is DevHub's own end, not a death.
    const shared = runtime({
      timeoutMs: 5_000,
      tmux: fakeTmux(
        `case "$*" in *kill-session*) exit 0 ;; *has-session*) exit 0 ;; esac\necho "server exited unexpectedly" >&2\nexit 1`,
      ),
      reportAnomaly: (failure, what) => reported.push({ failure, what }),
    });
    const on = (...args: string[]) =>
      shared.runTmux(
        socketName("devhub"),
        args,
        SCRATCH_ROOT,
        new CancellationToken(),
        OperationDeadline.in(5_000),
      );
    await on("kill-session", "-t", "x");
    await on("list-sessions");
    expect(reported).toHaveLength(0);
    await on("has-session", "-t", "y");
    await on("list-sessions");
    expect(reported).toHaveLength(1);

    expect(
      serverDiedDetail("devhub", ["devhub-pty", "scratch"], "list-sessions"),
    ).toBe(
      'The tmux server on socket "devhub" ended unexpectedly while DevHub was using it ("server exited unexpectedly", under `list-sessions`); the 2 session(s) it held when DevHub last listed them ended with it: devhub-pty, scratch. Every terminal and Agent that ran there has ended. DevHub starts a new server for what is opened next.',
    );
  });

  it("says which command fell silent, and how long DevHub waited", async () => {
    await expect(
      runtime({ tmux: fakeTmux("sleep 5") }).runTmux(
        socketName("devhub"),
        ["list-sessions", "-F", "#{session_name}"],
        SCRATCH_ROOT,
        new CancellationToken(),
        OperationDeadline.in(200),
      ),
    ).rejects.toMatchObject({
      code: "timed_out",
      detail: "tmux `list-sessions` did not answer within 0.2 s",
    });
  });

  it("keeps a malformed answer's own words, which name no command", () => {
    // Nothing tmux said is involved: it answered, and the answer was not a
    // shape DevHub asked for. So the sentence is about the shape.
    let thrown: unknown;
    try {
      parseRecords(Buffer.from("one\u001ftwo\n"), 2);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({
      code: "failed",
      detail:
        "DevHub could not read what tmux answered: it had an unterminated record.",
    });
  });
});

/**
 * A tmux client sends its command as one message of at most
 * `TMUX_COMMAND_LIMIT` bytes, and an orchestrator's charter alone is over
 * three times that. The reproduction: a leader's `new-session` was 56,877
 * bytes and tmux refused it as `command too long`.
 */
describe("a command too long for tmux", () => {
  /**
   * A Claude argv with a prompt over 64 KiB inline — a charter with a
   * `worker_guide`, as a leader's was before it became a file: under the
   * 128 KiB `exec` takes for one argument (`EXEC_ARGUMENT_LIMIT`).
   */
  function leaderArgs(): readonly string[] {
    const guide = `指示 'quoted' "double" $HOME \\ \`tick\`\n`.repeat(500);
    const prompt = charterFor("fork", guide);
    expect(Buffer.byteLength(prompt)).toBeGreaterThan(64 * 1024);
    return ["--model", "opus", "--append-system-prompt", prompt];
  }

  it("counts what the client sends: each argument's UTF-8 bytes and its NUL", () => {
    expect(tmuxCommandBytes([])).toBe(0);
    expect(tmuxCommandBytes(["new-session", "-d"])).toBe(12 + 3);
    expect(tmuxCommandBytes(["指示"])).toBe(7);
  });

  it("is a session command as a script, whatever its size, run byte for byte", () => {
    const args = leaderArgs();
    expect(tmuxCommandBytes(args)).toBeGreaterThan(4 * TMUX_COMMAND_LIMIT);
    const directory = home();
    const script = join(directory, "launch");
    writeFileSync(
      script,
      launchScriptText({
        file: "/bin/sh",
        args: ["-c", 'printf "%s\\0" "$$" "$@"', "leader", ...args],
        env: {},
      }),
      { mode: 0o600 },
    );
    const printed = execFileSync("/bin/sh", [script]).toString("utf8");
    const [pid, ...received] = printed.split("\0").slice(0, -1);
    expect(received).toEqual(args);
    expect(Number(pid)).toBeGreaterThan(0);
    // It removes itself as it runs: none of the argv stays on disk.
    expect(existsSync(script)).toBe(false);
  });

  it("is refused by DevHub, with its size and the limit, before tmux is run", async () => {
    const ran = join(home(), "ran");
    const runner = runtime({
      timeoutMs: 5_000,
      tmux: fakeTmux(`: > ${JSON.stringify(ran)}`),
    });
    const command = ["set-option", "-g", "@x"];
    const fits = "a".repeat(TMUX_COMMAND_LIMIT - tmuxCommandBytes(command) - 1);
    const at = await runner.runTmux(
      socketName("devhub"),
      [...command, fits],
      SCRATCH_ROOT,
      new CancellationToken(),
      OperationDeadline.in(5_000),
    );
    expect(at.success).toBe(true);
    rmSync(ran);
    const over = [...command, `${fits}a`];
    await expect(
      runner.runTmux(
        socketName("devhub"),
        over,
        SCRATCH_ROOT,
        new CancellationToken(),
        OperationDeadline.in(5_000),
      ),
    ).rejects.toMatchObject({
      code: "failed",
      detail: `tmux \`set-option\` would be ${TMUX_COMMAND_LIMIT + 1} bytes, over the ${TMUX_COMMAND_LIMIT} bytes a tmux command can carry, so DevHub did not send it`,
    });
    expect(existsSync(ran)).toBe(false);
  });
});

describe("a session command with no arguments", () => {
  it("is a line for the pane's shell, as tmux runs one", () => {
    const exec = (command: Parameters<typeof launchScriptText>[0]) =>
      launchScriptText(command).split("\n").at(-2);
    expect(exec({ file: "x --flag", args: [], env: {} })).toBe(
      `exec "$SHELL" -c 'x --flag'`,
    );
    expect(exec({ file: "/bin/x", args: ["a b"], env: {} })).toBe(
      `exec '/bin/x' 'a b'`,
    );
  });
});

describe("a launch script that cannot remove itself", () => {
  it("says so and stops, rather than run with its argv on disk", () => {
    const directory = home();
    const script = join(directory, "launch");
    const ran = join(directory, "ran");
    writeFileSync(
      script,
      launchScriptText({
        file: "/bin/sh",
        args: ["-c", `: > '${ran}'`],
        env: {},
      }),
      { mode: 0o600 },
    );
    // No `rm` on this PATH: the removal cannot happen.
    const answer = spawnSync("/bin/sh", [script], {
      env: { PATH: join(directory, "nothing") },
      encoding: "utf8",
    });
    expect(answer.status).not.toBe(0);
    expect(answer.stderr).toContain(
      `DevHub could not remove its launch script ${script}, so it did not start the command`,
    );
    expect(existsSync(ran)).toBe(false);
  });
});

describe("a launch script with secrets", () => {
  const VALUE = "sk-test-DEVHUB-secret-value";

  /** The script for a command that prints `$KEY_VAR`, and where it printed. */
  function launch(location: { kind: "file"; path: string }) {
    const directory = home();
    const script = join(directory, "launch");
    const out = join(directory, "out");
    const text = launchScriptText({
      file: "/bin/sh",
      args: ["-c", `printf '%s' "$KEY_VAR" > '${out}'`],
      env: {},
      secrets: { KEY_VAR: location },
    });
    writeFileSync(script, text, { mode: 0o600 });
    return { script, out, text };
  }

  function secretFile(mode: number): string {
    const path = join(home(), "cursor-api-key");
    writeFileSync(path, `${VALUE}\n`, { mode });
    chmodSync(path, mode);
    return path;
  }

  it("reads one from the store's file just before the program, and holds only where it is", () => {
    const path = secretFile(0o600);
    const { script, out, text } = launch({ kind: "file", path });
    expect(text).not.toContain(VALUE);
    expect(text).toContain(path);
    const answer = spawnSync("/bin/sh", [script], { encoding: "utf8" });
    expect(answer.stderr).toBe("");
    expect(answer.status).toBe(0);
    expect(readFileSync(out, "utf8")).toBe(VALUE);
    expect(existsSync(script)).toBe(false);
  });

  it("refuses a file anyone else could read, and never starts the program", () => {
    const path = secretFile(0o644);
    const { script, out } = launch({ kind: "file", path });
    const answer = spawnSync("/bin/sh", [script], { encoding: "utf8" });
    expect(answer.status).not.toBe(0);
    expect(answer.stderr).toContain(
      `DevHub could not read KEY_VAR from the file ${path}: it is not a 0600 file of this login's own, so it did not start the command`,
    );
    expect(answer.stderr).not.toContain(VALUE);
    expect(existsSync(out)).toBe(false);
  });

  it("refuses a secret that is not there, or is empty", () => {
    const missing = join(home(), "absent");
    for (const path of [missing, secretFile(0o600)]) {
      if (path !== missing) writeFileSync(path, "");
      const { script, out } = launch({ kind: "file", path });
      const answer = spawnSync("/bin/sh", [script], { encoding: "utf8" });
      expect(answer.status).not.toBe(0);
      expect(answer.stderr).toContain(
        `DevHub could not read KEY_VAR from the file ${path}`,
      );
      expect(existsSync(out)).toBe(false);
    }
  });

  it("reads a Keychain item with `security`, by its service only", () => {
    // Not run here: this machine has no Keychain. The line is what runs on a Mac.
    const text = launchScriptText({
      file: "/bin/x",
      args: ["a"],
      env: {},
      secrets: {
        KEY_VAR: { kind: "keychain", service: "devhub.cursor-api-key" },
      },
    });
    expect(text.split("\n").slice(1, 3)).toEqual([
      `KEY_VAR=$(/usr/bin/security find-generic-password -s 'devhub.cursor-api-key' -w) && [ -n "$KEY_VAR" ] || { echo 'DevHub could not read KEY_VAR from the Keychain item devhub.cursor-api-key, so it did not start the command' >&2; exit 1; }`,
      "export KEY_VAR",
    ]);
  });

  it("refuses a variable name a shell cannot export", () => {
    expect(() =>
      launchScriptText({
        file: "/bin/x",
        args: [],
        env: {},
        secrets: { "A;B": { kind: "file", path: "/p" } },
      }),
    ).toThrow("is not a name a shell can export");
  });
});
