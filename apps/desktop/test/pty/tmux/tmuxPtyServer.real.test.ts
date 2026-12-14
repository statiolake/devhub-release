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
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scratchDirectory } from "../../terminal/scratch";
import { TMUX, killTmuxServer } from "../../tmuxSockets";
import { SessionSweeper } from "../../../src/main/shell/sessionSweep";
import {
  CancellationToken,
  SCRATCH_TARGET,
  socketName,
} from "../../../src/main/terminal/ports";
import { OperationDeadline } from "../../../src/main/terminal/command";
import { TmuxTerminalRuntime } from "../../../src/main/terminal/tmux";
import { TmuxPtyServer } from "../../../src/main/pty/tmux/tmuxPtyServer";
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
function runtimeOn(where: Place) {
  return new TmuxTerminalRuntime({
    owner: OWNER,
    context: { home: where.home, environment: { ...process.env } },
    tmux: {
      kind: "resolved",
      value: { path: TMUX as string, basename: "tmux" },
    },
    shell: { path: "/bin/sh", basename: "sh" },
    tmuxArgs: [],
    effectiveSocketName: socketName(where.socket),
    timeoutMs: 10_000,
    scratchDirectory: where.home,
    userTmuxConfigSource: join(where.home, "config", "tmux.conf"),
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

/** The machine's stream: one control client on the PTY session. */
function streamOn(where: Place, anomalies: string[] = []) {
  const child = spawn(
    TMUX as string,
    ["-L", where.socket, "-C", "attach-session", "-t", `=${PTY_SESSION}`],
    {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, TMUX: undefined, TMUX_PANE: undefined },
    },
  );
  children.push(child);
  let ended: string | undefined;
  const stream = new TmuxMachineStream({
    process: {
      write: (text) => child.stdin.write(text),
      onData: (listener) =>
        child.stdout.on("data", (chunk: Buffer) =>
          listener(new Uint8Array(chunk)),
        ),
      onExit: (listener) => child.on("exit", (code) => listener(code ?? undefined)),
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

  it("moves its own Agent's session from the build before into the PTY session, its pid and conversation kept", async () => {
    const where = place("move-own");
    const runtime = runtimeOn(where);
    await runtime.ensure(SCRATCH_TARGET);
    // A PTY already there: the old session's pane joins it as a window.
    const server = new TmuxPtyServer(runtime);
    await server.spawn(agent(where, SECOND));
    await legacyAgent(where, AGENT, OWNER);
    await tmux(where, ["send-keys", "-t", `=ag-${AGENT}:`, "-l", "remember this"]);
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
    const sessions = await tmux(where, ["list-sessions", "-F", "#{session_name}"]);
    expect(sessions).not.toContain(`ag-${AGENT}`);
    await server.input(AGENT, { kind: "text", text: "and this\r" });
    await until(
      () => screenOf(server),
      (screen) => screen.includes("heard: and this"),
      "a turn after the move",
    );
  });

  it("keeps an Agent running across a DevHub upgrade from before owners: adopted, moved, its pid and its conversation kept", async () => {
    const where = place("upgrade");
    const older = runtimeOn(where);
    await older.ensure(SCRATCH_TARGET);
    // The older DevHub knew no owners, and no PTY session.
    await legacyAgent(where, AGENT, undefined);
    await tmux(where, ["send-keys", "-t", `=ag-${AGENT}:`, "-l", "remember this"]);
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
      strays: (_machine, sessions) => {
        expect(sessions).toEqual([]);
      },
    });
    await sweeper.sweep("local");
    const after = new TmuxPtyServer(upgraded);
    expect((await after.list()).ptys.map((one) => one.id)).toEqual([AGENT]);
    expect(await pidOf(after)).toBe(pid);
    expect(await screenOf(after)).toContain("heard: remember this");
    // No PTY session before: the Agent's own session became it. (Scratch,
    // the older runtime's bootstrap anchor and accounted for by nothing,
    // was this DevHub's to close.)
    const sessions = (
      await tmux(where, ["list-sessions", "-F", "#{session_name}"])
    )
      .trim()
      .split("\n");
    expect(sessions).toEqual([PTY_SESSION]);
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
