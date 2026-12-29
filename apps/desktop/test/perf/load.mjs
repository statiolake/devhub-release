// Main-process load harness: DevHub from this checkout (as `test/harness`
// starts it, under Xvfb), the orchestrator with TASKS tasks, and
// CLAUDE fake Claude Agents plus CODEX fake Codex Agents streaming at the
// real rate (fake-claude-stream.mjs, fake-codex-stream.mjs). Measures, from
// /proc, main's thread CPU and the CPU of every process of the app: each is
// named by `devhub --metrics` (Electron's metrics: the conversation engine,
// the pty host, the process host and the UI host by their service names, each
// renderer by the page it draws), and the rest of the app's process tree (an
// extension host, tmux clients, the Agents' CLIs) by its command. With
// --profile, takes main's CPU profile through `devhub --tell debug
// cpu-profile`, as a person would on their Mac.
//
//   ../../scripts/with-xvfb.sh node test/perf/load.mjs [--claude 4] [--codex 1] [--tasks 20]
//       [--seconds 20] [--idle] [--profile] [--out <dir>]
//
// --idle: the agents are started but never told anything (the idle case).
// Prints one JSON line: per phase, main's thread and each process's busy
// fraction (CPU / wall; 1 is one core). A step that fails (a task or an Agent
// not made) is in `errors`, and the run exits 1.
import { setTimeout as sleep } from "node:timers/promises";
import { mkdtempSync, readFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import minimist from "minimist";
import { freePort } from "../../src/main/loopback.ts";
import {
  linuxProcesses,
  linuxStat,
  saysGone,
} from "../../src/main/ownedProcess.testKit.ts";
import { startApp, trustUnder } from "../harness/app.mjs";
import {
  fakeClaudeIn,
  makeProfile,
  FAKE_STREAM_PROFILE,
} from "../harness/profile.mjs";

const argv = minimist(process.argv.slice(2), {
  boolean: ["idle", "profile"],
  default: { claude: 4, codex: 1, tasks: 20, seconds: 20, out: tmpdir() },
});
const here = new URL(".", import.meta.url).pathname;
const root = mkdtempSync(join(argv.out, "devhub-load-"));
const paths = makeProfile(root);
appendFileSync(
  paths.settings,
  FAKE_STREAM_PROFILE +
    '\n[[agent_profiles]]\nid = "fakecodex"\ndisplay_name = "FakeCodex"\nkind = "codex"\n' +
    `command = ${JSON.stringify(join(here, "fake-codex-stream.mjs"))}\n`,
);
// The orchestrator, its forks and handlers run `claude`: the harness's fake, which answers each message with one streamed paragraph.
const bin = fakeClaudeIn(root);
/** What a failed `devhub` call said: its stderr, else its stdout, else the error. */
const failure = (e) =>
  `${String(e.stderr ?? "")}${String(e.stdout ?? "")}`.trim() || String(e);
/** `root` and every process under it, now. */
function tree(root) {
  const children = new Map();
  for (const [pid, { ppid }] of linuxProcesses())
    children.set(ppid, [...(children.get(ppid) ?? []), pid]);
  const pids = [];
  const queue = [root];
  while (queue.length > 0) {
    const pid = queue.shift();
    pids.push(pid);
    queue.push(...(children.get(pid) ?? []));
  }
  return pids;
}
/**
 * A name for each process of the app: Electron's own, from `--metrics`, else
 * its command's file name. Several renderers of one page kind are told apart
 * by pid.
 */
function names(appPid) {
  const report = JSON.parse(app.cli(["--metrics"], paths.workspaceA));
  const named = new Map();
  for (const one of report.processes) {
    const name =
      one.pid === appPid
        ? "main"
        : (one.view?.surfaceKey ?? one.name ?? one.type ?? "unknown");
    named.set(one.pid, name);
  }
  for (const pid of tree(appPid)) {
    if (named.has(pid)) continue;
    let comm;
    try {
      comm = readFileSync(`/proc/${pid}/comm`, "utf8").trim();
    } catch (error) {
      if (saysGone(error)) continue; // gone since the walk
      throw error;
    }
    named.set(pid, comm);
  }
  return named;
}
/**
 * Busy fractions over `seconds`: main's thread, and each process of the app
 * (a name shared by several processes is summed), the whole tree as `total`.
 */
async function busy(appPid, seconds) {
  const named = names(appPid);
  const before = new Map(
    [...named.keys()].map((pid) => [pid, linuxStat(pid)?.busy]),
  );
  const thread = linuxStat(`${appPid}/task/${appPid}`).busy;
  const t = Date.now();
  await sleep(seconds * 1000);
  const wall = (Date.now() - t) / 1000;
  const fraction = (ms) => Math.round(ms / wall) / 1000;
  const processes = {};
  let total = 0;
  for (const [pid, name] of named) {
    const a = before.get(pid);
    const b = linuxStat(pid)?.busy;
    if (a === undefined || b === undefined) continue;
    total += b - a;
    processes[name] = (processes[name] ?? 0) + fraction(b - a);
  }
  return {
    mainThread: fraction(linuxStat(`${appPid}/task/${appPid}`).busy - thread),
    total: fraction(total),
    processes: Object.fromEntries(
      Object.entries(processes).sort(([, a], [, b]) => b - a),
    ),
  };
}

const app = await startApp(paths, {
  port: await freePort(),
  logPath: join(root, "app.log"),
  // Its folders trusted beforehand: nobody is here to answer the trust sheet.
  seed: (userData) => trustUnder(userData, root),
  env: {
    PATH: `${bin}:${process.env.PATH}`,
    // Main's startup stages on stderr (`diagnostics/startupTrace.ts`).
    DEVHUB_STARTUP_TRACE: "1",
    ...(argv.env
      ? Object.fromEntries([argv.env].flat().map((e) => e.split("=")))
      : {}),
  },
});
const tell = (...args) => app.cli(["--tell", ...args], paths.workspaceA);
const result = { root, errors: [] };
try {
  await sleep(5000);
  result.startIdle = await busy(app.child.pid, 10);
  try {
    tell("orchestrator", "start", "--root", paths.workspaceA);
  } catch (e) {
    result.errors.push(`orchestrator start: ${failure(e).slice(0, 300)}`);
  }
  // --profile-setup: main's profile across the tasks' and agents' making.
  const setupProfile = argv["profile-setup"]
    ? new Promise((resolve) => {
        const child = spawn(
          app.cliPath,
          ["--tell", "debug", "cpu-profile", "60"],
          { cwd: paths.workspaceA, env: app.cliEnv },
        );
        let text = "";
        child.stdout.on("data", (d) => (text += d));
        child.on("close", () => resolve(text.trim().split("): ").pop()));
      })
    : undefined;
  try {
    tell("orchestrator", "mode", "full");
  } catch (e) {
    result.errors.push(`orchestrator mode: ${failure(e).slice(0, 300)}`);
  }
  const tasks = [];
  const deadline = new Date(Date.now() + 7 * 86400_000)
    .toISOString()
    .slice(0, 16);
  for (let i = 0; i < argv.tasks; i++) {
    try {
      const said = tell(
        "task",
        "new",
        "--title",
        `Task ${i + 1}`,
        "--deadline",
        deadline,
      );
      const ref = /%\d+/.exec(said)?.[0];
      if (ref === undefined)
        throw new Error(`task new named no task: ${said.slice(0, 300)}`);
      tasks.push(ref);
    } catch (e) {
      result.errors.push(`task new: ${failure(e).slice(0, 300)}`);
      break;
    }
  }
  const agents = [];
  let task = 0;
  const start = (profile, n) => {
    for (let i = 0; i < n; i++) {
      // Each on a task of its own, managed: the orchestrator's working agents.
      const ref = tasks[task++];
      if (ref === undefined) {
        result.errors.push(
          `agent new: no task for ${profile}${i} (--tasks ${argv.tasks})`,
        );
        continue;
      }
      const args = [
        "agent",
        "new",
        "--workspace",
        paths.workspaceA,
        "--profile",
        profile,
        "--managed",
        "--task",
        ref,
        "--name",
        `${profile}${i}`,
      ];
      if (!argv.idle) args.push("--prompt", "work");
      try {
        agents.push(tell(...args).trim());
      } catch (e) {
        result.errors.push(`agent new: ${failure(e).slice(0, 300)}`);
      }
    }
  };
  start("fakestream", argv.claude);
  start("fakecodex", argv.codex);
  result.agents = agents.length;
  result.tasks = tasks.length;
  await sleep(8000);
  result.loaded = await busy(app.child.pid, argv.seconds);
  if (setupProfile) result.setupProfile = await setupProfile;
  if (argv.profile) {
    const out = tell(
      "debug",
      "cpu-profile",
      String(Math.min(argv.seconds, 20)),
    );
    result.profile = out.trim().split("): ").pop();
  }
  const log = readFileSync(join(root, "app.log"), "utf8").split("\n");
  const perf = log.filter(
    (l) => l.includes("[perf]") || l.includes("event loop blocked"),
  );
  result.perf = perf.slice(-6);
  // Main's startup stages, in ms from the first.
  const stages = log
    .map((l) => /\[startup-trace\] ([\d.]+) (.*)$/.exec(l))
    .filter((m) => m !== null);
  result.startup = Object.fromEntries(
    stages.map((m) => [m[2], Math.round(Number(m[1]) - Number(stages[0][1]))]),
  );
} finally {
  app.stop();
}
console.log(JSON.stringify(result));
if (result.errors.length > 0) process.exitCode = 1;
