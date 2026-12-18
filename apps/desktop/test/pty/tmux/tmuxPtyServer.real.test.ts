/**
 * The PTY server on a real tmux (the bundled one, on a socket of the
 * test's own): both halves of the port. The commands (`TmuxPtyServer`):
 * a PTY spawned, listed, typed into every way the port says, sized,
 * signalled, read and ended. The stream (`TmuxMachineStream`, one control
 * client): a watch that starts from an exact snapshot and goes on with the
 * output, input with no round trip through main, and a PTY's end known the
 * moment it comes. And an Agent that runs across a DevHub upgrade — its
 * `ag-` session from the build before, with an owner or from before owners
 * — moved into the PTY session as a window, its pid and its conversation
 * kept.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scratchDirectory } from "../../terminal/scratch";
import { TMUX, killTmuxServer } from "../../tmuxSockets";
import { SessionSweeper } from "../../../src/main/shell/sessionSweep";
import {
  CancellationToken,
  socketName,
} from "../../../src/main/terminal/ports";
import { OperationDeadline } from "../../../src/main/terminal/command";
import { controlArgv } from "../../../src/main/terminal/attachments";
import { TmuxTerminalRuntime } from "../../../src/main/terminal/tmux";
import {
  SCRATCH_SESSION,
  workspaceDigest,
} from "../../../src/main/pty/tmux/legacySessions";
import {
  PROTOCOL_OPTION,
  PROTOCOL_VALUE,
} from "../../../src/main/pty/tmux/serverConfig";
import { takeIn } from "../../../src/main/pane/treeLayout";
import { paneIdsOf } from "../../../src/model/layoutTree";
import { TmuxPtyServer } from "../../../src/main/pty/tmux/tmuxPtyServer";
import { PaneActivityTracker } from "../../../src/main/terminal/paneActivity";
import { TmuxMachineStream } from "../../../src/main/pty/tmux/machineStream";
import { PTY_SESSION } from "../../../src/main/pty/tmux/names";
import type {
  PtyEvent,
  PtyServer,
  PtySpec,
} from "../../../src/main/pty/ptyServer";

const OWNER = "0123456789abcdef0123456789abcdef";
const WORKSPACE = "00000000-0000-4000-8000-0000000000e1";
const AGENT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaae1";
const SECOND = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaae2";
/** An Agent's CLI stand-in: it answers every line, so a conversation shows. */
const ECHOING = {
  file: "/bin/sh",
  args: ["-c", 'while IFS= read -r line; do echo "heard: $line"; done'],
  env: {},
};

/**
 * A machine whose locale is not UTF-8 (an ssh host that carries none): tmux
 * would write each of DevHub's separators as `_` unless DevHub says `-u`.
 */
const NO_UTF8 = { LANG: "C", LC_ALL: "C", LC_CTYPE: "C" };

let sequence = 0;
const sockets: string[] = [];
const children: ChildProcess[] = [];

afterEach(() => {
  for (const child of children.splice(0)) child.kill();
  for (const socket of sockets.splice(0)) killTmuxServer(socket);
});

function place(label: string) {
  sequence += 1;
  const home = realpathSync(scratchDirectory(`pty-${label}`));
  mkdirSync(join(home, "work"), { recursive: true });
  const socket = socketName(`dhpty${String(process.pid)}${String(sequence)}`);
  sockets.push(socket);
  return { home, root: realpathSync(join(home, "work")), socket };
}

type Place = ReturnType<typeof place>;

/** One DevHub's runtime on that server: a launch of DevHub, as it starts. */
function runtimeOn(
  where: Place,
  reportAnomaly?: (failure: unknown, what: string) => void,
) {
  return new TmuxTerminalRuntime({
    ...(reportAnomaly === undefined ? {} : { reportAnomaly }),
    owner: OWNER,
    named: () => ({ workspaces: new Set(), agents: new Set() }),
    context: { home: where.home, environment: { ...process.env, ...NO_UTF8 } },
    tmux: {
      kind: "resolved",
      value: { path: TMUX as string, basename: "tmux" },
    },
    shell: { path: "/bin/sh", basename: "sh" },
    tmuxArgs: [],
    effectiveSocketName: socketName(where.socket),
    timeoutMs: 10_000,
    scratchDirectory: where.home,
  });
}

function agent(where: Place, id = AGENT, keepAfterExit = false): PtySpec {
  return {
    id,
    owner: { kind: "agent", agentId: id },
    workspaceId: WORKSPACE,
    root: where.root,
    command: ECHOING,
    keepAfterExit,
  };
}

/** tmux, outside DevHub: what an older build, or a person, did. */
async function tmux(where: Place, args: readonly string[]): Promise<string> {
  const output = await runtimeOn(where).runTmux(
    socketName(where.socket),
    args,
    where.home,
    new CancellationToken(),
    OperationDeadline.in(10_000),
  );
  if (!output.success)
    throw new Error(`tmux ${args[0] ?? ""}: ${output.stderr.toString("utf8")}`);
  return output.stdout.toString("utf8");
}

/**
 * The server a build before the PTY session left running: DevHub's marker
 * on it, its bootstrap's Scratch session (with the owner of that build, none
 * from a build before owners), and no PTY session yet.
 */
async function olderServer(
  where: Place,
  owner: string | undefined,
): Promise<void> {
  await tmux(where, [
    "new-session",
    "-d",
    "-s",
    SCRATCH_SESSION,
    "-c",
    where.home,
    "--",
    "/bin/sh",
    ";",
    "set-option",
    "-g",
    PROTOCOL_OPTION,
    PROTOCOL_VALUE,
  ]);
  for (const [option, value] of [
    ["@devhub-context", "global"],
    ["@devhub-workspace-id", "global"],
    ["@devhub-root", where.home],
    ["@devhub-agent-id", "none"],
    ...(owner === undefined ? [] : [["@devhub-owner", owner]]),
  ])
    await tmux(where, [
      "set-option",
      "-t",
      `=${SCRATCH_SESSION}:`,
      option!,
      value!,
    ]);
}

/**
 * An Agent's session as the build before the PTY session made it: `ag-<id>`,
 * one pane running the Agent's CLI, its marker tuple, and its owner (none
 * from a build before owners).
 */
async function legacyAgent(
  where: Place,
  id: string,
  owner: string | undefined,
): Promise<void> {
  const session = `ag-${id}`;
  await tmux(where, [
    "new-session",
    "-d",
    "-s",
    session,
    "-c",
    where.root,
    "--",
    ...[ECHOING.file, ...ECHOING.args],
  ]);
  for (const [option, value] of [
    ["@devhub-context", "agent"],
    ["@devhub-workspace-id", WORKSPACE],
    ["@devhub-root", where.root],
    ["@devhub-agent-id", id],
    ...(owner === undefined ? [] : [["@devhub-owner", owner]]),
  ])
    await tmux(where, ["set-option", "-t", `=${session}:`, option!, value!]);
}

/**
 * A Workspace's terminal as the build before step 3 made it: its `ws-`
 * session, laid out by tmux — the first window split left|right, the right
 * half top/bottom; a second window of one pane, on screen — each pane a
 * shell, with the session's marker tuple and owner.
 */
async function legacyTerminal(
  where: Place,
  workspaceId: string,
  root: string,
  windows: "split" | "single",
): Promise<string> {
  const session = `ws-${workspaceDigest(root).slice(0, 20)}`;
  await tmux(where, [
    "new-session",
    "-d",
    "-s",
    session,
    "-x",
    "160",
    "-y",
    "48",
    "-c",
    root,
    "--",
    "/bin/sh",
  ]);
  for (const [option, value] of [
    ["@devhub-context", "workspace"],
    ["@devhub-workspace-id", workspaceId],
    ["@devhub-root", root],
    ["@devhub-agent-id", "none"],
    ["@devhub-owner", OWNER],
  ])
    await tmux(where, ["set-option", "-t", `=${session}:`, option!, value!]);
  if (windows === "split") {
    await tmux(where, [
      "split-window",
      "-h",
      "-t",
      `=${session}:`,
      "-c",
      root,
      "--",
      "/bin/sh",
    ]);
    await tmux(where, [
      "split-window",
      "-v",
      "-t",
      `=${session}:`,
      "-c",
      root,
      "--",
      "/bin/sh",
    ]);
    await tmux(where, [
      "new-window",
      "-t",
      `=${session}:`,
      "-c",
      root,
      "--",
      "/bin/sh",
    ]);
  }
  return session;
}

async function until<T>(
  read: () => Promise<T>,
  ok: (value: T) => boolean,
  what: string,
): Promise<T> {
  let last: T | undefined;
  for (let i = 0; i < 100; i++) {
    last = await read();
    if (ok(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`${what}; last: ${JSON.stringify(last)}`);
}

const screenOf = async (server: PtyServer, id = AGENT) =>
  (await server.text(id, "screen")).screen;

const pidOf = async (server: PtyServer, id = AGENT) =>
  (await server.list()).ptys.find((one) => one.id === id)?.pid;

const RETURN = {
  spelled: "<CR>",
  key: { name: "CR" },
  ctrl: false,
  alt: false,
  shift: false,
} as const;

/**
 * The machine's stream: one control client on the PTY session, on the argv
 * DevHub's own watch uses (`machineWatch.ts`).
 */
function streamOn(where: Place, anomalies: string[] = []) {
  const child = spawn(
    TMUX as string,
    [...controlArgv(runtimeOn(where).attachArgv(`=${PTY_SESSION}`))],
    {
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        ...NO_UTF8,
        TMUX: undefined,
        TMUX_PANE: undefined,
      },
    },
  );
  children.push(child);
  // As DevHub's own (`ptyHost/entry.ts`): a write after the client has gone
  // (its server killed) is the end, said by `exit`, not a failure.
  child.stdin.on("error", () => undefined);
  let ended: string | undefined;
  const stream = new TmuxMachineStream({
    process: {
      write: (text) => child.stdin.write(text),
      onData: (listener) =>
        child.stdout.on("data", (chunk: Buffer) =>
          listener(new Uint8Array(chunk)),
        ),
      onExit: (listener) =>
        child.on("exit", (code) => listener(code ?? undefined)),
      kill: () => child.kill(),
    },
    ended: (reason) => {
      ended = reason;
    },
    anomaly: (text) => anomalies.push(text),
  });
  return { stream, ended: () => ended };
}

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

describe.skipIf(TMUX === undefined)("the PTY server on tmux", () => {
  it("spawns a PTY, takes text, keys, bytes and a paste, sizes, signals and kills it", async () => {
    const where = place("write");
    const server = new TmuxPtyServer(runtimeOn(where));
    await server.spawn(agent(where), new CancellationToken());
    const listed = await server.list();
    expect(listed.ptys.map((one) => [one.id, one.workspaceId])).toEqual([
      [AGENT, WORKSPACE],
    ]);
    // Text is typed as it reads; a trailing `;` is text, not tmux's.
    await server.input(AGENT, { kind: "text", text: "one;" });
    await server.input(AGENT, { kind: "keys", keys: [RETURN] });
    await until(
      () => screenOf(server),
      (screen) => screen.includes("heard: one;"),
      "the text and the Return",
    );
    await server.input(AGENT, {
      kind: "bytes",
      bytes: new TextEncoder().encode("two\r"),
    });
    await until(
      () => screenOf(server),
      (screen) => screen.includes("heard: two"),
      "the bytes",
    );
    // A paste's line break is a terminal's: a carriage return.
    await server.input(AGENT, { kind: "paste", text: "three\n" });
    await until(
      () => screenOf(server),
      (screen) => screen.includes("heard: three"),
      "the paste",
    );
    await server.resize(AGENT, { cols: 100, rows: 30 });
    expect(
      (await server.list()).ptys.map((one) => [one.cols, one.rows]),
    ).toEqual([[100, 30]]);
    // The last lines, as text.
    expect((await server.text(AGENT, { lines: 50 })).screen).toContain(
      "heard: two",
    );
    const pid = await pidOf(server);
    expect(pid).toBeGreaterThan(1);
    await server.signal(AGENT, "INT");
    await until(
      async () => (await server.list()).ptys,
      (ptys) => ptys.length === 0,
      "its program ends on INT, and its window with it",
    );
    // Ending one already gone is not a failure.
    await server.kill(AGENT);
  });

  it("takes a snapshot a fresh engine is fed to show the PTY exactly", async () => {
    const where = place("snapshot");
    const server = new TmuxPtyServer(runtimeOn(where));
    await server.spawn(agent(where));
    await server.input(AGENT, { kind: "text", text: "remember\r" });
    await until(
      () => screenOf(server),
      (screen) => screen.includes("heard: remember"),
      "the turn",
    );
    const snapshot = await server.snapshot(AGENT);
    expect([snapshot.cols, snapshot.rows]).toEqual([80, 24]);
    expect(snapshot.alternate).toBe(false);
    expect(text(snapshot.vt)).toContain("heard: remember");
    await server.kill(AGENT);
    expect((await server.list()).ptys).toEqual([]);
  });

  it("answers for a server with no session — before its first PTY and after its last — as one with nothing on it", async () => {
    const where = place("empty");
    const runtime = runtimeOn(where);
    const server = new TmuxPtyServer(runtime);
    await server.spawn(agent(where));
    await server.kill(AGENT);
    // The server stays (`exit-empty off`), with no session: tmux refuses
    // a listing of every pane there, and that is no pane, not a failure.
    expect(
      (await tmux(where, ["list-sessions", "-F", "#{session_name}"])).trim(),
    ).toBe("");
    expect((await server.list([AGENT])).ptys).toEqual([]);
    expect(await runtime.ptyWindowsAll()).toEqual([]);
    expect((await server.processes()).ptys).toEqual([]);
    await server.spawn(agent(where, SECOND));
    expect((await server.list()).ptys.map((one) => one.id)).toEqual([SECOND]);
    await server.kill(SECOND);
  });

  it("lists a terminal's PTY with the mark its output moves, read as working while it writes", async () => {
    const where = place("activity");
    const server = new TmuxPtyServer(runtimeOn(where));
    await server.spawn({
      id: "rterm0001",
      owner: { kind: "terminal" },
      workspaceId: WORKSPACE,
      root: where.root,
      // One line a key: a `cat` in front that writes when it is typed to.
      command: { file: "/bin/cat", args: [], env: {} },
      keepAfterExit: false,
    });
    const terminalOf = async () =>
      (await server.list()).ptys.find((one) => one.id === "rterm0001");
    const before = await until(
      terminalOf,
      (one) => one?.command === "cat",
      "the terminal's cat in front",
    );
    expect(before).toMatchObject({ kind: "terminal", workspaceId: WORKSPACE });
    expect(before?.written).toMatch(/^\d+:\d+:\d+$/u);
    const tracker = new PaneActivityTracker();
    const now = Date.now();
    tracker.observe([before!], now, 5, "sh");
    await server.input("rterm0001", { kind: "text", text: "hello\r" });
    const after = await until(
      terminalOf,
      (one) => one?.written !== before?.written,
      "the mark moved by the output",
    );
    expect(tracker.observe([after!], now + 1000, 5, "sh")).toEqual([
      { workspaceId: WORKSPACE, id: "rterm0001", running: true },
    ]);
    await server.kill("rterm0001");
  });

  it("knows a terminal started as the login shell by its shell's name, and what runs in front of it", async () => {
    const where = place("shell");
    const server = new TmuxPtyServer(runtimeOn(where));
    await server.spawn({
      id: "rshell001",
      owner: { kind: "terminal" },
      workspaceId: WORKSPACE,
      root: where.root,
      keepAfterExit: false,
    });
    await server.spawn({
      id: "rcmd00001",
      owner: { kind: "terminal" },
      workspaceId: WORKSPACE,
      root: where.root,
      command: { file: "/bin/cat", args: [], env: {} },
      keepAfterExit: false,
    });
    const of = async (id: string) =>
      (await server.list()).ptys.find((one) => one.id === id);
    const shell = await until(
      () => of("rshell001"),
      (one) => one !== undefined && one.command === one.shell,
      "the login shell in front",
    );
    expect(shell?.shell).toMatch(/^[a-z]+$/u);
    await server.input("rshell001", { kind: "text", text: "exec sleep 30\r" });
    const busy = await until(
      () => of("rshell001"),
      (one) => one?.command === "sleep",
      "sleep in front",
    );
    expect(busy?.shell).toBe(shell?.shell);
    // A terminal given a command has no shell of its own.
    expect((await of("rcmd00001"))?.shell).toBeUndefined();
    await server.kill("rshell001");
    await server.kill("rcmd00001");
  });

  it("ends the machine's stream with the server's loss when its tmux server dies, said once, as a command that saw it would", async () => {
    const where = place("crash");
    const said: string[] = [];
    const runtime = runtimeOn(where, (failure) => {
      said.push(String(failure));
    });
    const server = new TmuxPtyServer(runtime);
    await server.spawn(agent(where));
    const { ended } = streamOn(where);
    const pid = Number(
      (await tmux(where, ["display-message", "-p", "#{pid}"])).trim(),
    );
    expect(pid).toBeGreaterThan(0);
    process.kill(pid, "SIGKILL");
    const reason = await until(
      () => Promise.resolve(ended()),
      (one) => one !== undefined,
      "the stream ending",
    );
    expect(runtime.streamLost(reason!)).toBe(true);
    expect(said).toEqual([expect.stringMatching(/ended unexpectedly/)]);
    // An end DevHub made is not a loss.
    expect(runtime.streamLost("detached")).toBe(false);
  });

  it("streams a watched PTY: its snapshot, then its output, its keys without main, its bell, and its end at once", async () => {
    const where = place("stream");
    const server = new TmuxPtyServer(runtimeOn(where));
    await server.spawn(agent(where));
    await server.spawn({
      ...agent(where, SECOND, true),
      command: {
        file: "/bin/sh",
        args: ["-c", "read x; printf '\\a'; sleep 0.2; exit 7"],
        env: {},
      },
    });
    await server.input(AGENT, { kind: "text", text: "before\r" });
    await until(
      () => screenOf(server),
      (screen) => screen.includes("heard: before"),
      "output before the watch",
    );
    const anomalies: string[] = [];
    const { stream, ended } = streamOn(where, anomalies);
    const events: PtyEvent[] = [];
    const watched = await stream.watch(AGENT, (event) => events.push(event));
    // Before the watch: in the snapshot, and only there.
    expect(text(watched.snapshot.vt)).toContain("heard: before");
    // What its tab is called by comes with the screen: the program in front
    // and its folder (`model/pageLabel.ts`).
    expect(watched.snapshot.facts).toMatchObject({
      command: "sh",
      cwd: where.root,
      title: "",
    });
    stream.input(AGENT, { kind: "text", text: "after\r" });
    const output = () =>
      text(
        new Uint8Array(
          events.flatMap((event) =>
            event.kind === "output" ? [...event.bytes] : [],
          ),
        ),
      );
    await until(
      () => Promise.resolve(output()),
      (seen) => seen.includes("heard: after"),
      "the output after the watch",
    );
    expect(output()).not.toContain("heard: before");

    // A PTY kept after its program: its end, with its status, as it comes.
    const ends: PtyEvent[] = [];
    const second = await stream.watch(SECOND, (event) => ends.push(event));
    const typed = Date.now();
    stream.input(SECOND, { kind: "keys", keys: [RETURN] });
    const exited = await until(
      () => Promise.resolve(ends.find((event) => event.kind === "exited")),
      (event) => event !== undefined,
      "the kept PTY's end",
    );
    expect(exited).toEqual({ kind: "exited", id: SECOND, exit: { status: 7 } });
    // Its bell before it, as it rang.
    expect(ends.filter((event) => event.kind !== "output")).toEqual([
      { kind: "bell", id: SECOND },
      exited,
    ]);
    // The probe measured ~10 ms; a loaded machine is given far more, but not
    // a reconcile round's seconds.
    expect(Date.now() - typed).toBeLessThan(1_000);
    expect(
      (await server.list()).ptys.find((one) => one.id === SECOND)?.exited,
    ).toEqual({ status: 7 });
    // Its screen is what its program wrote: the server adds no line of its
    // own about the end (`term run` reads the screen as the output).
    expect(text((await server.snapshot(SECOND)).vt)).not.toMatch(
      /Pane is dead/u,
    );
    second.dispose();

    // One that goes with its program: its window closing is its end.
    await server.kill(AGENT);
    await until(
      () => Promise.resolve(events.find((event) => event.kind === "exited")),
      (event) => event !== undefined,
      "the end of the one not kept",
    );
    watched.dispose();
    // The last PTY gone takes the session with it, and the stream ends.
    await server.kill(SECOND);
    await until(
      () => Promise.resolve(ended()),
      (reason) => reason !== undefined,
      "the stream's end with its session",
    );
    expect(anomalies).toEqual([]);
  });

  it("sizes a PTY from its view, and a watch after reads it at that size", async () => {
    const where = place("stream-size");
    const server = new TmuxPtyServer(runtimeOn(where));
    await server.spawn(agent(where));
    const { stream } = streamOn(where);
    const first = await stream.watch(AGENT, () => undefined);
    expect([first.snapshot.cols, first.snapshot.rows]).toEqual([80, 24]);
    await stream.resize(AGENT, { cols: 120, rows: 40 });
    const again = await stream.watch(AGENT, () => undefined);
    expect([again.snapshot.cols, again.snapshot.rows]).toEqual([120, 40]);
    first.dispose();
    again.dispose();
    await server.kill(AGENT);
  });

  it("reports the mouse to a program as it asked: less --mouse scrolls on the wheel, vim's cursor goes where it is clicked", async () => {
    const where = place("mouse");
    const server = new TmuxPtyServer(runtimeOn(where));
    const file = join(where.root, "lines.txt");
    writeFileSync(
      file,
      Array.from({ length: 200 }, (_, i) => `line ${String(i + 1)}`).join("\n"),
    );
    const terminal = (id: string, file: string, args: string[]): PtySpec => ({
      id,
      owner: { kind: "terminal" },
      workspaceId: WORKSPACE,
      root: where.root,
      command: { file, args, env: {} },
      size: { cols: 80, rows: 24 },
      keepAfterExit: false,
    });
    const firstLine = async (id: string) =>
      (await server.text(id, "screen")).screen.split("\n")[0] ?? "";

    await server.spawn(
      terminal("rless0001", "/usr/bin/less", ["--mouse", file]),
    );
    await until(
      () => firstLine("rless0001"),
      (line) => line === "line 1",
      "less showing the file's top",
    );
    for (let notch = 0; notch < 3; notch += 1)
      await server.input("rless0001", {
        kind: "mouse",
        event: { action: "wheel-down", button: 0, x: 5, y: 5 },
      });
    await until(
      () => firstLine("rless0001"),
      (line) => line !== "line 1" && /^line \d+$/u.test(line),
      "less scrolled by the wheel",
    );

    await server.spawn(
      terminal("rvim00001", "/usr/bin/vim", [
        "-u",
        "NONE",
        "-N",
        "-c",
        "set mouse=a ttymouse=sgr",
        file,
      ]),
    );
    await until(
      () => firstLine("rvim00001"),
      (line) => line === "line 1",
      "vim showing the file's top",
    );
    for (const action of ["press", "release"] as const)
      await server.input("rvim00001", {
        kind: "mouse",
        event: { action, button: 0, x: 3, y: 10 },
      });
    await server.input("rvim00001", { kind: "text", text: "iX\u001b" });
    await until(
      async () =>
        (await server.text("rvim00001", "screen")).screen.split("\n")[10],
      (line) => line === "linXe 11",
      "the X typed where the click put vim's cursor",
    );
    await server.kill("rless0001");
    await server.kill("rvim00001");
  });

  it("takes a program's OSC 52 copy to the clipboard, as the stream's event", async () => {
    const where = place("osc52");
    const server = new TmuxPtyServer(runtimeOn(where));
    await server.spawn(agent(where));
    const { stream } = streamOn(where);
    const events: PtyEvent[] = [];
    const subscribed = stream.subscribe((event) => events.push(event));
    await stream.watch(AGENT, () => undefined);
    await server.spawn({
      ...agent(where, SECOND),
      command: {
        file: "/bin/sh",
        // "copied from a PTY", base64.
        args: [
          "-c",
          "printf '\\033]52;c;Y29waWVkIGZyb20gYSBQVFk=\\a'; exec sleep 60",
        ],
        env: {},
      },
    });
    const copied = await until(
      () => Promise.resolve(events.find((event) => event.kind === "clipboard")),
      (event) => event !== undefined,
      "the clipboard event",
    );
    expect(copied).toEqual({ kind: "clipboard", text: "copied from a PTY" });
    subscribed.dispose();
    await server.kill(SECOND);
    await server.kill(AGENT);
  });

  it("moves its own Agent's session from the build before into the PTY session, its pid and conversation kept", async () => {
    const where = place("move-own");
    const runtime = runtimeOn(where);
    // A PTY already there: the old session's pane joins it as a window.
    const server = new TmuxPtyServer(runtime);
    await server.spawn(agent(where, SECOND));
    await legacyAgent(where, AGENT, OWNER);
    await tmux(where, [
      "send-keys",
      "-t",
      `=ag-${AGENT}:`,
      "-l",
      "remember this",
    ]);
    await tmux(where, ["send-keys", "-t", `=ag-${AGENT}:`, "Enter"]);
    const pid = Number(
      (
        await tmux(where, [
          "display-message",
          "-p",
          "-t",
          `=ag-${AGENT}:`,
          "#{pane_pid}",
        ])
      ).trim(),
    );
    await until(
      async () =>
        await tmux(where, ["capture-pane", "-p", "-t", `=ag-${AGENT}:`]),
      (screen) => screen.includes("heard: remember this"),
      "the first turn",
    );

    const listed = await server.list([AGENT]);
    expect(listed.ptys.map((one) => one.id).sort()).toEqual(
      [AGENT, SECOND].sort(),
    );
    expect(listed.screens.get(AGENT)?.screen).toContain("heard: remember this");
    expect(await pidOf(server)).toBe(pid);
    const sessions = await tmux(where, [
      "list-sessions",
      "-F",
      "#{session_name}",
    ]);
    expect(sessions).not.toContain(`ag-${AGENT}`);
    await server.input(AGENT, { kind: "text", text: "and this\r" });
    await until(
      () => screenOf(server),
      (screen) => screen.includes("heard: and this"),
      "a turn after the move",
    );
  });

  it("moves a Workspace's terminal from the build before into the PTY session: its tabs and splits as tmux laid them out, every pid kept", async () => {
    const where = place("move-terminal");
    const runtime = runtimeOn(where);
    await olderServer(where, OWNER);
    const server = new TmuxPtyServer(runtime);
    const otherRoot = join(where.root, "other");
    mkdirSync(otherRoot);
    const OTHER = "00000000-0000-4000-8000-0000000000e2";
    // No `devhub-pty` yet: the first session becomes it; the second's pane
    // is broken out into it.
    await legacyTerminal(where, WORKSPACE, where.root, "split");
    await legacyTerminal(where, OTHER, otherRoot, "single");
    const before = (
      await tmux(where, [
        "list-panes",
        "-a",
        "-F",
        "#{session_name} #{pane_pid}",
      ])
    )
      .split("\n")
      .filter((line) => line.startsWith("ws-"))
      .map((line) => Number(line.split(" ")[1]))
      .sort((a, b) => a - b);
    expect(before).toHaveLength(5);

    const listed = await server.list();
    const terminals = listed.ptys.filter((one) => one.kind === "terminal");
    expect(terminals.map((one) => one.pid).sort((a, b) => a - b)).toEqual(
      before,
    );
    const sessions = await tmux(where, [
      "list-sessions",
      "-F",
      "#{session_name}",
    ]);
    expect(sessions).not.toContain("ws-");

    const mine = terminals.filter((one) => one.workspaceId === WORKSPACE);
    const layout = takeIn(undefined, "terminal", mine)!;
    // Each was the person's login shell: its own shell is known.
    expect(mine.every((one) => one.shell !== undefined)).toBe(true);
    expect(layout.tabs).toHaveLength(2);
    // The second window was the one on screen.
    expect(layout.active).toBe(1);
    const split = layout.tabs[0]!.root;
    expect(split).toMatchObject({
      kind: "split",
      axis: "row",
      children: [
        { node: { kind: "pane" } },
        { node: { kind: "split", axis: "column" } },
      ],
    });
    expect(paneIdsOf(split)).toHaveLength(3);
    expect(paneIdsOf(layout.tabs[1]!.root)).toHaveLength(1);
    const theirs = takeIn(
      undefined,
      "terminal",
      terminals.filter((one) => one.workspaceId === OTHER),
    )!;
    expect(theirs.tabs).toHaveLength(1);

    // A moved pane is a PTY like any other: it takes keys and is read.
    const id = paneIdsOf(layout.tabs[1]!.root)[0]!;
    await server.input(id, { kind: "text", text: "echo moved-$((2+3))\r" });
    await until(
      async () => (await server.text(id, "screen")).screen,
      (screen) => screen.includes("moved-5"),
      "the moved shell answering",
    );
    // What a `devhub` run in it has as its controlling terminal is the
    // terminal the listing gives the PTY: `self` finds the moved pane,
    // which no variable of DevHub's names.
    await server.input(id, { kind: "text", text: "echo at-$(tty)\r" });
    const tty = (await server.list()).ptys.find((one) => one.id === id)!.tty;
    expect(tty).toMatch(/^\/dev\//);
    await until(
      async () => (await server.text(id, "screen")).screen,
      (screen) => screen.includes(`at-${tty}`),
      "the moved shell naming its terminal",
    );
  });

  it("keeps an Agent running across a DevHub upgrade from before owners: adopted, moved, its pid and its conversation kept", async () => {
    const where = place("upgrade");
    await olderServer(where, undefined);
    // The older DevHub knew no owners, and no PTY session.
    await legacyAgent(where, AGENT, undefined);
    await tmux(where, [
      "send-keys",
      "-t",
      `=ag-${AGENT}:`,
      "-l",
      "remember this",
    ]);
    await tmux(where, ["send-keys", "-t", `=ag-${AGENT}:`, "Enter"]);
    const pid = Number(
      (
        await tmux(where, [
          "display-message",
          "-p",
          "-t",
          `=ag-${AGENT}:`,
          "#{pane_pid}",
        ])
      ).trim(),
    );

    // DevHub quits and the new build starts: a new runtime on the same
    // server, whose startup sweep runs with a model that names the Agent.
    const upgraded = runtimeOn(where);
    const sweeper = new SessionSweeper({
      adapterFor: async () => upgraded,
      hostFilesFor: async () => ({
        list: async () => [],
        remove: async () => undefined,
      }),
      accounted: () => ({
        workspaces: new Set([WORKSPACE]),
        agents: new Set([AGENT]),
        terminals: new Set(),
      }),
      opensQuietly: async () => true,
      workspaceMachines: () => ["local"],
      remembered: () => [],
      forget: () => undefined,
      postponed: () => undefined,
      // Its Scratch, from before owners too, is nobody's to close: it is
      // the person's to answer for, as every session no owner names is.
      strays: (_machine, sessions) => {
        expect(sessions.map((one) => one.record)).toEqual([
          { kind: "scratch", sessionName: SCRATCH_SESSION },
        ]);
      },
    });
    await sweeper.sweep("local");
    const after = new TmuxPtyServer(upgraded);
    expect((await after.list()).ptys.map((one) => one.id)).toEqual([AGENT]);
    expect(await pidOf(after)).toBe(pid);
    expect(await screenOf(after)).toContain("heard: remember this");
    // No PTY session before: the Agent's own session became it; the
    // Scratch waits for the person.
    const sessions = (
      await tmux(where, ["list-sessions", "-F", "#{session_name}"])
    )
      .trim()
      .split("\n");
    expect(sessions.sort()).toEqual([PTY_SESSION, SCRATCH_SESSION].sort());
    // And it goes on talking.
    await after.input(AGENT, { kind: "paste", text: "and this\n" });
    await until(
      () => screenOf(after),
      (screen) => screen.includes("heard: and this"),
      "a turn after the upgrade",
    );
    // Adopted: it is this DevHub's now, so its own sweep may end it once
    // the Agent is gone from the model.
    expect(
      (await upgraded.markedSessions()).find(
        (one) => one.record.kind === "pty" && one.record.ptyId === AGENT,
      )?.owner,
    ).toBe(OWNER);
  });
});
