/**
 * A tmux control client ends with the process that started it, however that
 * process ends: real processes, a real (bundled) tmux, the real helper.
 *
 * The pty host starts every `tmux -C attach-session` on pipes, and its stdin
 * closing was what was to end it. tmux does not always let it go: a client
 * the server still has output queued for when its reader goes away is never
 * told to exit (`server_client_check_exit` waits for `control_all_done`), and
 * such clients stayed attached, at their size, after the pty host was gone.
 * So the clients are started through `devhub-exec-clean --die-with`
 * (`ownedSpawnArgs`), and the kernel ends them with their owner.
 *
 * The owner here is a Node process that starts the client the way the pty
 * host does (`ptyHost/entry.ts`), on pipes, and never reads its stdout, so
 * the server has output queued for it — the case tmux gets wrong — before
 * the owner is SIGKILLed: nothing of the owner's runs at its end.
 *
 * A tmux call that fails (the server gone: "no server running") says what
 * it can of why: the server's pid and whether that process is still
 * running, the end of the server's own log (`tmux -v`, kept with the
 * scratch directory when the test fails), and what the run's harness
 * signalled meanwhile (`DEVHUB_KILL_LOG`). The server is a daemon, no child
 * of this process, so its exit status is not this test's to know; its log
 * says how it ended.
 */

import {
  execFileSync,
  spawn,
  spawnSync,
  type ChildProcess,
} from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  onTestFailed,
} from "vitest";
import { TMUX, killTmuxServer } from "../tmuxSockets";
import {
  identify,
  isRunning,
  signalProcess,
  type OwnedProcess,
} from "../../src/main/ownedProcess.testKit";
import {
  ownedSpawnArgs,
  setExecCleanHelper,
} from "../../src/main/terminal/cleanSpawn";

const SOURCE = fileURLToPath(
  new URL("../../src/main/native/execClean.c", import.meta.url),
);
const supported = process.platform === "linux" || process.platform === "darwin";
const compiler = supported && spawnSync("cc", ["--version"]).status === 0;

/** How long a client may outlive its owner. */
const BOUND_MS = 3_000;

/**
 * The owner: told what to run on its stdin (one JSON line), it starts that on
 * pipes, says the child's pid, and then holds the pipes without reading.
 */
const OWNER = `
const { spawn } = require("node:child_process");
let input = "";
process.stdin.on("data", (chunk) => {
  input += chunk;
  const end = input.indexOf("\\n");
  if (end < 0) return;
  const { file, args } = JSON.parse(input.slice(0, end));
  const child = spawn(file, args, { stdio: ["pipe", "pipe", "pipe"] });
  child.stdout.pause();
  child.stdin.write("refresh-client -C 120x40\\n");
  process.stdout.write(String(child.pid) + "\\n");
});
setInterval(() => undefined, 60_000);
`;

/**
 * The last `count` lines of a tmux log, but for its record of the busy
 * pane's output (`input_*`, `screen_write_*`, `grid_*`), which would bury
 * how the server ended.
 */
function tail(file: string, count: number): string {
  if (!existsSync(file)) return `(no ${file})`;
  const lines = readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => !/^\S+ (?:input_|screen_write_|grid_)/u.test(line));
  return lines.slice(-count - 1).join("\n");
}

/** What the run's harness signalled since `since` (an ISO time), from its kill log. */
function signalledSince(since: string): string {
  const file = process.env.DEVHUB_KILL_LOG;
  if (file === undefined || file === "")
    return "(no kill log: DEVHUB_KILL_LOG is not set)";
  if (!existsSync(file)) return `(nothing signalled: no ${file})`;
  const lines = readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line !== "" && line.slice(0, since.length) >= since);
  return lines.length === 0
    ? `(nothing signalled since ${since}, by ${file})`
    : lines.join("\n");
}

async function until(
  test: () => boolean,
  ms: number,
  what: string,
): Promise<void> {
  const deadline = Date.now() + ms;
  while (!test()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

describe.skipIf(TMUX === undefined || !compiler)(
  "a tmux control client and the process that started it",
  () => {
    let directory: string;
    const socket = `owner-${String(process.pid)}`;
    const owners: ChildProcess[] = [];
    const clients: OwnedProcess[] = [];
    /** The server this test started, and when: what a failed call explains. */
    let server:
      | { pid: number; owned: OwnedProcess | undefined; since: string }
      | undefined;
    let keep = false;

    function explained(error: unknown): Error {
      const said = error instanceof Error ? error.message : String(error);
      if (server === undefined) return new Error(said, { cause: error });
      const now = identify(server.pid);
      const state = isRunning(server.owned)
        ? "still running"
        : now === undefined
          ? "gone"
          : now.start === server.owned?.start
            ? "ended, not yet reaped"
            : "gone (another process has that pid now)";
      const logs = readdirSync(directory)
        .filter((name) => name.startsWith(`tmux-server-${String(server?.pid)}`))
        .map((name) => join(directory, name));
      return new Error(
        [
          said,
          `the tmux server (pid ${String(server.pid)}, started ${server.since}) is ${state}; its exit status is not this test's to know (a daemon, not its child)`,
          ...logs.map(
            (log) =>
              `--- the end of the server's log (${log}, kept):\n${tail(log, 60)}`,
          ),
          `--- what the harness signalled since the server started:\n${signalledSince(server.since)}`,
        ].join("\n"),
        { cause: error },
      );
    }

    const tmux = (...args: string[]): string => {
      try {
        return execFileSync(
          TMUX as string,
          ["-L", socket, "-f", "/dev/null", ...args],
          {
            encoding: "utf8",
            env: { ...process.env, LANG: "C.UTF-8" },
            // Where `-v` writes the server's log.
            cwd: directory,
          },
        );
      } catch (error) {
        throw explained(error);
      }
    };

    beforeAll(() => {
      directory = mkdtempSync(join(tmpdir(), "devhub-owner-"));
      const helper = join(directory, "devhub-exec-clean");
      const built = spawnSync("cc", [
        "-O2",
        "-Wall",
        "-Wextra",
        "-Werror",
        "-o",
        helper,
        SOURCE,
      ]);
      expect(built.status, built.stderr.toString()).toBe(0);
      setExecCleanHelper(helper);
    });

    afterEach(() => {
      for (const owner of owners.splice(0)) owner.kill("SIGKILL");
      // Gone, as they should be; one still running is that client.
      for (const client of clients.splice(0)) signalProcess(client, "SIGKILL");
      killTmuxServer(socket);
      server = undefined;
    });

    afterAll(() => {
      setExecCleanHelper(undefined);
      if (keep) console.error(`controlClientOwner: kept ${directory}`);
      else rmSync(directory, { recursive: true, force: true });
    });

    /** An owner with one attached control client; the client's pid. */
    async function ownerWithClient(): Promise<{
      owner: ChildProcess;
      client: OwnedProcess | undefined;
    }> {
      const owner = spawn(process.execPath, ["-e", OWNER], {
        stdio: ["pipe", "pipe", "inherit"],
        env: { ...process.env, LANG: "C.UTF-8" },
      });
      owners.push(owner);
      const owned = ownedSpawnArgs(
        TMUX as string,
        ["-L", socket, "-f", "/dev/null", "-C", "attach-session", "-t", "busy"],
        undefined,
        process.env,
        owner.pid,
      );
      expect(owned.args.slice(0, 2)).toEqual(["--die-with", String(owner.pid)]);
      const said = new Promise<number>((resolve) => {
        let out = "";
        owner.stdout?.on("data", (chunk: Buffer) => {
          out += chunk.toString();
          if (out.includes("\n")) resolve(Number(out.trim()));
        });
      });
      owner.stdin?.write(`${JSON.stringify(owned)}\n`);
      const pid = await said;
      const client = identify(pid);
      if (client !== undefined) clients.push(client);
      await until(
        () =>
          tmux("list-clients", "-F", "#{client_pid}")
            .split("\n")
            .includes(String(pid)),
        5_000,
        "the client attached",
      );
      return { owner, client };
    }

    it("ends within the bound when its owner is SIGKILLed with output queued for it", async () => {
      onTestFailed(() => {
        keep = true;
      });
      // A pane that never stops writing: the server always has output for
      // a client that has stopped reading.
      const since = new Date().toISOString();
      tmux(
        "-v",
        "new-session",
        "-d",
        "-s",
        "busy",
        "-x",
        "120",
        "-y",
        "40",
        "while :; do seq 1 300; sleep 0.005; done",
      );
      const pid = Number(tmux("display-message", "-p", "#{pid}").trim());
      server = { pid, owned: identify(pid), since };
      const started = await Promise.all(
        [0, 1, 2, 3].map(() => ownerWithClient()),
      );
      // Long enough for the unread pipe to fill and the server to queue.
      await new Promise((resolve) => setTimeout(resolve, 500));
      for (const { owner } of started) owner.kill("SIGKILL");
      await until(
        () => started.every(({ client }) => !isRunning(client)),
        BOUND_MS,
        `a control client outlived its owner by ${String(BOUND_MS)} ms: ${started
          .filter(({ client }) => isRunning(client))
          .map(({ client }) => String(client?.pid))
          .join(", ")}`,
      );
      expect(tmux("list-clients", "-F", "#{client_pid}").trim()).toBe("");
    }, 20_000);

    it("is not started at all for an owner that is already gone", () => {
      const owned = ownedSpawnArgs(
        "/bin/sh",
        ["-c", "echo started"],
        undefined,
        process.env,
        // Not this process's pid, so not the helper's parent.
        process.pid + 1_000_000,
      );
      const run = spawnSync(owned.file, [...owned.args], { encoding: "utf8" });
      expect(run.stdout).toBe("");
      expect(run.status).toBe(125);
    });
  },
);
