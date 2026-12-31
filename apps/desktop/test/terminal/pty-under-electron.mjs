/* The lint config gives Node's globals to `.ts`/`.tsx` only, and this file is
   plain JavaScript because its interpreter has no TypeScript. */
/* global Buffer, URL, TextEncoder, process, setTimeout, clearTimeout */

/**
 * The whole terminal, end to end, on the real native module and a real tmux.
 *
 * `node-pty` is a native module built for DevHub's Electron, so this one test
 * cannot run under plain Node (`run-under-electron.sh`).
 */

import { makeTempDir } from "../../src/model/temp.testKit.ts";
import { endTmuxServer, tmuxSocketDirectory } from "../tmuxServer.ts";
import { until } from "../../src/model/waiting.testKit.ts";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";

import {
  nodePty,
  openPty,
  terminalEnvironment,
} from "../../out/test-terminal/main/terminal/pty.js";
import { AttachmentManager } from "../../out/test-terminal/main/terminal/attachments.js";
import { TerminalSurfaces } from "../../out/test-terminal/main/terminal/surfaces.js";
import { bundledTmux } from "../../out/test-terminal/main/terminal/bundledTmux.js";
import { TmuxTerminalRuntime } from "../../out/test-terminal/main/terminal/tmux.js";
import { pageTarget } from "../../out/test-terminal/main/terminal/ports.js";
import { pageSurfaceKey } from "../../out/test-terminal/ipc/terminal.js";
import { TmuxPtyServer } from "../../out/test-terminal/main/pty/tmux/tmuxPtyServer.js";
import { TmuxMachineStream } from "../../out/test-terminal/main/pty/tmux/machineStream.js";
import { PtyHost } from "../../out/test-terminal/main/ptyHost/host.js";
import { machineStreamKey } from "../../out/test-terminal/main/terminal/machineWatch.js";
import { LibGhosttyVt } from "../../out/test-terminal/main/ptyHost/vt/libghosttyVt.js";

/** This build of the modules is not where the app keeps them, so the app is named. */
const APP_DIR = fileURLToPath(new URL("../..", import.meta.url));
const TMUX = bundledTmux(APP_DIR);
// Never skipped on CI, nor by scripts/test-local.sh, which sets `CI` too.
if (TMUX === undefined && (process.env.CI ?? "") !== "") {
  throw new Error(
    "CI is set and there is no bundled tmux for the PTY tests: `pnpm --filter @devhub/desktop build:binaries` builds it",
  );
}

const killTmuxServer = (socket) => endTmuxServer(TMUX, socket);

// Unset, it throws, before a server is started.
tmuxSocketDirectory();

function deadline(promise, milliseconds, what) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error(`timed out waiting for ${what}`)),
        milliseconds,
      );
      // Not unref'd: that lets the process go idle, and the runner then reports
      // "cancelled" with no message instead of what was waited for.
    }),
  ]).finally(() => clearTimeout(timer));
}

function serverIsAlive(socket) {
  try {
    execFileSync(TMUX, ["-L", socket, "list-sessions"], {
      stdio: "ignore",
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * The test starts and stops its own server, so one that vanishes mid-run was
 * ended from outside (a global `pkill`, a cleanup script matching more than it
 * created): a different fact from the runtime misbehaving.
 */
async function withSocketGuard(socket, body) {
  try {
    await body();
  } catch (failure) {
    if (!serverIsAlive(socket)) {
      throw new Error(
        `the tmux server this test started on socket "${socket}" was gone before the test finished — something outside the test killed it (a global pkill, or a cleanup script matching more than it created). The failure underneath was: ${String(failure)}`,
        { cause: failure },
      );
    }
    throw failure;
  }
}

test("node-pty, DevHub's own dependency, drives a real child", async (t) => {
  assert.equal(typeof nodePty().spawn, "function");
  const cwd = makeTempDir("pty-");
  // Registered before anything can fail.
  t.after(() => rmSync(cwd, { recursive: true, force: true }));

  const pty = openPty({
    file: "/bin/sh",
    args: [],
    cwd,
    cols: 80,
    rows: 24,
    pixelWidth: 0,
    pixelHeight: 0,
    env: terminalEnvironment(process.env),
  });
  assert.ok(pty.pid > 0);
  let text = "";
  const sawMarker = new Promise((resolve) => {
    pty.onData((bytes) => {
      text += Buffer.from(bytes).toString("utf8");
      if (text.includes("devhub-pty-ok")) resolve();
    });
  });
  pty.write(new TextEncoder().encode("printf 'devhub''-pty-ok\\n'\n"));
  await deadline(sawMarker, 15_000, "the child to echo its marker");
  pty.kill();
});

/** Its ends deliver a task later, as `MessagePortMain`'s do. */
function portPair() {
  const make = () => {
    const listeners = { message: [], close: [] };
    const port = {
      peer: undefined,
      closed: false,
      postMessage(data) {
        const peer = port.peer;
        if (port.closed || peer.closed) return;
        setTimeout(() => {
          if (!peer.closed)
            for (const listener of peer.listeners.message) listener({ data });
        }, 0);
      },
      on(event, listener) {
        listeners[event].push(listener);
      },
      start() {},
      close() {
        port.closed = true;
        for (const listener of listeners.close) listener();
      },
      listeners,
    };
    return port;
  };
  const a = make();
  const b = make();
  a.peer = b;
  b.peer = a;
  return [a, b];
}

/** As the pty host's entry starts it. */
function spawnPipes(launch) {
  const child = spawn(launch.file, [...launch.args], {
    cwd: launch.cwd,
    env: launch.env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stdin.on("error", () => undefined);
  return {
    write: (text) => child.stdin.write(text),
    onData: (listener) =>
      child.stdout.on("data", (chunk) => listener(new Uint8Array(chunk))),
    onExit: (listener) =>
      child.on("exit", (code) => listener(code ?? undefined)),
    kill: () => child.kill(),
  };
}

const VT_WASM = new URL(
  "../../vendor/libghostty-vt/ghostty-vt.wasm",
  import.meta.url,
);

test(
  "a pane's view is a view in the pty host on the machine's stream, and detaching it keeps the PTY",
  { skip: TMUX === undefined ? "tmux is not installed" : false },
  async (t) => {
    const home = makeTempDir("tmux-pty-");
    const socket = `dhpty${process.pid}`;
    t.after(() => {
      killTmuxServer(socket);
      rmSync(home, { recursive: true, force: true });
    });

    await withSocketGuard(socket, async () => {
      const runtime = new TmuxTerminalRuntime({
        owner: "0123456789abcdef0123456789abcdef",
        // Nothing of an earlier build's to take in here.
        historyLines: () => 2000,
        named: () => ({ workspaces: new Set(), agents: new Set() }),
        context: { home, environment: { ...process.env } },
        tmux: { kind: "resolved", path: TMUX, environment: {} },
        shell: () => "",
        tmuxArgs: [],
        effectiveSocketName: socket,
        timeoutMs: 15_000,
        scratchDirectory: home,
      });
      // As `pane split` starts one.
      const server = new TmuxPtyServer(runtime);
      const WORKSPACE = "00000000-0000-4000-8000-00000000005c";
      const PANE = "00000000-0000-4000-8000-0000000000d1";
      await server.spawn({
        id: PANE,
        owner: { kind: "terminal" },
        workspaceId: WORKSPACE,
        root: home,
        keepAfterExit: false,
      });
      // In this process, with its real children.
      const fromHost = [];
      const host = new PtyHost({
        post: (message) => fromHost.push(message),
        loadVt: async () => LibGhosttyVt.load(readFileSync(VT_WASM)),
        openStream: (launch, ended) =>
          new TmuxMachineStream({
            process: spawnPipes(launch),
            ended,
            anomaly: (text) => {
              throw new Error(`the PTY stream said: ${text}`);
            },
          }),
      });
      t.after(() => host.stopAll());
      const [hostEnd, pageEnd] = portPair();
      host.receive({ type: "page", page: 1, viewLabel: "real-pty-window" }, [
        hostEnd,
      ]);
      const news = [];
      const replies = new Map();
      let nextRid = 1;
      const toHost = (request) =>
        new Promise((resolve) => {
          const rid = nextRid++;
          replies.set(rid, resolve);
          pageEnd.postMessage({ type: "control", rid, request });
        });
      let identity;
      pageEnd.on("message", ({ data }) => {
        if (data.type === "reply") {
          replies.get(data.rid)?.(data.result);
          return;
        }
        news.push(data.message);
        // As the surface does once it has painted one.
        if (data.message.kind === "pane" && identity !== undefined)
          void toHost({
            ...identity,
            message: { kind: "ack", seq: data.message.seq },
          });
      });
      // Main's side, reduced to what the ledger asks of it.
      let rid = 1;
      const hosted = {
        available: true,
        async open(spec) {
          const mine = rid++;
          const { route, ...rest } = spec;
          host.receive({
            type: "open",
            rid: mine,
            spec: { ...rest, page: 1, channelId: route.channelId },
          });
          const end = Date.now() + 15_000;
          while (Date.now() < end) {
            const answer = fromHost.find((m) => m.rid === mine);
            if (answer?.type === "opened") return 1;
            if (answer?.type === "open-failed") throw new Error(answer.message);
            await sleep(10);
          }
          throw new Error("the pty host did not answer the open");
        },
        stop(id, reason) {
          host.receive({ type: "stop", id, reason });
        },
      };
      const surfaces = new TerminalSurfaces({
        // Asserted, not ignored: a target on another machine answered with this
        // server would be a green test about nothing.
        runtimeFor: (machine) => {
          assert.equal(machine, "local");
          return Promise.resolve(runtime);
        },
        attachments: new AttachmentManager({
          randomBytes: (count) => new Uint8Array(randomBytes(count)),
          hosted,
        }),
      });
      const SURFACE = pageSurfaceKey(WORKSPACE, PANE);
      const target = pageTarget(
        "local",
        WORKSPACE,
        { id: PANE, content: { kind: "terminal", ptyId: PANE } },
        home,
      );
      const attach = () =>
        surfaces.attach({
          target,
          surfaceKey: SURFACE,
          viewLabel: "real-pty-window",
          size: { cols: 80, rows: 24, pixelWidth: 0, pixelHeight: 0 },
          route: { page: {}, channelId: "c" },
        });
      const receipt = await attach();
      identity = {
        surfaceKey: SURFACE,
        attachmentId: receipt.attachmentId,
        targetGeneration: receipt.targetGeneration,
      };

      // As the page would paint them.
      const screen = () => {
        const rows = [];
        for (const message of news) {
          if (message.kind !== "pane") continue;
          for (const row of message.frame.dirty)
            rows[row.y] = row.cells.join("").trimEnd();
        }
        return rows.join("\n");
      };
      const waitFor = (what, check) =>
        until(what, check, 20_000, { seen: screen });
      await waitFor("the pane's layout", () =>
        news.some((message) => message.kind === "layout"),
      );

      // The quotes split the marker in the command the shell echoes back, so
      // the echo does not match.
      const typed = await toHost({
        ...identity,
        message: {
          kind: "text",
          text: "printf 'DEVHUB_PTY_''ROUNDTRIP\\n'\r",
        },
      });
      assert.deepEqual(typed, { ok: true, value: undefined });
      await waitFor("the pane to echo the marker", () =>
        screen().includes("DEVHUB_PTY_ROUNDTRIP"),
      );

      // Broadcast (`pane broadcast`), here to a second real terminal with no
      // view at all. Each shell names a file by its own pid, so two shells that
      // ran the line leave two files.
      const OTHER = "00000000-0000-4000-8000-0000000000d2";
      await server.spawn({
        id: OTHER,
        owner: { kind: "terminal" },
        workspaceId: WORKSPACE,
        root: home,
        keepAfterExit: false,
      });
      const stream = machineStreamKey("local");
      const ran = (prefix) =>
        readdirSync(home).filter((name) => name.startsWith(prefix));
      host.receive({
        type: "broadcast",
        sets: [{ stream, ids: [PANE, OTHER] }],
      });
      await toHost({
        ...identity,
        message: { kind: "text", text: `: > ${home}/both-$$` },
      });
      await toHost({ ...identity, message: { kind: "keys", keys: ["<CR>"] } });
      await waitFor("both shells to run it", () => ran("both-").length === 2);
      await toHost({
        ...identity,
        message: { kind: "paste", text: `: > ${home}/pasted-$$` },
      });
      // A bracketed paste is text in the line, not a run.
      await toHost({ ...identity, message: { kind: "keys", keys: ["<CR>"] } });
      await waitFor(
        "both to take the paste",
        () => ran("pasted-").length === 2,
      );
      host.receive({ type: "broadcast", sets: [] });
      await toHost({
        ...identity,
        message: { kind: "text", text: `: > ${home}/alone-$$\r` },
      });
      await waitFor(
        "its own shell to run it",
        () => ran("alone-").length === 1,
      );
      await sleep(300);
      assert.deepEqual(
        [ran("both-").length, ran("pasted-").length, ran("alone-").length],
        [2, 2, 1],
      );
      await server.kill(OTHER);

      surfaces.detach({ ...identity, viewLabel: "real-pty-window" });
      assert.equal(surfaces.attachmentCount, 0);
      await waitFor("the view's end", () =>
        news.some((message) => message.kind === "ended"),
      );
      assert.deepEqual(news.at(-1), { kind: "ended", reason: "detached" });
      const listed = await server.list();
      assert.ok(
        listed.some((pty) => pty.id === PANE && pty.exited === undefined),
        "the PTY must survive its view",
      );

      // The stale handle is refused by identity, and the PTY underneath is
      // untouched.
      const replacement = await attach();
      const latest = await attach();
      assert.notEqual(replacement.attachmentId, latest.attachmentId);
      const stale = await toHost({
        surfaceKey: SURFACE,
        attachmentId: replacement.attachmentId,
        targetGeneration: replacement.targetGeneration,
        message: { kind: "visible", visible: true },
      });
      assert.equal(stale.ok, false);
      assert.equal(stale.error.code, "wrong_attachment");
      surfaces.detach({
        surfaceKey: SURFACE,
        attachmentId: latest.attachmentId,
        targetGeneration: latest.targetGeneration,
        viewLabel: "real-pty-window",
      });
      assert.equal(surfaces.attachmentCount, 0);
      hostEnd.close();
      await sleep(50);
      // Kept for the next page that shows it (`ptyHost/host.ts`'s pool).
      assert.equal(host.clientCount, 1);
      await server.kill(PANE);
      await waitFor("the pooled view's end", () => host.clientCount === 0);
    });
  },
);

/**
 * Run in Electron as Node, like the utility processes: Node marks what it
 * inherited close-on-exec when it starts, but Electron opens descriptors of its
 * own after that which are not.
 */
const FD_PROBE = (modules, helper) => `
import { spawn } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { openPty } from ${JSON.stringify(`${modules}/main/terminal/pty.js`)};
import { runChildHere } from ${JSON.stringify(`${modules}/main/terminal/childRun.js`)};
import { setExecCleanHelper } from ${JSON.stringify(`${modules}/main/terminal/cleanSpawn.js`)};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const leaky = readdirSync("/proc/self/fd").filter((fd) => {
  if (Number(fd) <= 2) return false;
  try {
    const flags = /flags:\\s*([0-7]+)/.exec(readFileSync("/proc/self/fdinfo/" + fd, "utf8"))[1];
    return (parseInt(flags, 8) & 0o2000000) === 0;
  } catch { return false; }
});
const hasLeaky = (pid) => readdirSync("/proc/" + pid + "/fd").some((fd) => leaky.includes(fd));
// Until the child is the program it was started as: between fork and exec it
// still holds every descriptor of its parent, and on a busy machine 150 ms
// can pass before the exec.
const execed = async (pid, name) => {
  for (let tries = 0; tries < 200; tries += 1) {
    try { if (readFileSync("/proc/" + pid + "/comm", "utf8").trim() === name) return; } catch {}
    await sleep(25);
  }
  throw new Error("pid " + pid + " never became " + name);
};
const result = { leaky };
const plain = spawn("sleep", ["5"], { stdio: "ignore" });
await execed(plain.pid, "sleep");
result.plain = hasLeaky(plain.pid);
plain.kill("SIGKILL");
setExecCleanHelper(${JSON.stringify(helper)});
const pty = openPty({ file: "/bin/sleep", args: ["5"], cwd: "/", cols: 80, rows: 24,
  pixelWidth: 0, pixelHeight: 0, env: { PATH: process.env.PATH } });
await execed(pty.pid, "sleep");
result.pty = hasLeaky(pty.pid);
result.ptyFds = readdirSync("/proc/" + pty.pid + "/fd").sort();
pty.kill();
const run = runChildHere({ file: "sleep", args: ["5"], cwd: undefined, env: process.env,
  stdin: undefined, stdoutBytes: 1024, stderrBytes: 1024, overflow: "truncate", streamOutput: false });
// The bounded command's sleep: not the two killed above, which can still be
// there, unreaped.
const sleeping = () => readdirSync("/proc").filter((e) => {
  if (!/^\\d+$/.test(e) || e === String(plain.pid) || e === String(pty.pid)) return false;
  try { const st = readFileSync("/proc/" + e + "/stat", "utf8");
    return st.includes("(sleep)") && st.slice(st.lastIndexOf(")") + 2).split(" ")[1] === String(process.pid);
  } catch { return false; } });
let mine = sleeping();
for (let tries = 0; mine.length === 0 && tries < 200; tries += 1) {
  await sleep(25);
  mine = sleeping();
}
result.bounded = mine.map(hasLeaky);
run.kill();
process.stdout.write(JSON.stringify(result));
process.exit(0);
`;

/**
 * node-pty's own closing in the child leaves some of them
 * (`main/terminal/pty.ts`). Read from /proc/<child>/fd, so Linux only.
 */
test(
  "what the pty host and the process host start holds nothing of theirs",
  { skip: process.platform !== "linux" },
  async () => {
    const directory = makeTempDir("exec-clean-");
    const helper = join(directory, "devhub-exec-clean");
    execFileSync("cc", [
      "-O2",
      "-o",
      helper,
      fileURLToPath(
        new URL("../../src/main/native/execClean.c", import.meta.url),
      ),
    ]);
    const probe = join(directory, "probe.mjs");
    writeFileSync(
      probe,
      FD_PROBE(
        new URL("../../out/test-terminal", import.meta.url).href,
        helper,
      ),
    );
    try {
      const output = await new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [probe], {
          env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
          stdio: ["ignore", "pipe", "inherit"],
        });
        let out = "";
        child.stdout.on("data", (chunk) => (out += chunk));
        child.on("error", reject);
        child.on("close", (code) =>
          code === 0 ? resolve(out) : reject(new Error(`probe exited ${code}`)),
        );
      });
      const result = JSON.parse(output);
      // The premise: a child started with nothing in the way has them.
      assert.ok(result.leaky.length > 0, "Electron has no descriptor to leak");
      assert.equal(result.plain, true);
      assert.equal(result.pty, false);
      assert.deepEqual(result.ptyFds, ["0", "1", "2"]);
      assert.deepEqual(result.bounded, [false]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);
