/**
 * Both halves of the port on a real tmux (the bundled one, on a socket of the
 * test's own), and an Agent that runs across a DevHub upgrade.
 */

import {
  aTmuxRuntime,
  marking,
  OWNER,
} from "../../../src/main/terminal/tmux.testKit";
import { untilIs } from "../../../src/model/waiting.testKit";
import { type PtyId, type WorkspaceId } from "../../../src/model/ids";
import { lacksLinux, needs } from "../../../src/model/needs.testKit";
import {
  anAgentId,
  aWorkspaceId,
  aPtyId,
  aPtyNamed,
} from "../../../src/model/ids.testKit";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { errorWire } from "../../../src/model/failure";
import { lacksTmux, TMUX, killTmuxServer } from "../../tmuxSockets";
import {
  activityCounters,
  COUNTER,
} from "../../../src/main/diagnostics/counters";
import { SessionSweeper } from "../../../src/main/shell/sessionSweep";
import {
  CancellationToken,
  socketName,
} from "../../../src/main/terminal/ports";
import { OperationDeadline } from "../../../src/main/terminal/command";
import { controlArgv } from "../../../src/main/terminal/attachments";
import type { TmuxTerminalRuntimeOptions } from "../../../src/main/terminal/tmux";
import {
  SCRATCH_SESSION,
  workspaceDigest,
} from "../../../src/main/pty/tmux/legacySessions";
import {
  PROTOCOL_OPTION,
  PROTOCOL_VALUE,
} from "../../../src/main/pty/tmux/serverConfig";
import { takeIn } from "../../../src/main/pane/pageAgreement";
import { paneIdsOf } from "../../../src/model/layoutShape";
import { newPage, NO_PAGES, pageIn } from "../../../src/model/workspacePages";
import { describePtyServer } from "../../../src/main/pty/ptyServer.suite";
import { TmuxPtyServer } from "../../../src/main/pty/tmux/tmuxPtyServer";
import { containerTerminalArgv } from "../../../src/main/terminal/containerTerminal";
import { PaneActivityTracker } from "../../../src/main/terminal/paneActivity";
import { TmuxMachineStream } from "../../../src/main/pty/tmux/machineStream";
import { PTY_SESSION } from "../../../src/main/pty/tmux/names";
import { PtyView } from "../../../src/main/ptyHost/ptyView";
import { selectedText, type Rows } from "../../../src/model/terminalSelection";
import type { ControlToPage } from "../../../src/ipc/terminalControl";
import {
  type LibGhosttyVt,
  type VtPane,
} from "../../../src/main/ptyHost/vt/libghosttyVt";
import { vendoredEngine } from "../../../src/main/ptyHost/vt/libghosttyVt.testKit";
import {
  agentOfPty,
  isTerminal,
  type PtyEvent,
  type PtyServer,
  type PtySnapshot,
  type PtyInfo,
  type PtySpec,
} from "../../../src/main/pty/ptyServer";
import { THIS_MACHINE } from "../../../src/model/machineId";
import { makeTempDir } from "../../../src/model/temp.testKit";

const WORKSPACE = aWorkspaceId("00000000-0000-4000-8000-0000000000e1");
const AGENT = aPtyId("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaae1");
const SECOND = aPtyId("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaae2");
/** It answers every line, so a conversation shows. */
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

/**
 * The program `/bin/sh` is when it runs, as tmux names the one in front
 * (the kernel's name for the process, `ucomm`, not its argv[0]): `sh` on
 * Linux, but macOS's `/bin/sh` starts the shell it stands for (bash, by
 * default).
 */
const SH_RUNS_AS = execFileSync(
  "/bin/sh",
  // `; :` keeps the shell from exec'ing `ps` in its place, as bash would.
  ["-c", 'ps -o ucomm= -p "$$"; :'],
  { encoding: "utf8" },
)
  .trim()
  .replace(/^.*\//u, "")
  .replace(/^-/u, "");

function place(label: string) {
  sequence += 1;
  const home = makeTempDir(`pty-${label}-`);
  mkdirSync(join(home, "work"), { recursive: true });
  const socket = socketName(`dhpty${String(process.pid)}${String(sequence)}`);
  sockets.push(socket);
  return { home, root: realpathSync(join(home, "work")), socket };
}

type Place = ReturnType<typeof place>;

const runtimeOn = (
  where: Place,
  given: Partial<TmuxTerminalRuntimeOptions> = {},
) =>
  aTmuxRuntime(
    { ...where, tmux: TMUX as string },
    {
      context: {
        home: where.home,
        environment: { ...process.env, ...NO_UTF8 },
      },
      ...given,
    },
  );

function agent(where: Place, id = AGENT, keepAfterExit = false): PtySpec {
  return {
    id,
    owner: { kind: "agent", agentId: anAgentId(id) },
    workspaceId: WORKSPACE,
    root: where.root,
    command: ECHOING,
    keepAfterExit,
  };
}

/** What an older build, or a person, did. */
async function tmux(where: Place, args: readonly string[]): Promise<string> {
  const output = await runtimeOn(where).client.run(
    socketName(where.socket),
    args,
    new CancellationToken(),
    OperationDeadline.in(10_000),
  );
  if (!output.success)
    throw new Error(`tmux ${args[0] ?? ""}: ${output.stderr.toString("utf8")}`);
  return output.stdout.toString("utf8");
}

/**
 * As a build before the PTY session left it, with its bootstrap's Scratch
 * session. A build from before owners marks none.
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
  await tmux(
    where,
    marking(SCRATCH_SESSION, {
      context: "global",
      workspaceId: "global",
      root: where.home,
      agentId: "none",
      owner,
    }),
  );
}

/**
 * As the build before the PTY session made it. A build from before owners marks
 * none.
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
  await tmux(
    where,
    marking(session, {
      context: "agent",
      workspaceId: WORKSPACE,
      root: where.root,
      agentId: id,
      owner,
    }),
  );
}

/**
 * As the build before step 3 made it. `split`: the first window left|right, its
 * right half top/bottom, and a second window of one pane, on screen.
 */
async function legacyTerminal(
  where: Place,
  workspaceId: WorkspaceId,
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
  await tmux(
    where,
    marking(session, {
      context: "workspace",
      workspaceId,
      root,
      agentId: "none",
      owner: OWNER,
    }),
  );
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

const screenOf = async (server: PtyServer, id = AGENT) =>
  (await server.text(id, { kind: "screen" })).screen;

const pidOf = async (server: PtyServer, id = AGENT) =>
  (await server.list()).find((one) => one.id === id)?.pid;

/** The Agents whose PTYs `server` lists. */
const agentsOn = async (server: PtyServer) =>
  (await server.list()).map(agentOfPty).sort();

const ptyOf = async (server: PtyServer, agentId: string) =>
  (await server.list()).find((one) => agentOfPty(one) === agentId)!.id;

const RETURN = "<CR>";

/** On the argv DevHub's own watch uses (`machineWatch.ts`). */
function streamOn(
  where: Place,
  anomalies: string[] = [],
  refused: string[] = [],
) {
  const child = spawn(
    TMUX as string,
    [...controlArgv(runtimeOn(where).streamClient().args)],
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
    configRefused: (line) => refused.push(line),
  });
  return { stream, ended: () => ended };
}

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

function engineOf(vt: LibGhosttyVt, snapshot: PtySnapshot): VtPane {
  const engine = vt.open(snapshot.cols, snapshot.rows, 2000);
  engine.write(snapshot.vt);
  return engine;
}

describe("the PTY server on tmux", needs(lacksTmux), () => {
  describePtyServer("as any PTY server", () => {
    const where = place("contract");
    return { server: new TmuxPtyServer(runtimeOn(where)), root: where.root };
  });

  it("spawns a PTY, takes text, keys, bytes and a paste, sizes, signals and kills it", async () => {
    const where = place("write");
    const server = new TmuxPtyServer(runtimeOn(where));
    await server.spawn(agent(where), new CancellationToken());
    const listed = await server.list();
    expect(listed.map((one) => [one.id, one.workspaceId])).toEqual([
      [AGENT, WORKSPACE],
    ]);
    // A trailing `;` is text, not tmux's.
    await server.input(AGENT, { kind: "text", text: "one;" });
    await server.input(AGENT, { kind: "keys", keys: [RETURN] });
    await untilIs(
      "the text and the Return",
      () => screenOf(server),
      (screen) => screen.includes("heard: one;"),
    );
    await server.input(AGENT, {
      kind: "bytes",
      bytes: new TextEncoder().encode("two\r"),
    });
    await untilIs(
      "the bytes",
      () => screenOf(server),
      (screen) => screen.includes("heard: two"),
    );
    // A paste's line break is a terminal's: a carriage return.
    await server.input(AGENT, { kind: "paste", text: "three\n" });
    await untilIs(
      "the paste",
      () => screenOf(server),
      (screen) => screen.includes("heard: three"),
    );
    await server.resize(AGENT, { cols: 100, rows: 30 });
    expect((await server.list()).map((one) => [one.cols, one.rows])).toEqual([
      [100, 30],
    ]);
    expect(
      (await server.text(AGENT, { kind: "lines", lines: 50 })).screen,
    ).toContain("heard: two");
    const pid = await pidOf(server);
    expect(pid).toBeGreaterThan(1);
    await server.signal(AGENT, "INT");
    await untilIs(
      "its program ends on INT, and its window with it",
      async () => await server.list(),
      (ptys) => ptys.length === 0,
    );
  });

  it("takes a snapshot a fresh engine is fed to show the PTY exactly", async () => {
    const where = place("snapshot");
    const server = new TmuxPtyServer(runtimeOn(where));
    await server.spawn(agent(where));
    await server.input(AGENT, { kind: "text", text: "remember\r" });
    await untilIs(
      "the turn",
      () => screenOf(server),
      (screen) => screen.includes("heard: remember"),
    );
    const snapshot = await server.snapshot(AGENT);
    expect([snapshot.cols, snapshot.rows]).toEqual([80, 24]);
    expect(snapshot.alternate).toBe(false);
    expect(text(snapshot.vt)).toContain("heard: remember");
    await server.kill(AGENT);
    expect(await server.list()).toEqual([]);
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
    expect(await server.list()).toEqual([]);
    expect(await runtime.ptyWindowsAll()).toEqual([]);
    expect((await server.processes()).ptys).toEqual([]);
    await server.spawn(agent(where, SECOND));
    expect((await server.list()).map((one) => one.id)).toEqual([SECOND]);
    await server.kill(SECOND);
  });

  it("lists a terminal's PTY with the mark its output moves, read as working while it writes", async () => {
    const where = place("activity");
    const server = new TmuxPtyServer(runtimeOn(where));
    await server.spawn({
      id: aPtyNamed("rterm0001"),
      owner: { kind: "terminal" },
      workspaceId: WORKSPACE,
      root: where.root,
      // One line a key: a `cat` in front that writes when it is typed to.
      command: { file: "/bin/cat", args: [], env: {} },
      keepAfterExit: false,
    });
    const terminalOf = async () =>
      (await server.list(undefined, true)).find(
        (one) => one.id === aPtyNamed("rterm0001"),
      );
    const before = await untilIs(
      "the terminal's cat in front",
      terminalOf,
      (one) => one?.command === "cat",
    );
    expect(before).toMatchObject({
      owner: { kind: "terminal" },
      workspaceId: WORKSPACE,
    });
    expect(before?.written).toMatch(/^\d+:\d+:\d+$/u);
    const tracker = new PaneActivityTracker();
    const now = Date.now();
    tracker.observe([before!].filter(isTerminal), now, 5);
    await server.input(aPtyNamed("rterm0001"), {
      kind: "text",
      text: "hello\r",
    });
    const after = await untilIs(
      "the mark moved by the output",
      terminalOf,
      (one) => one?.written !== before?.written,
    );
    expect(tracker.observe([after!].filter(isTerminal), now + 1000, 5)).toEqual(
      [
        {
          workspaceId: WORKSPACE,
          ptyId: aPtyNamed("rterm0001"),
          running: true,
          program: "cat",
        },
      ],
    );
    await server.kill(aPtyNamed("rterm0001"));
  });

  it("knows a terminal started as the login shell by its shell's name, and what runs in front of it", async () => {
    const where = place("shell");
    const server = new TmuxPtyServer(runtimeOn(where));
    await server.spawn({
      id: aPtyNamed("rshell001"),
      owner: { kind: "terminal" },
      workspaceId: WORKSPACE,
      root: where.root,
      keepAfterExit: false,
    });
    const of = async (id: PtyId) =>
      (await server.list()).find((one) => one.id === id);
    const shell = await untilIs(
      "the login shell in front",
      () => of(aPtyNamed("rshell001")),
      (one) => one !== undefined && one.command === one.shell,
    );
    expect(shell?.shell).toMatch(/^[a-z]+$/u);
    await server.input(aPtyNamed("rshell001"), {
      kind: "text",
      text: "exec sleep 30\r",
    });
    const busy = await untilIs(
      "sleep in front",
      () => of(aPtyNamed("rshell001")),
      (one) => one?.command === "sleep",
    );
    expect(busy?.shell).toBe(shell?.shell);
    await server.kill(aPtyNamed("rshell001"));
  });

  it("starts a terminal's shell as the one named in the settings, and says in it where the machine has none by that name", async () => {
    const where = place("named");
    const mine = join(where.home, "ownsh");
    writeFileSync(mine, '#!/bin/sh\necho "mine: $SHELL $*"\nexec cat\n', {
      mode: 0o755,
    });
    let shell = mine;
    const server = new TmuxPtyServer(runtimeOn(where, { shell: () => shell }));
    const start = (id: PtyId) =>
      server.spawn({
        id,
        owner: { kind: "terminal" },
        workspaceId: WORKSPACE,
        root: where.root,
        size: { cols: 200, rows: 24 },
        keepAfterExit: false,
      });
    const screen = async (id: PtyId) =>
      (await server.text(id, { kind: "screen" })).screen;
    await start(aPtyNamed("rnamed001"));
    await untilIs(
      "the shell named",
      () => screen(aPtyNamed("rnamed001")),
      (seen) => seen.includes(`mine: ${mine} -l`),
    );
    expect((await server.list())[0]?.shell).toBe("ownsh");
    shell = "/nowhere/bin/fish";
    await start(aPtyNamed("rnamed002"));
    await untilIs(
      "the shell missing, said",
      () => screen(aPtyNamed("rnamed002")),
      (seen) => seen.includes("設定のシェル /nowhere/bin/fish が見つからない"),
    );
    await server.kill(aPtyNamed("rnamed001"));
    await server.kill(aPtyNamed("rnamed002"));
  });

  it("says what runs in front of a terminal: nothing at a prompt, its own shell's or one inside it, and a script by its name", async () => {
    const where = place("front");
    const server = new TmuxPtyServer(runtimeOn(where));
    const script = join(where.home, "deploy.sh");
    writeFileSync(script, "#!/bin/sh\nread -r line\n", { mode: 0o755 });
    await server.spawn({
      id: aPtyNamed("rfront001"),
      owner: { kind: "terminal" },
      workspaceId: WORKSPACE,
      root: where.root,
      keepAfterExit: false,
    });
    const front = async () => (await server.list(undefined, true))[0]?.front;
    const type = (text: string) =>
      server.input(aPtyNamed("rfront001"), { kind: "text", text: `${text}\r` });
    const says = (argv: RegExp, what: string) =>
      untilIs(what, front, (one) => argv.test(one?.argv ?? ""));
    expect(
      (await says(/sh( -l)?$/u, "the login shell in front"))?.running,
    ).toBeUndefined();
    await type("/bin/sh -i");
    expect(
      (await says(/sh -i$/u, "a shell inside it"))?.running,
    ).toBeUndefined();
    await type(script);
    expect((await says(/deploy\.sh/u, "the script"))?.running).toBe(
      "deploy.sh",
    );
    await type("done");
    expect((await says(/sh -i$/u, "the prompt again"))?.running).toBe(
      undefined,
    );
    // One that runs on in the background does not count.
    await type("sleep 41 &");
    await type("sleep 42");
    await says(/^sleep 42$/u, "the sleep in front");
    await server.input(aPtyNamed("rfront001"), {
      kind: "keys",
      keys: ["<C-z>"],
    });
    const stopped = await untilIs(
      "the stopped sleep",
      front,
      (one) => one?.stopped !== undefined,
    );
    expect(stopped).toMatchObject({ running: "sleep", stopped: "sleep 42" });
    await type("kill %2; fg %2");
    const quiet = await untilIs(
      "the stopped sleep gone",
      front,
      (one) => one?.running === undefined && /sh -i$/u.test(one?.argv ?? ""),
    );
    expect(quiet?.stopped).toBeUndefined();
    // Not asked what is in front.
    expect((await server.list())[0]?.front).toBeUndefined();
    await server.kill(aPtyNamed("rfront001"));
  });

  it(
    "asks the container what runs in front of its terminal, and lets the launcher stand when it does not say",
    needs(lacksLinux()),
    async () => {
      const where = place("container");
      const server = new TmuxPtyServer(runtimeOn(where));
      const docker = join(where.home, "docker");
      const gone = join(where.home, "gone");
      // `docker exec`, as far as these two lines go: `-it` gives the command
      // a terminal and a session of its own, as a container does.
      writeFileSync(
        docker,
        `#!${process.execPath}
const { existsSync } = require("node:fs");
const { spawnSync } = require("node:child_process");
const [, , , ...args] = process.argv;
const terminal = args[0] === "-it";
if (!terminal && existsSync(${JSON.stringify(gone)})) process.exit(1);
if (terminal) args.shift();
const env = { ...process.env };
for (;;) {
  if (args[0] === "-e") {
    const [name, value] = args[1].split("=");
    env[name] = value;
  } else if (args[0] !== "-w") break;
  args.splice(0, 2);
}
args.shift();
const quoted = args.map((one) => "'" + one.replaceAll("'", "'\\''") + "'");
const run = terminal
  ? ["script", ["-qfec", "exec " + quoted.join(" "), "/dev/null"]]
  : [args[0], args.slice(1)];
process.exit(spawnSync(run[0], run[1], { stdio: "inherit", env }).status ?? 1);
`,
        { mode: 0o755 },
      );
      const terminal = {
        docker,
        containerId: "c1",
        mark: `front-${String(process.pid)}`,
      };
      const [file = "", ...args] = containerTerminalArgv(
        terminal,
        "/workspace",
      );
      await server.spawn({
        id: aPtyNamed("rcont0001"),
        owner: { kind: "terminal" },
        workspaceId: WORKSPACE,
        root: where.root,
        context: terminal,
        command: { file, args, env: {} },
        keepAfterExit: false,
      });
      const listed = async () => (await server.list(undefined, true))[0];
      const shell = await untilIs(
        "the container's shell in front",
        listed,
        (one) => /^\S*sh$/u.test(one?.front?.argv ?? ""),
      );
      expect(shell?.front?.running).toBeUndefined();
      expect(shell?.command).toMatch(/sh$/u);
      await server.input(aPtyNamed("rcont0001"), {
        kind: "text",
        text: "sleep 30\r",
      });
      const busy = await untilIs(
        "sleep in front",
        listed,
        (one) => one?.front?.running === "sleep",
      );
      expect(busy?.front?.argv).toBe("sleep 30");
      expect(busy?.command).toBe("sleep");
      // A DevHub started later has only what the window keeps to ask the
      // container by.
      const [later] = await new TmuxPtyServer(runtimeOn(where)).list(
        undefined,
        true,
      );
      expect(later?.front?.argv).toBe("sleep 30");
      await server.input(aPtyNamed("rcont0001"), {
        kind: "keys",
        keys: ["<C-z>"],
      });
      const stopped = await untilIs(
        "the stopped sleep",
        listed,
        (one) => one?.front?.stopped !== undefined,
      );
      expect(stopped?.front).toMatchObject({
        running: "sleep",
        stopped: "sleep 30",
      });
      // The container answers no more.
      writeFileSync(gone, "");
      await server.input(aPtyNamed("rcont0001"), { kind: "text", text: "\r" });
      const unknown = await untilIs(
        "the launcher in front",
        listed,
        (one) =>
          one?.front?.running !== undefined && one.front.running !== "sleep",
      );
      expect(unknown?.front?.running).toBeDefined();
      await server.kill(aPtyNamed("rcont0001"));
    },
  );

  it("ends the machine's stream with the server's loss when its tmux server dies, said once, as a command that saw it would", async () => {
    const where = place("crash");
    const said: string[] = [];
    const runtime = runtimeOn(where, {
      reportAnomaly: (failure) => {
        said.push(String(failure));
      },
    });
    const server = new TmuxPtyServer(runtime);
    await server.spawn(agent(where));
    const { ended } = streamOn(where);
    const pid = Number(
      (await tmux(where, ["display-message", "-p", "#{pid}"])).trim(),
    );
    expect(pid).toBeGreaterThan(0);
    process.kill(pid, "SIGKILL");
    const reason = await untilIs(
      "the stream ending",
      () => Promise.resolve(ended()),
      (one) => one !== undefined,
    );
    expect(runtime.server.streamLost(reason!)).toBe(true);
    expect(said).toEqual([expect.stringMatching(/ended unexpectedly/)]);
    expect(runtime.server.streamLost("detached")).toBe(false);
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
    await untilIs(
      "output before the watch",
      () => screenOf(server),
      (screen) => screen.includes("heard: before"),
    );
    const anomalies: string[] = [];
    const { stream, ended } = streamOn(where, anomalies);
    const events: PtyEvent[] = [];
    const watched = await stream.watch(AGENT, (event) => events.push(event));
    expect(text(watched.snapshot.vt)).toContain("heard: before");
    // What its tab is called by (`model/pageLabel.ts`).
    expect(watched.snapshot.facts).toMatchObject({
      command: SH_RUNS_AS,
      cwd: where.root,
      title: "",
    });
    void stream.input(AGENT, { kind: "text", text: "after\r" });
    const output = () =>
      text(
        new Uint8Array(
          events.flatMap((event) =>
            event.kind === "output" ? [...event.bytes] : [],
          ),
        ),
      );
    await untilIs(
      "the output after the watch",
      () => Promise.resolve(output()),
      (seen) => seen.includes("heard: after"),
    );
    expect(output()).not.toContain("heard: before");

    await expect(
      stream.input(aPtyNamed("rnosuch01"), { kind: "text", text: "lost" }),
    ).rejects.toThrow(`no PTY ${aPtyNamed("rnosuch01")} is running`);
    await expect(
      stream.input(AGENT, { kind: "paste", text: "a\0b" }),
    ).rejects.toThrow(/NUL/u);

    const ends: PtyEvent[] = [];
    const second = await stream.watch(SECOND, (event) => ends.push(event));
    const typed = Date.now();
    void stream.input(SECOND, { kind: "keys", keys: [RETURN] });
    const exited = await untilIs(
      "the kept PTY's end",
      () => Promise.resolve(ends.find((event) => event.kind === "exited")),
      (event) => event !== undefined,
    );
    expect(exited).toEqual({
      kind: "exited",
      id: SECOND,
      exit: { code: 7, signal: null },
    });
    expect(ends.filter((event) => event.kind !== "output")).toEqual([
      { kind: "bell", id: SECOND },
      exited,
    ]);
    // The probe measured ~10 ms; a loaded machine is given far more, but not
    // a reconcile round's seconds.
    expect(Date.now() - typed).toBeLessThan(1_000);
    expect(
      (await server.list()).find((one) => one.id === SECOND)?.exited,
    ).toEqual({ code: 7, signal: null });
    // `term run` reads the screen as the output.
    expect(text((await server.snapshot(SECOND)).vt)).not.toMatch(
      /Pane is dead/u,
    );
    second.dispose();

    // One not kept: its window closing is its end.
    await server.kill(AGENT);
    await untilIs(
      "the end of the one not kept",
      () => Promise.resolve(events.find((event) => event.kind === "exited")),
      (event) => event !== undefined,
    );
    // Nobody to reach, and nothing to say.
    await stream.input(AGENT, { kind: "text", text: "late" });
    watched.dispose();
    // The last PTY gone takes the session with it.
    await server.kill(SECOND);
    await untilIs(
      "the stream's end with its session",
      () => Promise.resolve(ended()),
      (reason) => reason !== undefined,
    );
    expect(anomalies).toEqual([]);
  });

  it("takes what is typed to its program whatever mode another client put its pane in, on both halves", async () => {
    const where = place("other-client");
    const server = new TmuxPtyServer(runtimeOn(where));
    await server.spawn(agent(where));
    const anomalies: string[] = [];
    const { stream } = streamOn(where, anomalies);
    await stream.started;
    const heard = (what: string) =>
      untilIs(
        what,
        () => screenOf(server),
        (screen) => screen.includes(`heard: ${what}`),
      );
    // In copy mode `t` opens tmux's prompt, which would hold up the client
    // that sent it.
    for (const [via, what] of [
      [server, "text by command"],
      [stream, "text by stream"],
    ] as const) {
      await tmux(where, ["copy-mode", "-t", `=${PTY_SESSION}:`]);
      await via.input(AGENT, { kind: "text", text: `${what}\r` });
      await heard(what);
    }
    await tmux(where, ["copy-mode", "-t", `=${PTY_SESSION}:`]);
    const later = streamOn(where, anomalies).stream;
    await later.input(AGENT, { kind: "text", text: "text by a later one\r" });
    await heard("text by a later one");
    // Data to the last character, `~` first too.
    await stream.input(AGENT, { kind: "paste", text: "~/a;" });
    await stream.input(AGENT, { kind: "keys", keys: [RETURN] });
    await heard("~/a;");
    expect(anomalies).toEqual([]);
    await server.kill(AGENT);
  });

  it("lists every PTY, and acts on it, while another client has split its window or linked it elsewhere", async () => {
    const where = place("split");
    const server = new TmuxPtyServer(runtimeOn(where));
    await server.spawn(agent(where));
    await server.spawn(agent(where, SECOND));
    const pid = await pidOf(server);
    // Left as the current pane, which a bare window target is.
    await tmux(where, [
      ...["split-window", "-t", `=${PTY_SESSION}:=${AGENT}`],
      "sleep 600",
    ]);
    await tmux(where, ["new-session", "-d", "-s", "theirs", "sleep 600"]);
    await tmux(where, [
      ...["link-window", "-s", `=${PTY_SESSION}:=${SECOND}`],
      ...["-t", "=theirs:"],
    ]);
    expect((await server.list()).map((one) => one.id).sort()).toEqual(
      [AGENT, SECOND].sort(),
    );
    expect(await pidOf(server)).toBe(pid);

    await server.respawn(agent(where));
    const again = await pidOf(server);
    expect(again).not.toBe(pid);
    await server.input(AGENT, { kind: "text", text: "still\r" });
    await untilIs(
      "the restarted Agent's own pane",
      () => screenOf(server),
      (screen) => screen.includes("heard: still"),
    );

    // Ended, and what was split off does not stand in for it.
    await server.kill(AGENT);
    expect((await server.list()).map((one) => one.id)).toEqual([SECOND]);
    await server.kill(SECOND);
    expect(await server.list()).toEqual([]);
  });

  it("goes on showing what another client split off once the PTY's own pane has ended", async () => {
    const where = place("split-left");
    const server = new TmuxPtyServer(runtimeOn(where));
    await server.spawn(agent(where));
    const { stream } = streamOn(where);
    const heard: PtyEvent[] = [];
    await stream.watch(AGENT, (event) => heard.push(event));
    const pane = (
      await tmux(where, [
        ...["split-window", "-P", "-F", "#{pane_id}"],
        ...["-t", `=${PTY_SESSION}:=${AGENT}`, "--"],
        ...[ECHOING.file, ...ECHOING.args],
      ])
    ).trim();
    process.kill((await pidOf(server))!, "SIGKILL");
    await untilIs(
      "word that it is to be read anew",
      () => Promise.resolve(heard),
      (events) => events.some((event) => event.kind === "resync"),
    );
    await stream.input(AGENT, { kind: "text", text: "beside\r" });
    await untilIs(
      "what was typed, in the pane left",
      () => tmux(where, ["capture-pane", "-p", "-t", pane]),
      (screen) => screen.includes("heard: beside"),
    );
    await server.kill(AGENT);
  });

  it("lists every PTY though one is in a folder with a separator in its name", async () => {
    const where = place("separator");
    const server = new TmuxPtyServer(runtimeOn(where));
    await server.spawn(agent(where));
    const odd = join(where.root, "a\u001eb\u001fc");
    mkdirSync(odd);
    await server.spawn({ ...agent(where, SECOND), root: odd });
    const listed = await server.list();
    expect(listed.map((one) => one.id).sort()).toEqual([AGENT, SECOND].sort());
    const { cwd, context } = listed.find((one) => one.id === SECOND)!;
    expect([cwd, context]).toEqual([join(where.root, "a?b?c"), undefined]);
    await server.kill(AGENT);
    await server.kill(SECOND);
  });

  it("has one session for its PTYs, on its stream, though another client renames it", async () => {
    const where = place("renamed");
    const server = new TmuxPtyServer(runtimeOn(where));
    await server.spawn(agent(where));
    const { stream } = streamOn(where);
    await stream.started;
    await tmux(where, ["rename-session", "-t", `=${PTY_SESSION}`, "mine"]);
    await server.spawn(agent(where, SECOND));
    expect(
      (await tmux(where, ["list-sessions", "-F", "#{session_name}"])).trim(),
    ).toBe(PTY_SESSION);
    const { snapshot } = await stream.watch(SECOND, () => undefined);
    expect(snapshot.cols).toBeGreaterThan(0);
    // One of another name is the person's to name.
    await tmux(where, ["new-session", "-d", "-s", "theirs", "sleep 600"]);
    await tmux(where, ["rename-session", "-t", "=theirs", "other"]);
    expect(
      (await tmux(where, ["list-sessions", "-F", "#{session_name}"]))
        .trim()
        .split("\n")
        .sort(),
    ).toEqual([PTY_SESSION, "other"].sort());
    await server.kill(AGENT);
    await server.kill(SECOND);
  });

  it("hears on the machine's stream what tmux refused of a configuration before it", async () => {
    const where = place("config-error-stream");
    const config = join(where.home, "startup.conf");
    writeFileSync(config, "set -s exit-empty off\nset -g nosuch 1\n");
    for (const args of [
      ["-f", config, "start-server"],
      ["new-session", "-d", "-s", PTY_SESSION, "sleep 600"],
    ])
      execFileSync(TMUX as string, ["-L", where.socket, ...args]);
    const refused: string[] = [];
    await streamOn(where, [], refused).stream.started;
    expect(refused).toEqual([`${config}:2: invalid option: nosuch`]);
  });

  it("says once, with tmux's words on screen alone, what tmux refused of a configuration nobody waited for", async () => {
    const where = place("config-error");
    const said: { message: string; shown: string }[] = [];
    const runtime = runtimeOn(where, {
      reportAnomaly: (failure) => {
        said.push(failure as (typeof said)[number]);
      },
    });
    const server = new TmuxPtyServer(runtime);
    // A server marked as DevHub's, whose configuration has one more line.
    const config = join(where.home, "startup.conf");
    writeFileSync(
      config,
      `set -s exit-empty off ; set -g ${PROTOCOL_OPTION} ${PROTOCOL_VALUE}\nset -g nosuch 1\n`,
    );
    execFileSync(TMUX as string, [
      ...["-f", config, "-L", where.socket, "start-server"],
    ]);
    // By the client that states DevHub's environment to it.
    const line = `${config}:2: invalid option: nosuch`;
    await server.spawn(agent(where));
    expect(said).toHaveLength(1);
    expect(said[0]!.shown).toContain(line);
    runtime.server.configRefused(line);
    expect(said).toHaveLength(1);
    expect(said[0]!.message).not.toContain(where.home);
    await server.kill(AGENT);
  });

  it("keeps a terminal whose program ended at once, with its last words and how it ended, and one that ends later goes with it", async () => {
    const where = place("at-once");
    const server = new TmuxPtyServer(runtimeOn(where));
    const terminal = (
      id: PtyId,
      file: string,
      args: string[],
      keepAfterExit = false,
    ): PtySpec => ({
      id,
      owner: { kind: "terminal" },
      workspaceId: WORKSPACE,
      root: where.root,
      command: { file, args, env: {} },
      keepAfterExit,
    });
    // Up before the stream, and there after every other has gone.
    await server.spawn(terminal(aPtyNamed("rstays001"), "/bin/cat", []));
    const anomalies: string[] = [];
    const { stream } = streamOn(where, anomalies);
    const ends: PtyEvent[] = [];
    stream.subscribe((event) => {
      if (event.kind === "exited") ends.push(event);
    });
    await stream.started;
    await server.spawn(
      terminal(aPtyNamed("rwords001"), "/bin/sh", [
        "-c",
        "echo last words; exit 3",
      ]),
    );
    await server.spawn(terminal(aPtyNamed("rnowhere1"), "/nowhere/tool", []));
    await server.spawn(
      terminal(
        aPtyNamed("rkept0001"),
        "/bin/sh",
        ["-c", "echo mine; exit 4"],
        true,
      ),
    );
    await server.spawn(
      terminal(aPtyNamed("rkilled01"), "/bin/sh", ["-c", "kill -9 $$"]),
    );
    // Closed before it has started for long.
    await server.spawn(terminal(aPtyNamed("rclosed01"), "/bin/cat", []));
    await server.kill(aPtyNamed("rclosed01"));
    await server.spawn(
      terminal(aPtyNamed("rlater001"), "/bin/sh", ["-c", "sleep 4"]),
    );

    const listed = async () =>
      new Map((await server.list()).map((one) => [one.id, one.exited]));
    const later = await untilIs(
      "the terminal that ended later gone with its program",
      listed,
      (seen) => !seen.has(aPtyNamed("rlater001")),
    );
    expect(later).toEqual(
      new Map([
        [aPtyNamed("rstays001"), undefined],
        [aPtyNamed("rwords001"), { code: 3, signal: null }],
        [aPtyNamed("rnowhere1"), { code: 127, signal: null }],
        [aPtyNamed("rkept0001"), { code: 4, signal: null }],
        [aPtyNamed("rkilled01"), { code: null, signal: "SIGKILL" }],
      ]),
    );
    // How it ended is in the picture, not in the screen.
    const screen = async (id: PtyId) =>
      (await server.text(id, { kind: "screen" })).screen.trimEnd();
    const picture = async (id: PtyId) =>
      new TextDecoder().decode((await server.snapshot(id)).vt);
    expect(await screen(aPtyNamed("rwords001"))).toBe("last words");
    expect(await picture(aPtyNamed("rwords001"))).toContain(
      "終了しました（終了コード 3）",
    );
    expect(await screen(aPtyNamed("rnowhere1"))).toContain("/nowhere/tool");
    expect(await picture(aPtyNamed("rnowhere1"))).toContain(
      "終了しました（終了コード 127）",
    );
    expect(await screen(aPtyNamed("rkilled01"))).toBe("");
    expect(await picture(aPtyNamed("rkilled01"))).toContain(
      "終了しました（シグナル SIGKILL）",
    );
    expect(await screen(aPtyNamed("rkept0001"))).toBe("mine");
    expect(await picture(aPtyNamed("rkept0001"))).toContain(
      "終了しました（終了コード 4）",
    );
    expect(ends).toContainEqual({
      kind: "exited",
      id: aPtyNamed("rwords001"),
      exit: { code: 3, signal: null },
    });
    expect(anomalies).toEqual([]);
    await server.kill(aPtyNamed("rwords001"));
    expect((await listed()).has(aPtyNamed("rwords001"))).toBe(false);
  });

  it("closes a shell that ended with 0 however soon, and keeps one that failed", async () => {
    const where = place("shell-at-once");
    const shell = join(where.root, "shell");
    const server = new TmuxPtyServer(runtimeOn(where, { shell: () => shell }));
    const start = (id: PtyId, ends: number, given: Partial<PtySpec> = {}) => {
      writeFileSync(shell, `#!/bin/sh\nexit ${String(ends)}\n`, {
        mode: 0o755,
      });
      return server.spawn({
        id,
        owner: { kind: "terminal" },
        workspaceId: WORKSPACE,
        root: where.root,
        keepAfterExit: false,
        ...given,
      });
    };
    const command = { file: "/bin/sh", args: ["-c", "exit 0"], env: {} };
    const listed = async () =>
      new Map((await server.list()).map((one) => [one.id, one.exited]));
    const ended = (count: number) =>
      untilIs(
        `${String(count)} ended terminals and no other`,
        listed,
        (seen) =>
          seen.size === count &&
          [...seen.values()].every((exit) => exit !== undefined),
      );
    await start(aPtyNamed("rshell000"), 0);
    await ended(0);
    await start(aPtyNamed("rshell005"), 5);
    await ended(1);
    // A container's shell is run by a command, and is a shell all the same.
    await start(aPtyNamed("rinside00"), 0, {
      command,
      context: { docker: "docker", containerId: "c1", mark: "m1" },
    });
    await ended(1);
    // A program that was given has its output to read.
    await start(aPtyNamed("rgiven000"), 0, { command });
    expect(await ended(2)).toEqual(
      new Map([
        [aPtyNamed("rshell005"), { code: 5, signal: null }],
        [aPtyNamed("rgiven000"), { code: 0, signal: null }],
      ]),
    );
  });

  it("keeps the same history in an engine fed the output as in a snapshot after it, once the screen is cleared", async () => {
    const where = place("stream-clear");
    const server = new TmuxPtyServer(runtimeOn(where));
    // The first clear is what a shell writes for Ctrl+L, the second ED 2 where
    // the cursor stands.
    await server.spawn({
      ...agent(where),
      command: {
        file: "/bin/sh",
        args: [
          "-c",
          "read x; printf 'one\\n\\033[H\\033[Jtwo\\n\\033[2Jthree\\n'; read x",
        ],
        env: {},
      },
    });
    const vt = await vendoredEngine();
    const rowsOf = (engine: VtPane) =>
      Array.from({ length: engine.screenRows }, (_, y) =>
        engine.screenRow(y)?.cells.join("").trimEnd(),
      );
    const { stream } = streamOn(where);
    const output: Uint8Array[] = [];
    const watched = await stream.watch(AGENT, (event) => {
      if (event.kind === "output") output.push(event.bytes);
    });
    const fed = engineOf(vt, watched.snapshot);
    void stream.input(AGENT, { kind: "keys", keys: [RETURN] });
    const rows = await untilIs(
      "the output after the clears",
      () => {
        for (const bytes of output.splice(0)) fed.write(bytes);
        return Promise.resolve(rowsOf(fed));
      },
      (seen) => seen.includes("three"),
    );
    expect(rows).toEqual(expect.arrayContaining(["one", "two", "three"]));
    expect(rows).toEqual(rowsOf(engineOf(vt, await server.snapshot(AGENT))));
    watched.dispose();
    await server.kill(AGENT);
  });

  it("gives a snapshot the lines the width wrapped as one, and every row its colours, as an engine fed the output has them", async () => {
    const where = place("stream-wrap");
    const server = new TmuxPtyServer(runtimeOn(where));
    const green = "\\033[32m";
    const printed = [
      `${"abcdefghij".repeat(5)} end`,
      // A wide character that does not fit at the edge.
      `${"x".repeat(19)}${"日本語".repeat(5)}`,
      "exactly twenty cells",
      "after",
      // Rows of one colour, full and not, on one line and on several.
      `${green}${"g".repeat(45)}\\033[0m`,
      `\\033[1;38;5;208;48;2;1;2;3m${"b".repeat(20)}\\n${"c".repeat(20)}\\n${"d".repeat(5)}\\033[0m`,
      "plain",
    ].join("\\n");
    await server.spawn({
      ...agent(where),
      command: {
        file: "/bin/sh",
        args: ["-c", `read x; printf '${printed}\\nlast\\n'; read x`],
        env: {},
      },
      size: { cols: 20, rows: 6 },
    });
    const vt = await vendoredEngine();
    /** Its text, whether it goes on in the next, and its colours. */
    const rowsOf = (engine: VtPane) => {
      const all = Array.from({ length: engine.screenRows }, (_, y) =>
        engine.screenRow(y),
      ).map((row) => [row?.cells.join("").trimEnd(), row?.wrapped]);
      engine.scroll(-all.length);
      const styles: unknown[] = [];
      for (let y = 0; y < all.length; y += engine.rows) {
        const frame = engine.read(true);
        const of = new Map(frame.styles);
        for (const row of frame.dirty)
          styles[(frame.top ?? 0) + row.y] = [...row.styles].map(
            (id, x) => (row.cells[x] === " " ? "" : of.get(id)) ?? "none",
          );
        engine.scroll(engine.rows);
      }
      return all.map((row, y) => [...row, styles[y]]);
    };
    const { stream } = streamOn(where);
    const output: Uint8Array[] = [];
    const watched = await stream.watch(AGENT, (event) => {
      if (event.kind === "output") output.push(event.bytes);
    });
    const fed = engineOf(vt, watched.snapshot);
    void stream.input(AGENT, { kind: "keys", keys: [RETURN] });
    const live = await untilIs(
      "the output",
      () => {
        for (const bytes of output.splice(0)) fed.write(bytes);
        return Promise.resolve(rowsOf(fed));
      },
      (seen) => seen.some(([text]) => text === "last"),
    );
    expect(live.filter(([, wraps]) => wraps === true).length).toBe(6);
    expect(rowsOf(engineOf(vt, await server.snapshot(AGENT)))).toEqual(live);
    const again = await stream.watch(AGENT, () => undefined);
    expect(rowsOf(engineOf(vt, again.snapshot))).toEqual(live);
    again.dispose();
    watched.dispose();
    await server.kill(AGENT);
  });

  it("gives a snapshot every row once at any width, wide characters and all, and its lines whole", async () => {
    const where = place("stream-reflow");
    const server = new TmuxPtyServer(runtimeOn(where));
    const long = [
      "abcdefghijklmnopqrstuvwxyz日本語日本語日本語",
      `x${"日本語".repeat(8)}`,
      "wide_at_the_end_of_the_row日",
      "✅🚀".repeat(12),
      // Several code points in one character.
      "🇯🇵👨‍👩‍👧👍🏽⚠️".repeat(5),
      "0123456789".repeat(9),
    ];
    await server.spawn({
      ...agent(where),
      command: {
        file: "/bin/sh",
        args: ["-c", `printf '%s\\n' "$@"; exec cat`, "sh", ...long, "last"],
        env: {},
      },
      size: { cols: 20, rows: 8 },
    });
    const vt = await vendoredEngine();
    const { stream } = streamOn(where);
    await untilIs(
      "the lines",
      () => server.text(AGENT, { kind: "screen" }),
      ({ screen }) => screen.includes("last"),
    );
    for (const cols of [20, 13, 8, 31, 7, 80, 9, 10, 11, 12]) {
      const first = await stream.watch(AGENT, () => undefined);
      await stream.resize(AGENT, { cols, rows: 8 });
      const { snapshot, dispose } = await stream.watch(AGENT, () => undefined);
      first.dispose();
      dispose();
      const engine = vt.open(snapshot.cols, snapshot.rows, 2000);
      engine.write(snapshot.vt);
      const total = snapshot.history + snapshot.rows;
      expect(new TextDecoder().decode(snapshot.vt).split("\r\n").length).toBe(
        total,
      );
      expect([cols, engine.screenRows]).toEqual([cols, total]);
      const rows = Array.from(
        { length: total },
        (_, y) => engine.screenRow(y)!,
      );
      const kept: Rows = {
        width: cols,
        height: total,
        cell: (x, y) => rows[y]?.cells[x] ?? " ",
        wrapped: (y) => rows[y]?.wrapped ?? false,
      };
      const text = selectedText(
        {
          anchor: { x: 0, y: 0 },
          head: { x: 0, y: total - 1 },
          unit: "line",
        },
        kept,
      );
      // The lines as tmux itself reads them: it forgets some wraps as it
      // fits wide characters again and again.
      const { screen } = await server.text(AGENT, { kind: "all" });
      const lines = screen.trimEnd().split("\n");
      expect([cols, text.trimEnd().split("\n")]).toEqual([
        cols,
        lines.map((line) => line.trimEnd()),
      ]);
      if (cols === 20) expect(lines).toEqual([...long, "last"]);
      engine.dispose();
    }
    await server.kill(AGENT);
  });

  it("fits a line of wide characters to any width whole, each row as full as it can be", async () => {
    const where = place("wide-reflow");
    const server = new TmuxPtyServer(runtimeOn(where));
    const line = `x${"日本語".repeat(14)}`;
    await server.spawn({
      ...agent(where),
      command: {
        file: "/bin/sh",
        args: ["-c", `printf '%s\\n' "$1" last; exec cat`, "sh", line],
        env: {},
      },
      size: { cols: 40, rows: 24 },
    });
    const { stream } = streamOn(where);
    await untilIs(
      "the line",
      () => server.text(AGENT, { kind: "screen" }),
      ({ screen }) => screen.includes("last"),
    );
    for (const cols of [40, 80, 41, 30, 31, 120, 80]) {
      const first = await stream.watch(AGENT, () => undefined);
      await stream.resize(AGENT, { cols, rows: 24 });
      first.dispose();
      const { screen } = await server.text(AGENT, { kind: "all" });
      expect([cols, screen.split("\n")[0]]).toEqual([cols, line]);
      // One cell for the x, two for each of the others.
      const rows = (
        await tmux(where, [
          "capture-pane",
          "-p",
          "-S",
          "-",
          "-t",
          `=${PTY_SESSION}:`,
        ])
      ).split("\n");
      const inFirst = Math.min(line.length, 1 + Math.floor((cols - 1) / 2));
      expect([cols, rows[0]]).toEqual([cols, line.slice(0, inFirst)]);
    }
    await server.kill(AGENT);
  });

  it("gives a snapshot the modes the program set, and no others", async () => {
    const where = place("stream-modes");
    const server = new TmuxPtyServer(runtimeOn(where));
    await server.spawn({
      ...agent(where),
      command: {
        file: "/bin/sh",
        args: [
          "-c",
          'stty -echo; echo ready; while read -r modes; do printf "$modes\\n"; done',
        ],
        env: {},
      },
    });
    const vt = await vendoredEngine();
    const { stream } = streamOn(where);
    await untilIs(
      "the program",
      () => server.text(AGENT, { kind: "screen" }),
      ({ screen }) => screen.includes("ready"),
    );
    const MODES = [7, 25, 1000, 1002, 1003, 1005, 1006];
    let round = 0;
    for (const [set, on] of [
      ["\\033[?1000h", [7, 25, 1000]],
      ["\\033[?1002;1006h", [7, 25, 1002, 1006]],
      ["\\033[?1003h\\033[?25l", [7, 1003, 1006]],
      ["\\033[?1006l\\033[?1005h\\033[?7l", [1003, 1005]],
      ["\\033[?1003;1005l\\033[?7;25h", [7, 25]],
    ] as const) {
      const done = `round ${String(++round)}`;
      await stream.input(AGENT, { kind: "text", text: `${set}${done}` });
      await stream.input(AGENT, { kind: "keys", keys: [RETURN] });
      await untilIs(
        done,
        () => server.text(AGENT, { kind: "screen" }),
        ({ screen }) => screen.includes(done),
      );
      const { snapshot, dispose } = await stream.watch(AGENT, () => undefined);
      dispose();
      const engine = vt.open(snapshot.cols, snapshot.rows, 2000);
      engine.write(snapshot.vt);
      expect(MODES.filter((mode) => engine.mode(mode))).toEqual(on);
      engine.dispose();
    }
    await server.kill(AGENT);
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

  it("lets a PTY nobody watches run on, and says what it writes again once watched", async () => {
    const where = place("stream-unwatched");
    const server = new TmuxPtyServer(runtimeOn(where));
    await server.spawn({
      ...agent(where),
      command: {
        file: "/bin/sh",
        args: ["-c", "stty -echo; while read -r last; do seq 1 $last; done"],
        env: {},
      },
    });
    const anomalies: string[] = [];
    const { stream } = streamOn(where, anomalies);
    const first = await stream.watch(AGENT, () => undefined);
    first.dispose();
    await stream.input(AGENT, { kind: "text", text: "40000\n" });
    await untilIs(
      "all it had to write",
      () => screenOf(server, AGENT),
      (screen) => screen.includes("40000"),
    );
    let written = "";
    const again = await stream.watch(AGENT, (event) => {
      if (event.kind === "output") written += text(event.bytes);
    });
    expect(text(again.snapshot.vt)).toContain("40000");
    await stream.input(AGENT, { kind: "text", text: "7\n" });
    await untilIs(
      "what it writes now",
      () => Promise.resolve(written),
      (now) => now.includes("7"),
    );
    again.dispose();
    expect(anomalies).toEqual([]);
    await server.kill(AGENT);
  });

  it("keeps as much history as is set, and a snapshot has all of it", async () => {
    const where = place("history");
    let lines = 3000;
    const runtime = runtimeOn(where, { historyLines: () => lines });
    const server = new TmuxPtyServer(runtime);
    let stream: ReturnType<typeof streamOn>["stream"] | undefined;
    const made = async (id: PtyId) => {
      await server.spawn({
        id,
        owner: { kind: "terminal" },
        workspaceId: WORKSPACE,
        root: where.root,
        command: {
          file: "/bin/sh",
          args: ["-c", "seq 1 2600; exec cat"],
          env: {},
        },
        size: { cols: 80, rows: 24 },
        keepAfterExit: false,
      });
      await untilIs(
        "the last line",
        () => screenOf(server, id),
        (screen) => screen.includes("2600"),
      );
      // It attaches to the session, which the first one makes.
      stream ??= streamOn(where).stream;
      const watched = await stream.watch(id, () => undefined);
      watched.dispose();
      return watched.snapshot;
    };
    // The first makes the session, the second a window in it.
    const first = await made(aPtyNamed("rhist0001"));
    expect(first.historyLimit).toBe(3000);
    expect(first.history).toBeGreaterThan(2500);
    expect(text(first.vt)).toMatch(/^1\b/u);
    lines = 100;
    await runtime.publishSettings();
    const shortened = await server.snapshot(aPtyNamed("rhist0001"));
    expect(shortened.historyLimit).toBe(100);
    expect(shortened.history).toBeLessThanOrEqual(100);
    expect(text(shortened.vt)).toContain("2600");
    // One not told of it (a machine that did not answer) has it with the next.
    lines = 3000;
    const second = await made(aPtyNamed("rhist0002"));
    expect(second.historyLimit).toBe(3000);
    expect(second.history).toBeGreaterThan(2500);
    expect((await server.snapshot(aPtyNamed("rhist0001"))).historyLimit).toBe(
      3000,
    );
    for (const id of [aPtyNamed("rhist0001"), aPtyNamed("rhist0002")])
      await server.kill(id);
  });

  it("gives a program the mouse through its view, as it asked: less scrolls on the wheel, vim's cursor goes where it is clicked", async () => {
    const where = place("mouse");
    const server = new TmuxPtyServer(runtimeOn(where));
    const vt = await vendoredEngine();
    const file = join(where.root, "lines.txt");
    writeFileSync(
      file,
      Array.from({ length: 200 }, (_, i) => `line ${String(i + 1)}`).join("\n"),
    );
    const terminal = (id: PtyId, file: string, args: string[]): PtySpec => ({
      id,
      owner: { kind: "terminal" },
      workspaceId: WORKSPACE,
      root: where.root,
      command: { file, args, env: {} },
      size: { cols: 80, rows: 24 },
      keepAfterExit: false,
    });
    const line = async (id: PtyId, at: number) =>
      (await server.text(id, { kind: "screen" })).screen.split("\n")[at] ?? "";
    const pointer = { shift: false, alt: false, ctrl: false };
    /** What the page tells the view of the mouse goes to the program. */
    const shown = async (id: PtyId, program: string, args: string[]) => {
      await server.spawn(terminal(id, program, [...args, file]));
      await untilIs(
        "the file's top",
        () => line(id, 0),
        (first) => first === "line 1",
      );
      const drawn: ControlToPage[] = [];
      const view = new PtyView({
        stream: streamOn(where).stream,
        id,
        vt,
        cols: 80,
        rows: 24,
        post: (message) => drawn.push(message),
        ended: () => undefined,
      });
      await untilIs(
        "the view's first picture",
        () => Promise.resolve(drawn.some((one) => one.kind === "pane")),
        (some) => some,
      );
      return view;
    };

    for (const [id, args] of [
      [aPtyNamed("rless0001"), ["--mouse"]],
      [aPtyNamed("rless0002"), []],
    ] as const) {
      const less = await shown(id, "/usr/bin/less", [...args]);
      less.receive({
        kind: "mouse",
        input: { ...pointer, x: 5, y: 5, action: "wheel-down", times: 3 },
      });
      await untilIs(
        "less scrolled by the wheel",
        () => line(id, 0),
        (first) => first !== "line 1" && /^line \d+$/u.test(first),
      );
      less.stop();
    }

    // The reports of today, and those before SGR's.
    for (const [id, reports] of [
      [aPtyNamed("rvim00001"), "sgr"],
      [aPtyNamed("rvim00002"), "xterm2"],
    ] as const) {
      const vim = await shown(id, "/usr/bin/vim", [
        "-u",
        "NONE",
        "-N",
        "-n",
        "-c",
        `set mouse=a ttymouse=${reports}`,
      ]);
      for (const action of ["press", "release"] as const)
        vim.receive({
          kind: "mouse",
          input: { ...pointer, x: 3, y: 10, action, button: 0 },
        });
      // It comes after the click, never before.
      vim.receive({ kind: "text", text: "iX\u001b" });
      await untilIs(
        "the X typed where the click put vim's cursor",
        () => line(id, 10),
        (clicked) => clicked === "linXe 11",
      );
      vim.stop();
    }
    for (const id of [
      aPtyNamed("rless0001"),
      aPtyNamed("rless0002"),
      aPtyNamed("rvim00001"),
      aPtyNamed("rvim00002"),
    ])
      await server.kill(id);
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
    const copied = await untilIs(
      "the clipboard event",
      () => Promise.resolve(events.find((event) => event.kind === "clipboard")),
      (event) => event !== undefined,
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
    await untilIs(
      "the first turn",
      async () =>
        await tmux(where, ["capture-pane", "-p", "-t", `=ag-${AGENT}:`]),
      (screen) => screen.includes("heard: remember this"),
    );

    expect(await agentsOn(server)).toEqual([AGENT, SECOND].sort());
    const moved = await ptyOf(server, AGENT);
    expect(await screenOf(server, moved)).toContain("heard: remember this");
    expect(await pidOf(server, moved)).toBe(pid);
    const sessions = await tmux(where, [
      "list-sessions",
      "-F",
      "#{session_name}",
    ]);
    expect(sessions).not.toContain(`ag-${AGENT}`);
    await server.input(moved, { kind: "text", text: "and this\r" });
    await untilIs(
      "a turn after the move",
      () => screenOf(server, moved),
      (screen) => screen.includes("heard: and this"),
    );
  });

  it("says once of an Agent's session it cannot take in, and takes it in once it can", async () => {
    const where = place("move-split");
    const said: ReturnType<typeof errorWire>[] = [];
    const server = new TmuxPtyServer(
      runtimeOn(where, {
        reportAnomaly: (failure, what) => said.push(errorWire(failure, what)),
      }),
    );
    await server.spawn(agent(where, SECOND));
    await legacyAgent(where, AGENT, OWNER);
    const extra = (
      await tmux(where, [
        "split-window",
        ...["-t", `=ag-${AGENT}:`, "-P", "-F", "#{pane_id}", "sleep 60"],
      ])
    ).trim();
    expect(await agentsOn(server)).toEqual([SECOND]);
    // Nothing moved, so the listing is not read a third time.
    const looks = () =>
      activityCounters
        .read()
        .counters.find((one) => one.name === COUNTER.tmuxListSessions)?.total ??
      0;
    const before = looks();
    expect(await agentsOn(server)).toEqual([SECOND]);
    expect(looks() - before).toBe(2);
    expect(said).toEqual([
      expect.objectContaining({
        detail: expect.stringContaining(
          `tmux のセッション ag-${AGENT} は、エージェントのペーン 1 つだけではなくなっているため、動いたまま残しました。`,
        ) as string,
      }),
    ]);
    await tmux(where, ["kill-pane", "-t", extra]);
    expect(await agentsOn(server)).toEqual([AGENT, SECOND].sort());
    expect(said).toHaveLength(1);
  });

  it("moves a Workspace's terminal from the build before into the PTY session: its tabs and splits as tmux laid them out, every pid kept", async () => {
    const where = place("move-terminal");
    const runtime = runtimeOn(where);
    await olderServer(where, OWNER);
    const server = new TmuxPtyServer(runtime);
    const otherRoot = join(where.root, "other");
    mkdirSync(otherRoot);
    const OTHER = aWorkspaceId("00000000-0000-4000-8000-0000000000e2");
    // No `devhub-pty` yet: the first session becomes it; the second's pane
    // is broken out into it.
    const first = await legacyTerminal(where, WORKSPACE, where.root, "split");
    const other = await legacyTerminal(where, OTHER, otherRoot, "single");
    // The session tmux used last, a person's own, has windows named as those
    // are: a name alone would be one of its windows.
    await tmux(where, [
      ...["new-session", "-d", "-s", "mine", "-n", first, "/bin/sh"],
      ...[";", "new-window", "-t", "=mine:", "-n", other, "/bin/sh"],
    ]);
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
    const terminals = listed.filter((one) => one.owner.kind === "terminal");
    expect(
      terminals.flatMap((one) => one.pid ?? []).sort((a, b) => a - b),
    ).toEqual(before);
    const sessions = await tmux(where, [
      "list-sessions",
      "-F",
      "#{session_name}",
    ]);
    expect(sessions).not.toContain("ws-");

    const mine = terminals.filter((one) => one.workspaceId === WORKSPACE);
    // As the terminals' own pages say them (`terminalPages.ts`).
    const strays = (ptys: readonly PtyInfo[]) =>
      ptys.map(({ id, adopted }) => ({
        page:
          adopted?.pages.find((one) => one.content.ptyId === id) ??
          newPage({ kind: "terminal", ptyId: id }),
        ...(adopted === undefined ? {} : { adopted }),
      }));
    const pages = takeIn(NO_PAGES, strays(mine));
    const layout = pages.layout!;
    // Each was the person's login shell.
    expect(mine.every((one) => one.shell !== undefined)).toBe(true);
    expect(layout.tabs).toHaveLength(2);
    // The second window was the one on screen.
    expect(layout.activeId).toBe(layout.tabs[1]!.id);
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
      NO_PAGES,
      strays(terminals.filter((one) => one.workspaceId === OTHER)),
    ).layout!;
    expect(theirs.tabs).toHaveLength(1);

    const { content } = pageIn(pages, paneIdsOf(layout.tabs[1]!.root)[0]!)!;
    if (content.kind !== "terminal") throw new Error("no terminal there");
    const id = content.ptyId;
    await server.input(id, { kind: "text", text: "echo moved-$((2+3))\r" });
    await untilIs(
      "the moved shell answering",
      async () => (await server.text(id, { kind: "screen" })).screen,
      (screen) => screen.includes("moved-5"),
    );
    // `self` finds the pane a `devhub` runs in by its controlling terminal: no
    // variable of DevHub's names a moved one.
    await server.input(id, { kind: "text", text: "echo at-$(tty)\r" });
    const tty = (await server.list()).find((one) => one.id === id)!.tty;
    expect(tty).toMatch(/^\/dev\//);
    await untilIs(
      "the moved shell naming its terminal",
      async () => (await server.text(id, { kind: "screen" })).screen,
      (screen) => screen.includes(`at-${tty}`),
    );
  });

  it("keeps an Agent running across a DevHub upgrade from before owners: adopted, moved, its pid and its conversation kept", async () => {
    const where = place("upgrade");
    await olderServer(where, undefined);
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

    // DevHub quits and the new build starts on the same server.
    const upgraded = runtimeOn(where);
    const sweeper = new SessionSweeper({
      adapterFor: async () => upgraded.owned,
      hostFilesFor: async () => ({
        list: async () => [],
        adopt: async () => undefined,
        remove: async () => undefined,
      }),
      accounted: () => ({
        workspaceIds: new Set([WORKSPACE]),
        agentIds: new Set([anAgentId(AGENT)]),
        whole: true,
      }),
      opensQuietly: async () => true,
      workspaceMachines: () => [THIS_MACHINE],
      remembered: () => [],
      forget: () => undefined,
      postponed: () => undefined,
      // Its Scratch, from before owners too, is nobody's to close: it is
      // the person's to answer for, as every session no owner names is.
      leftSockets: () => [],
      socketEmptied: () => undefined,
      strays: (_machine, sessions) => {
        expect(sessions.map((one) => one.record)).toEqual([
          { kind: "scratch", sessionName: SCRATCH_SESSION },
        ]);
      },
    });
    await sweeper.sweep(THIS_MACHINE);
    const after = new TmuxPtyServer(upgraded);
    expect(await agentsOn(after)).toEqual([AGENT]);
    const taken = await ptyOf(after, AGENT);
    expect(await pidOf(after, taken)).toBe(pid);
    expect(await screenOf(after, taken)).toContain("heard: remember this");
    // The Agent's own session became the PTY session; the Scratch waits for the
    // person.
    const sessions = (
      await tmux(where, ["list-sessions", "-F", "#{session_name}"])
    )
      .trim()
      .split("\n");
    expect(sessions.sort()).toEqual([PTY_SESSION, SCRATCH_SESSION].sort());
    await after.input(taken, { kind: "paste", text: "and this\n" });
    await untilIs(
      "a turn after the upgrade",
      () => screenOf(after, taken),
      (screen) => screen.includes("heard: and this"),
    );
    // Its own sweep may end it once the Agent is gone from the model.
    expect(
      (await upgraded.owned.markedSessions()).find(
        (one) => one.record.kind === "pty" && one.record.ptyId === taken,
      )?.owner,
    ).toBe(OWNER);
  });
});
