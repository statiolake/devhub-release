// Main-process load harness: DevHub from this checkout (as the stability
// suite starts it, under Xvfb), the orchestrator with TASKS tasks, and
// CLAUDE fake Claude Agents plus CODEX fake Codex Agents streaming at the
// real rate (fake-claude-stream.mjs, fake-codex-stream.mjs). Measures main's
// thread CPU (/proc) and, with --profile, takes main's CPU profile through
// `devhub --tell debug cpu-profile`, as a person would on their Mac.
//
//   xvfb-run -a node test/perf/load.mjs [--claude 4] [--codex 1] [--tasks 20]
//       [--seconds 20] [--idle] [--profile] [--out <dir>]
//
// --idle: the agents are started but never told anything (the idle case).
// Prints one JSON line: main's busy fraction (thread CPU / wall) per phase.
import {
  mkdtempSync,
  readFileSync,
  appendFileSync,
  mkdirSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import minimist from "minimist";
import { startApp } from "../stability/app.mjs";
import { makeProfile } from "../stability/profile.mjs";

const argv = minimist(process.argv.slice(2), {
  boolean: ["idle", "profile"],
  default: { claude: 4, codex: 1, tasks: 20, seconds: 20, out: tmpdir() },
});
const here = new URL(".", import.meta.url).pathname;
const root = mkdtempSync(join(argv.out, "devhub-load-"));
const paths = makeProfile(root, {});
appendFileSync(
  paths.settings,
  '\n[[agent_profiles]]\nid = "fakestream"\ndisplay_name = "FakeStream"\nkind = "claude"\n' +
    `command = ${JSON.stringify(join(here, "fake-claude-stream.mjs"))}\npresentation = "gui"\n` +
    '\n[[agent_profiles]]\nid = "fakecodex"\ndisplay_name = "FakeCodex"\nkind = "codex"\n' +
    `command = ${JSON.stringify(join(here, "fake-codex-stream.mjs"))}\npresentation = "gui"\n`,
);
// The orchestrator, its forks and handlers run `claude`: the stability suite's
// fake, which answers each message with one streamed paragraph.
const bin = join(root, "bin");
mkdirSync(bin, { recursive: true });
symlinkSync(
  join(here, "..", "stability", "fixture", "fake-claude.mjs"),
  join(bin, "claude"),
);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ticks = (pid) => {
  const stat = readFileSync(`/proc/${pid}/task/${pid}/stat`, "utf8");
  const f = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  return Number(f[11]) + Number(f[12]); // utime + stime, in 1/100 s
};
async function busy(pid, seconds) {
  const a = ticks(pid);
  const t = Date.now();
  await sleep(seconds * 1000);
  return (ticks(pid) - a) / 100 / ((Date.now() - t) / 1000);
}

const app = await startApp(paths, {
  port: 9300 + Math.floor(Math.random() * 500),
  logPath: join(root, "app.log"),
  env: {
    PATH: `${bin}:${process.env.PATH}`,
    ...(argv.env
      ? Object.fromEntries([argv.env].flat().map((e) => e.split("=")))
      : {}),
  },
});
const tell = (...args) => app.cli(["--tell", ...args], paths.workspaceA);
const result = { root };
try {
  await sleep(5000);
  result.startIdle = await busy(app.child.pid, 10);
  try {
    tell("orchestrator", "start", "--root", paths.workspaceA, "--gui");
  } catch (e) {
    result.orchestratorStart = String(e.stderr ?? e).slice(0, 300);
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
    result.mode = String(e.stderr ?? e).slice(0, 300);
  }
  const deadline = new Date(Date.now() + 7 * 86400_000)
    .toISOString()
    .slice(0, 16);
  for (let i = 0; i < argv.tasks; i++) {
    try {
      // The last is the goal; every one before it is placed before it.
      tell(
        "task",
        "new",
        "--title",
        `Task ${i + 1}`,
        "--memo",
        `memo ${i}`,
        "--deadline",
        deadline,
      );
    } catch (e) {
      result.taskNew = String(e.stderr ?? e).slice(0, 300);
      break;
    }
  }
  const agents = [];
  let task = 0;
  const start = (profile, n) => {
    for (let i = 0; i < n; i++) {
      // Each on a task of its own, managed: the orchestrator's working agents.
      const args = [
        "agent",
        "new",
        "--workspace",
        paths.workspaceA,
        "--profile",
        profile,
        "--gui",
        "--managed",
        "--task",
        String(++task),
        "--name",
        `${profile}${i}`,
      ];
      if (!argv.idle) args.push("--prompt", "work");
      try {
        agents.push(tell(...args).trim());
      } catch (e) {
        result.agentNew = String(e.stderr ?? e).slice(0, 300);
      }
    }
  };
  start("fakestream", argv.claude);
  start("fakecodex", argv.codex);
  result.agents = agents.length;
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
  const perf = readFileSync(join(root, "app.log"), "utf8")
    .split("\n")
    .filter((l) => l.includes("[perf]") || l.includes("event loop blocked"));
  result.perf = perf.slice(-6);
} finally {
  app.stop();
}
console.log(JSON.stringify(result));
