// Start DevHub from this checkout on the harness profile, with a CDP port,
// and end it — and the tmux server it started — whatever happened.
//
// Like scripts/smoke_packaged_app.py's source run, every location a live
// DevHub owns moves: HOME, XDG_CONFIG_HOME, XDG_STATE_HOME and TMUX_TMPDIR into
// the run's directory, and the profile names the tmux socket
// (`devhub-harness`) and the data directories. The environment is an
// allowlist (see `PASSED`): host secrets never reach the app.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync } from "node:fs";
import net from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  groupToken,
  identify,
  isRunning,
  ownGroup,
  processToken,
  signalGroup,
} from "../../src/main/ownedProcess.testKit.ts";
import { appDir, PROFILE } from "./profile.mjs";

const electron = () =>
  execFileSync(join(appDir, "scripts", "electron-path.sh"))
    .toString()
    .trim();
const tmux = join(appDir, "out", "tmux", "bin", "tmux");
// Kills a process group if the process that started it ends first
// (`ownedProcess.testKit.ts watch`).
const ownedKit = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "src",
  "main",
  "ownedProcess.testKit.ts",
);
export const cliBinary = () => {
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  const os = process.platform === "darwin" ? "darwin" : "linux";
  return join(appDir, "out", "cli", `${os}-${arch}`, "devhub");
};

// The app's environment is an allowlist, not a copy of the host's: a token or
// cloud credential in the session that runs the harness (GH_TOKEN,
// GITHUB_TOKEN, AWS_*, ...) must not reach the app, its terminals or an Agent
// CLI it starts. Only what the app needs to run passes: the search path, the
// locale, a display, and the proxy and CA settings of the network it is on.
// A caller that wants anything else names it, in `startApp`'s `env`.
const PASSED = [
  /^(PATH|TERM|USER|LOGNAME|TMPDIR)$/,
  /^(LANG|LC_[A-Z]+)$/,
  /^(DISPLAY|WAYLAND_DISPLAY|XAUTHORITY)$/,
  /^(HTTPS?_PROXY|ALL_PROXY|NO_PROXY)$/i,
  /^(NODE_EXTRA_CA_CERTS|SSL_CERT_FILE|SSL_CERT_DIR)$/,
];

export function environment(paths, source = process.env) {
  const env = {};
  for (const [name, value] of Object.entries(source)) {
    if (value !== undefined && PASSED.some((pattern) => pattern.test(name)))
      env[name] = value;
  }
  Object.assign(env, {
    HOME: paths.home,
    XDG_CONFIG_HOME: paths.config,
    XDG_STATE_HOME: paths.state,
    XDG_DATA_HOME: join(paths.home, ".local", "share"),
    XDG_CACHE_HOME: join(paths.home, ".cache"),
    TMUX_TMPDIR: paths.tmux,
    DEVHUB_PROFILE: PROFILE,
    SHELL: "/bin/bash",
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    TZ: "UTC",
    NODE_ENV: "development",
    ELECTRON_ENABLE_LOGGING: "1",
  });
  return env;
}

function userDataDir(env) {
  const out = execFileSync(
    electron(),
    [join(appDir, "out", "main", "profilePaths.js")],
    {
      env: { ...env, ELECTRON_RUN_AS_NODE: "1" },
    },
  ).toString();
  const line = out
    .split("\n")
    .find((l) => l.startsWith("DEVHUB_USER_DATA_DIR="));
  if (!line)
    throw new Error(`profilePaths.js named no user data directory:\n${out}`);
  return line.slice("DEVHUB_USER_DATA_DIR=".length).replace(/^'|'$/g, "");
}

function ask(socket, request, timeoutMs = 20_000) {
  return new Promise((resolve, reject) => {
    const client = net.createConnection(socket);
    let buffered = "";
    const timer = setTimeout(() => {
      client.destroy();
      reject(new Error(`no answer to ${request.kind} within ${timeoutMs} ms`));
    }, timeoutMs);
    client.on("connect", () => client.write(`${JSON.stringify(request)}\n`));
    client.on("data", (chunk) => {
      buffered += chunk;
      const end = buffered.indexOf("\n");
      if (end >= 0) {
        clearTimeout(timer);
        client.end();
        resolve(JSON.parse(buffered.slice(0, end)));
      }
    });
    client.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

/**
 * Options beyond the port and the log: `scale`, the device scale factor; `env`,
 * variables added to the app's environment; `wrap`, ([file, args]) =>
 * [file, args], what actually runs; `seed`, (userData) => void, writes into
 * the user-data directory before the app starts.
 */
export async function startApp(
  paths,
  {
    port,
    size = [1400, 900],
    logPath,
    scale = 1,
    env: extraEnv = {},
    wrap,
    seed,
  },
) {
  const env = { ...environment(paths), ...extraEnv };
  const userData = userDataDir(env);
  mkdirSync(userData, { recursive: true });
  seed?.(userData);
  const args = [
    appDir,
    "--user-data-dir",
    userData,
    `--remote-debugging-port=${port}`,
    `--force-device-scale-factor=${scale}`,
    // Software GL on Xvfb either way; this keeps the compositor on the CPU
    // path every run, rather than whichever the driver probe chose.
    "--disable-gpu",
    `--window-size=${size[0]},${size[1]}`,
  ];
  if (process.getuid?.() === 0) args.push("--no-sandbox");
  const log = openSync(logPath, "w");
  const [file, argv] = wrap ? wrap([electron(), args]) : [electron(), args];
  const child = spawn(file, argv, {
    env,
    cwd: paths.home,
    stdio: ["ignore", log, log],
    detached: true,
  });
  const group = ownGroup(child);
  const main = identify(child.pid);
  const socket = join(userData, "devhub", "control.sock");
  const stop = () => {
    signalGroup(group, "SIGKILL");
    // DevHub leaves its tmux server running when it quits (its sessions
    // outlive it), so the run ends the server itself, and is not over until
    // the server and every pane's process are gone: a pane's bash writes
    // ~/.bash_history as it is hung up, and that write must not land in a
    // directory the caller is removing.
    const ask = (...args) => {
      try {
        return execFileSync(tmux, ["-L", `devhub-${PROFILE}`, ...args], {
          env,
          stdio: ["ignore", "pipe", "ignore"],
        })
          .toString()
          .split("\n")
          .filter((line) => line !== "")
          .map(Number);
      } catch {
        return []; // no server
      }
    };
    // Named as they are now, running: by the time they are looked for
    // again, their pids may be another process's.
    const owned = [
      ...new Set([
        ...ask("list-sessions", "-F", "#{pid}"),
        ...ask("list-panes", "-a", "-F", "#{pane_pid}"),
      ]),
    ].map(identify);
    ask("kill-server");
    const deadline = Date.now() + 10_000;
    for (;;) {
      const left = owned.filter(isRunning).map((one) => one.pid);
      if (left.length === 0) break;
      if (Date.now() > deadline)
        throw new Error(
          `the tmux server's processes ${left.join(", ")} outlived its kill-server by 10 s`,
        );
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  };
  // The app is its own group, its tmux server outside it; this ends both if
  // we end first (see the script).
  const tmuxSocket = join(
    paths.tmux,
    `tmux-${String(process.getuid?.() ?? 0)}`,
    `devhub-${PROFILE}`,
  );
  spawn(
    process.execPath,
    [
      ownedKit,
      "watch",
      processToken(identify(process.pid), process.pid),
      groupToken(group),
      tmux,
      tmuxSocket,
    ],
    {
      stdio: "ignore",
      detached: true,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    },
  ).unref();
  // An app that never came up is ended here: the caller has no handle to.
  try {
    await waitForControlSocket();
  } catch (error) {
    stop();
    throw error;
  }
  async function waitForControlSocket() {
    const deadline = Date.now() + 60_000;
    for (;;) {
      if (child.exitCode !== null)
        throw new Error(`the app exited (${child.exitCode}); see ${logPath}`);
      if (existsSync(socket)) {
        try {
          const reply = await ask(socket, { kind: "version" }, 2_000);
          if (reply.ok) break;
        } catch {
          // not listening yet
        }
      }
      if (Date.now() > deadline)
        throw new Error(`the app never answered on ${socket}; see ${logPath}`);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  return {
    child,
    /** The app's process group, named so that a pid given out since is not it. */
    group,
    /** The app's main process, named the same way (`ownedProcess.testKit.ts`). */
    main,
    env,
    socket,
    /** The app's user-data directory: its logs are in `logs/`. */
    userData,
    port,
    cliPath: cliBinary(),
    cliEnv: {
      ...env,
      DEVHUB_CONTROL_SOCKET: socket,
      DEVHUB_LAUNCH_COMMAND: '["/bin/false"]',
    },
    /** `devhub <args>` from `cwd`, as a person types it. */
    cli(args, cwd) {
      return execFileSync(cliBinary(), args, {
        cwd,
        env: {
          ...env,
          DEVHUB_CONTROL_SOCKET: socket,
          DEVHUB_LAUNCH_COMMAND: '["/bin/false"]',
        },
        timeout: 30_000,
      }).toString();
    },
    /** The app's own tmux, on the profile's server. */
    tmux(...args) {
      return execFileSync(tmux, ["-L", `devhub-${PROFILE}`, ...args], {
        env,
        stdio: ["ignore", "pipe", "ignore"],
      }).toString();
    },
    stop,
  };
}
