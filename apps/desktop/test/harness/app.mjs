// Start DevHub from this checkout on the harness profile, with a CDP port,
// and end it — and the tmux server it started — whatever happened.
//
// Like scripts/smoke_packaged_app.py's source run, every location a live
// DevHub owns moves: HOME, XDG_CONFIG_HOME, XDG_STATE_HOME and TMUX_TMPDIR into
// the run's directory, and the profile names the tmux socket
// (`devhub-harness`) and the data directories. The environment is an
// allowlist (`isolated.mjs`): host secrets never reach the app.
import { setTimeout as sleep } from "node:timers/promises";
import { execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  openSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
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
import { appDir, built, locations, PROFILE } from "./profile.mjs";
import { isolatedEnvironment } from "./isolated.mjs";

const electron = () =>
  execFileSync(join(appDir, "scripts", "electron-path.sh"))
    .toString()
    .trim();
const tmux = () => built("main/terminal/bundledTmux").bundledTmuxPath();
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
const cliBinary = () => built("main/shell/appRoot").cliBinaryPath();
const variables = () => built("main/cli/devhubLine").DEVHUB_VARIABLES;
/** What `devhub` starts when nothing answers: no DevHub of the person's. */
const NO_LAUNCH = ["/bin/false"];

/**
 * What a terminal of DevHub's has of where it is, to add to `cliEnv`: no
 * Agent's, and of a Workspace that is not open now.
 */
export const terminalOrigin = () => ({
  [variables().origin]: built("model/paneOrigin").originValue({
    machine: "local",
    workspaceId: "00000000-0000-4000-8000-000000000000",
  }),
});

/**
 * `devhub` in the folder `bin`, reaching the DevHub whose user data is at
 * `userData`: what "Install 'devhub' command in PATH" gives a person.
 */
export function installDevhub(bin, userData) {
  mkdirSync(bin, { recursive: true });
  const line = built("main/cli/devhubLine").devhubLine(
    {
      controlSocket: built("main/cli/protocol").controlSocketPath(userData),
      launchCommand: NO_LAUNCH,
    },
    cliBinary(),
    '"$@"',
  );
  writeFileSync(join(bin, "devhub"), `#!/bin/sh\n${line}\n`, { mode: 0o755 });
}

/**
 * Everything under each of `folders` trusted, as Settings ▸ Trust would have
 * it, before the DevHub of `userData` first starts: an Agent there starts
 * without asking. What a DevHub has remembered since is left as it is.
 */
export function trustUnder(userData, ...folders) {
  const { readFolderTrust, writeFolderTrust } = built(
    "main/storage/folderTrustFile",
  );
  const { unitKey } = built("model/trust");
  const path = folderTrustPath(userData);
  if (existsSync(path)) return;
  mkdirSync(dirname(path), { recursive: true });
  writeFolderTrust(path, {
    ...readFolderTrust(path).remembered,
    grants: folders.map((folder) => {
      const unit = {
        kind: "parent",
        machine: "local",
        path: realpathSync(folder),
      };
      return {
        kind: "unit",
        id: unitKey(unit),
        unit,
        grantedAt: new Date().toISOString(),
      };
    }),
  });
}

/** Where the DevHub of `userData` remembers what is trusted. */
export const folderTrustPath = (userData) =>
  join(
    built("model/profile").ownDirectory(userData),
    built("main/storage/recordFiles").STATE_FILES.folderTrust,
  );

/** Whether something on this machine answers on `port`. */
export const portInUse = (port) =>
  new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });

/** Whether a CDP target is the Settings window. */
export const isSettingsWindow = (target) =>
  target.type === "page" && target.url.includes("settings");

/**
 * Whether a debugging target is the window's own document. The runner of the
 * extensions' `ui` parts is a page with an `index.html` too.
 */
export const isShellDocument = (target) =>
  target.type === "page" &&
  target.url.startsWith(`${built("model/origins").SHELL_ORIGIN}/index.html`);

/** An isolated run's environment (`isolated.mjs`), the same on every machine. */
export function environment(paths, source = process.env) {
  return {
    ...isolatedEnvironment(paths, PROFILE, source),
    SHELL: "/bin/bash",
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    TZ: "UTC",
    NODE_ENV: "development",
    ELECTRON_ENABLE_LOGGING: "1",
  };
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
      for (;;) {
        const end = buffered.indexOf("\n");
        if (end < 0) return;
        const answer = JSON.parse(buffered.slice(0, end));
        buffered = buffered.slice(end + 1);
        // Still starting: the answer comes once it has.
        if (answer.held) continue;
        clearTimeout(timer);
        client.end();
        resolve(answer);
        return;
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
 * the user-data directory before the app starts; `starting`, to be handed the
 * app as soon as its process is there, not once it has started.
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
    starting = false,
  },
) {
  const env = { ...environment(paths), ...extraEnv };
  const { userDataDirectory: userData, tmuxSocketName } = locations(paths);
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
  const socket = built("main/cli/protocol").controlSocketPath(userData);
  /** What the app's own tmux answers, on the profile's server. */
  const ownTmux = (...args) =>
    execFileSync(tmux(), ["-L", tmuxSocketName, ...args], {
      env,
      stdio: ["ignore", "pipe", "ignore"],
    }).toString();
  const stop = () => {
    signalGroup(group, "SIGKILL");
    // DevHub leaves its tmux server running when it quits (its sessions
    // outlive it), so the run ends the server itself, and is not over until
    // the server and every pane's process are gone: a pane's bash writes
    // ~/.bash_history as it is hung up, and that write must not land in a
    // directory the caller is removing.
    const ask = (...args) => {
      try {
        return ownTmux(...args)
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
    tmuxSocketName,
  );
  spawn(
    process.execPath,
    [
      ownedKit,
      "watch",
      processToken(identify(process.pid), process.pid),
      groupToken(group),
      tmux(),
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
    if (!starting) await waitForControlSocket();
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
      await sleep(250);
    }
  }
  const cliEnv = {
    ...env,
    [variables().controlSocket]: socket,
    [variables().launchCommand]: JSON.stringify(NO_LAUNCH),
  };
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
    cliEnv,
    /** `devhub <args>` from `cwd`, as a person types it. */
    cli(args, cwd) {
      return execFileSync(cliBinary(), args, {
        cwd,
        env: cliEnv,
        timeout: 30_000,
      }).toString();
    },
    /** A Workspace starts with nothing: a tab of it with a terminal, as the person makes one. */
    newTab(folder) {
      return this.cli(
        ["--tell", "pane", "tab", "new", "--workspace", folder],
        folder,
      );
    },
    /** The app's own tmux, on the profile's server. */
    tmux: ownTmux,
    stop,
  };
}
