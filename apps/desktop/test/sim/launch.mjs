#!/usr/bin/env node
// Starts an isolated DevHub on the harness (`../harness/app.mjs`, whose
// environment is an allowlist: no TMUX*, CLAUDE*, NVIM*, HOME and XDG_* in
// the scratch root) and stays up until it is killed. For simulated use
// (`docs/simulated-use.md`), never for a test stage.
//
//   node launch.mjs <root> [--port 9333] [--size 1400x900] [--scale 1]
//     [--settings-tail FILE] [--env NAME=VALUE]... [--puppet]
//     [--trust alpha|beta|home|PATH]... [--mode dark|light]
//
// `--mode` is `appearance.mode` (dark unless given): the profile's settings
// have an [appearance] table already, so a tail cannot set it (a table
// written twice is not TOML).
// `root` is a scratch directory; delete it when done. `--settings-tail`
// appends a TOML file to the profile's settings.toml (agent profiles,
// [orchestrator], ...); `@HOME@` and `@ROOT@` in it become the scratch HOME
// and root. `--env` adds to the app's environment (PATH for the fake gh,
// NODE_OPTIONS for the fetch redirect, SIM_DIR for the puppet). `--puppet`
// points the harness's own `fake` profile at `puppet-claude.mjs`: it is the
// first Claude profile, so the Orchestrator's sessions (which run the first
// Claude profile's command, `orchestratorLaunchProfile`) are puppets too,
// as is every `--profile fake` start. `--trust` grants a folder and all
// below it, as Settings ▸ Trust would (`workspaceA`, `workspaceB` or the
// scratch HOME by name, or a path). Writes <root>/state.json for cdp.mjs
// and x.sh. Stop it with SIGTERM to this node process (the app and its tmux
// server), or SIGHUP for a restart (the app only); never by a pattern that
// also matches flock or the display's helper. Start it under
// `scripts/with-xvfb.sh`, never `xvfb-run`: a killed xvfb-run leaves its
// Xvfb behind, holding every descriptor it was given (a caller's lock too).
//
// Agents run `devhub --tell …`, which a person has on PATH from "Install
// 'devhub' command in PATH" (`docs/devhub-cli.md`). The harness has none, so
// this writes that launcher as <root>/bin/devhub (the built CLI on this
// app's control socket) and puts <root>/bin first on the app's PATH, which
// its terminals and Agents inherit.
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { appendFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { signalGroup } from "../../src/main/ownedProcess.testKit.ts";
import { cliBinary, startApp } from "../harness/app.mjs";
import { makeProfile, writeSettings } from "../harness/profile.mjs";

const args = process.argv.slice(2);
const root = args[0] && !args[0].startsWith("--") ? resolve(args[0]) : null;
if (!root) {
  console.error("usage: node launch.mjs <root> [options]; see the header");
  process.exit(2);
}
const opt = (name) => {
  const at = args.indexOf(name);
  return at < 0 ? undefined : args[at + 1];
};
const env = {};
const trusted = [];
args.forEach((a, i) => {
  if (a === "--trust") trusted.push(args[i + 1]);
});
args.forEach((a, i) => {
  if (a !== "--env") return;
  const [k, ...v] = args[i + 1].split("=");
  env[k] = v.join("=");
});
const [w, h] = (opt("--size") ?? "1400x900").split("x").map(Number);
const port = Number(opt("--port") ?? 9333);
const tail = opt("--settings-tail");

const mode = opt("--mode") ?? "dark";
if (mode !== "dark" && mode !== "light")
  throw new Error(`--mode is dark or light, not ${mode}`);

const paths = makeProfile(root);
if (mode !== "dark") writeSettings(paths, mode);
if (args.includes("--puppet")) {
  const puppet = join(
    dirname(fileURLToPath(import.meta.url)),
    "puppet-claude.mjs",
  );
  const settings = readFileSync(paths.settings, "utf8");
  const swapped = settings.replace(
    /^command = ".*fake-claude\.mjs"$/m,
    `command = ${JSON.stringify(puppet)}`,
  );
  if (swapped === settings)
    throw new Error("--puppet: no fake-claude.mjs profile in the settings");
  writeFileSync(paths.settings, swapped);
}
if (tail) {
  appendFileSync(
    paths.settings,
    `\n${readFileSync(tail, "utf8").replaceAll("@HOME@", paths.home).replaceAll("@ROOT@", root)}`,
  );
}
// The launcher: the socket is read from state.json at each call, so it is
// right whichever run of the app wrote it.
const bin = join(root, "bin");
mkdirSync(bin, { recursive: true });
writeFileSync(
  join(bin, "devhub"),
  [
    "#!/bin/sh",
    "# The sim's 'devhub' on PATH (test/sim/launch.mjs).",
    `state=${JSON.stringify(join(root, "state.json"))}`,
    `DEVHUB_CONTROL_SOCKET=$(sed -n 's/.*"socket":"\\([^"]*\\)".*/\\1/p' "$state")`,
    "export DEVHUB_CONTROL_SOCKET",
    `export DEVHUB_LAUNCH_COMMAND='["/bin/false"]'`,
    `exec ${JSON.stringify(cliBinary())} "$@"`,
    "",
  ].join("\n"),
  { mode: 0o755 },
);
env.PATH = `${bin}:${env.PATH ?? process.env.PATH}`;
// One run of the app; a restart (SIGHUP) is another, by this same process,
// so its tmux server lives on: the harness ends the server when this
// process ends (`ownedProcess.testKit.ts watch`), which is what a SIGTERM is for.
const start = async () => {
  const logPath = join(root, `app-${Date.now()}.log`);
  const app = await startApp(paths, {
    port,
    size: [w, h],
    scale: Number(opt("--scale") ?? 1),
    logPath,
    env,
    seed: (userData) => {
      if (trusted.length === 0) return;
      const named = {
        alpha: paths.workspaceA,
        beta: paths.workspaceB,
        home: paths.home,
      };
      const dir = join(userData, "devhub");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "folder-trust.json"),
        JSON.stringify({
          version: 3,
          salt: randomBytes(32).toString("hex"),
          units: trusted.map((name) => ({
            unit: {
              kind: "parent",
              machine: "local",
              path: realpathSync(named[name] ?? name),
            },
            grantedAt: new Date().toISOString(),
          })),
          servers: [],
          legacyConfigs: [],
        }),
      );
    },
  }).catch((error) => {
    // The control socket lives deep in the scratch HOME (the user data
    // directory), and a Unix socket path has at most 107 bytes: under a long
    // root the app stops at startup with `listen EINVAL`.
    if (/listen EINVAL/.test(readFileSync(logPath, "utf8")))
      console.error(
        `${root} is too long a root for the app's control socket (a Unix socket path is at most 107 bytes): use a short one, like /tmp/sim.`,
      );
    throw error;
  });
  writeFileSync(
    join(root, "state.json"),
    JSON.stringify({
      port,
      socket: app.socket,
      cliPath: app.cliPath,
      pid: app.child.pid,
      paths,
      env: app.cliEnv,
    }),
  );
  console.log(
    `up: cdp ${port}, socket ${app.socket}, state ${root}/state.json`,
  );
  return app;
};
let app = await start();
let restarting = false;
const stop = () => {
  app.stop();
  process.exit(0);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
// SIGHUP: a restart — the app alone ends, as a person quitting it would, and
// starts again on this root; its tmux server (and the Agents on it) stays,
// because this process does. SIGTERM ends both, for the end of a run.
process.on("SIGHUP", async () => {
  if (restarting) return;
  restarting = true;
  const ended = new Promise((resolve) => {
    if (app.child.exitCode !== null || app.child.signalCode !== null) resolve();
    else app.child.once("exit", resolve);
  });
  signalGroup(app.group, "SIGKILL");
  await ended;
  console.log("restarting");
  app = await start();
  restarting = false;
});
setInterval(() => {
  if (!restarting && app.child.exitCode !== null) {
    console.log("the app exited", app.child.exitCode);
    process.exit(1);
  }
}, 2000);
