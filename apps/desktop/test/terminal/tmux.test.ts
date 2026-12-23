/**
 * The tmux runtime's seams, without a tmux server.
 *
 * Version acceptance, config precedence, and what a refused or silent tmux is
 * said to be. The tests that need a real server are the `*.real.test.ts` here.
 */

import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  OperationDeadline,
  parseRecords,
  serverReach,
} from "../../src/main/terminal/command";
import {
  isSafeTmuxArgument,
  isValidSocketName,
} from "../../src/model/configTables/runtimes";
import {
  CancellationToken,
  portFailure,
  socketName,
  terminalPreflight,
} from "../../src/main/terminal/ports";
import { terminalFailureFromPort } from "../../src/main/terminal/surfaces";
import {
  TMUX_COMMAND_LIMIT,
  tmuxCommandBytes,
  tmuxSubcommand,
} from "../../src/main/terminal/tmuxClient";
import { TmuxTerminalRuntime } from "../../src/main/terminal/tmux";
import {
  serverVersionMismatch,
  tmuxRelease,
} from "../../src/main/terminal/tmuxServer";
import { launchScriptText } from "../../src/main/terminal/launchScripts";
import { SCRATCH_ROOT, scratchHomes } from "./scratch";
import { charterFor } from "../../src/main/orchestrator/orchestratorCharter";
import { errorWire } from "../../src/model/failure";
import { bothRead } from "../../src/model/refusal";

const { home, remove } = scratchHomes("tmux-unit");
afterEach(remove);

function runtime(overrides: {
  home?: string;
  tmux?: { path: string; basename: string };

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
    historyLines: () => 2000,
    named: () => ({ workspaces: new Set(), agents: new Set() }),
    context: {
      home: root,
      environment: overrides.environment ?? { PATH: "/usr/bin:/bin" },
    },
    tmux:
      overrides.tmux === undefined
        ? {
            kind: "unavailable",
            reason: bothRead(
              "DevHub could not find 'tmux' on PATH (looked in: /usr/bin, /bin).",
            ),
          }
        : { kind: "resolved", value: overrides.tmux },
    shell: () => "",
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

/** A fake tmux's answer for a server that does not carry DevHub's mark. */
const UNMARKED = "printf 'server-look\\037\\03742\\036\\n'";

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
});

describe("a socket's preflight", () => {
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
      expect(answer.failure.reason?.message).toBe(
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
      expect(answer.failure.reason?.message).toBe(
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
 * What a refused or silent tmux tells the person looking at the pane.
 *
 * Run against a real child, because the whole point is that the argv and the
 * stderr meet at one place: a fake that returned an `ExecResult` would be
 * asserting the shape of the test's own object.
 */
describe("what a tmux command says when it goes wrong", () => {
  it("names the subcommand, whatever flags come before or after it", () => {
    expect(tmuxSubcommand(["kill-session", "-t", "a"])).toBe("kill-session");
    expect(tmuxSubcommand(["-u", "capture-pane", "-p"])).toBe("capture-pane");
    // A queue is named by the command that says what the queue was for.
    // Not by an option set for it in the same queue.
    expect(
      tmuxSubcommand([
        ...["set-option", "-g", "history-limit", "2000", ";"],
        ...["new-session", "-d", ";", "set-option", "@a", "1"],
      ]),
    ).toBe("new-session");
    expect(tmuxSubcommand(["set-option", "@a", "1"])).toBe("set-option");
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
    const output = await runner.client.run(
      socketName("devhub"),
      ["kill-session", "-t", "nope"],
      new CancellationToken(),
      OperationDeadline.in(5_000),
    );
    expect(output.success).toBe(false);
    // The last line, not the first: tmux prints the usage line before the
    // reason it actually stopped.
    expect(output.refusal()).toMatchObject({
      code: "failed",
      reason: {
        message: "tmux `kill-session` failed: can't find session: nope",
        shown:
          "tmux の kill-session が失敗しました（tmux: can't find session: nope）。",
      },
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
      await expect(runner.ptyList()).rejects.toMatchObject({ code });
      await expect(
        runner.owned.preflight(socketName("devhub")),
      ).rejects.toMatchObject({ code });
    }
  });

  it("says tmux's own words of a server that did not answer, which is nobody's yet", async () => {
    const runner = runtime({
      timeoutMs: 5_000,
      tmux: fakeTmux(
        'case " $* " in *" -V "*) echo "tmux 3.4"; exit 0 ;; esac\necho "unknown command: display-message" >&2\nexit 1',
      ),
    });
    const words = {
      code: "failed",
      reason: {
        shown: expect.stringContaining(
          "unknown command: display-message",
        ) as string,
      },
    };
    await expect(runner.ptyList()).rejects.toMatchObject(words);
    await expect(
      runner.owned.preflight(socketName("devhub")),
    ).rejects.toMatchObject(words);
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
    const refused = runner.owned.preflight(socketName("devhub"));
    await expect(refused).rejects.toMatchObject({ code: "incompatible" });
    await expect(refused).rejects.toMatchObject({
      reason: {
        message: expect.stringContaining(
          'The tmux server on socket "devhub" is tmux 3.4, not DevHub\'s own 3.7c',
        ) as string,
      },
    });
    await expect(runner.ptyList()).rejects.toMatchObject({
      code: "incompatible",
    });
    const asked = readFileSync(log, "utf8");
    expect(asked).not.toContain("kill-server");
    expect(asked).not.toContain("kill-session");
    expect(
      terminalFailureFromPort(
        portFailure("incompatible", {
          reason: serverVersionMismatch(
            "devhub",
            "3.4",
            "3.7c",
            {},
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
        `echo "$*" >> ${JSON.stringify(log)}\ncase " $* " in *" #{version} "*) echo "3.7c"; exit 0 ;; esac\n${UNMARKED}`,
      ),
    });
    expect((await runner.owned.preflight(socketName("devhub"))).state).toBe(
      "wrong_marker",
    );
    await runner.owned.preflight(socketName("devhub"));
    expect(
      readFileSync(log, "utf8")
        .split("\n")
        .filter((line) => line.includes("#{version}")),
    ).toHaveLength(1);
  });

  it("asks the server that comes after the one it accepted, however that one went", async () => {
    const running = join(home(), "running");
    const runner = runtime({
      timeoutMs: 5_000,
      serverVersion: "3.7c",
      tmux: fakeTmux(
        `v=$(cat ${JSON.stringify(running)})\n[ -n "$v" ] || { echo "no server running on /tmp/tmux-501/devhub" >&2; exit 1; }\ncase " $* " in *" #{version} "*) echo "$v"; exit 0 ;; esac\n${UNMARKED}`,
      ),
    });
    const preflight = async () =>
      (await runner.owned.preflight(socketName("devhub"))).state;
    writeFileSync(running, "3.7c");
    expect(await preflight()).toBe("wrong_marker");
    writeFileSync(running, "");
    expect(await preflight()).toBe("target_absent");
    writeFileSync(running, "3.4");
    await expect(preflight()).rejects.toMatchObject({ code: "incompatible" });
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
          `case " $* " in *" #{version} "*) echo "${version}"; exit 0 ;; esac\n${UNMARKED}`,
        ),
      });
    expect(
      (await answering("3.7c").owned.preflight(socketName("devhub"))).state,
    ).toBe("wrong_marker");
    await expect(
      answering("3.4").owned.preflight(socketName("devhub")),
    ).rejects.toMatchObject({
      code: "incompatible",
      reason: {
        message: expect.stringContaining(
          "is tmux 3.4, not DevHub's own 3.7c+devhub.1",
        ) as string,
      },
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
      answering(said).client.run(
        socketName("devhub"),
        args,
        new CancellationToken(),
        OperationDeadline.in(5_000),
      );

    const lost = await run("server exited unexpectedly", "list-sessions");
    expect(lost).toMatchObject({ noServer: true, serverLost: true });
    expect(reported).toHaveLength(1);
    // As the notice draws it (`appController.ts`): the person's words whole.
    expect(errorWire(reported[0]?.failure, reported[0]?.what)).toMatchObject({
      summary: "ターミナル用の tmux サーバーが予期せず終了しました。",
      detail:
        "そこで動いていたターミナルとエージェントは、すべて終了しました。次に開いたものは、新しいサーバーで動きます。",
      technical: expect.stringContaining(
        'The tmux server on socket "devhub" ended unexpectedly while DevHub was using it ("server exited unexpectedly", under `list-sessions`)',
      ) as string,
    });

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
      shared.client.run(
        socketName("devhub"),
        args,
        new CancellationToken(),
        OperationDeadline.in(5_000),
      );
    await on("kill-session", "-t", "x");
    await on("list-sessions");
    expect(reported).toHaveLength(0);
    await on("has-session", "-t", "y");
    await on("list-sessions");
    expect(reported).toHaveLength(1);
  });

  it("says a server's death once, however many see it go, and the next one's again", async () => {
    const reported: unknown[] = [];
    const up = join(home(), "up");
    const runner = runtime({
      timeoutMs: 5_000,
      tmux: fakeTmux(
        `[ -e ${JSON.stringify(up)} ] && exit 0\necho "server exited unexpectedly" >&2\nexit 1`,
      ),
      reportAnomaly: (failure) => reported.push(failure),
    });
    const see = async () => {
      const at = runner.server.calls(
        socketName("devhub"),
        new CancellationToken(),
      );
      await Promise.all([at.run(["list-sessions"]), at.run(["list-panes"])]);
      expect(runner.server.streamLost("server exited unexpectedly")).toBe(true);
    };
    await see();
    expect(reported).toHaveLength(1);
    writeFileSync(up, "");
    await runner.server
      .calls(socketName("devhub"), new CancellationToken())
      .run(["list-sessions"]);
    rmSync(up);
    await see();
    expect(reported).toHaveLength(2);
  });

  it("says which command fell silent, and how long DevHub waited", async () => {
    await expect(
      runtime({ tmux: fakeTmux("sleep 5") }).client.run(
        socketName("devhub"),
        ["list-sessions", "-F", "#{session_name}"],
        new CancellationToken(),
        OperationDeadline.in(200),
      ),
    ).rejects.toMatchObject({
      code: "timed_out",
      reason: { message: "tmux `list-sessions` did not answer within 0.2 s" },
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
      technical:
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
    const guide = `指示 'quoted' "double" $HOME \\ \`tick\`\n`.repeat(1000);
    const prompt = charterFor("fork", "devhub", guide);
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
    const at = await runner.client.run(
      socketName("devhub"),
      [...command, fits],
      new CancellationToken(),
      OperationDeadline.in(5_000),
    );
    expect(at.success).toBe(true);
    rmSync(ran);
    const over = [...command, `${fits}a`];
    await expect(
      runner.client.run(
        socketName("devhub"),
        over,
        new CancellationToken(),
        OperationDeadline.in(5_000),
      ),
    ).rejects.toMatchObject({
      code: "failed",
      technical: `tmux \`set-option\` would be ${TMUX_COMMAND_LIMIT + 1} bytes, over the ${TMUX_COMMAND_LIMIT} bytes a tmux command can carry, so DevHub did not send it`,
    });
    expect(existsSync(ran)).toBe(false);
  });
});
