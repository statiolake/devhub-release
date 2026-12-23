// Quitting DevHub while it is busy or still starting, at many moments: DevHub from this
// checkout on the harness profile (`test/harness/app.mjs`: its own HOME, XDG
// directories, tmux socket and user data, nothing of an enclosing tmux), some
// work started, and a quit at a moment the seed picks (`docs/process-model.md`,
// "Quitting"). A run fails on:
//   - an exception main did not catch, a rejection nobody handled, or a
//     shutdown step that failed — what Electron would show as "A JavaScript
//     error occurred in the main process" among them — which the app writes
//     to `DEVHUB_TEST_MAIN_ERRORS` (`diagnostics/mainErrors.ts`);
//   - an ERROR line on main's log from `before-quit` on, or a WARN line of
//     the quit's own (`[devhub] quit: …`: a shutdown past its deadline,
//     effects left running, the model moved after the state was written);
//   - an app that does not end within 15 s, or ends other than with 0;
//   - a `state.json` that does not say the shutdown was clean, or a task or
//     Workspace a request was answered as made that is not on disk;
//   - the error file gone, or said not written;
//   - a run with nothing under way at the quit (no request unanswered, no
//     Agent running, no terminal running a command), or work refused before
//     it: a run that quits an idle app proves nothing;
//   - a second quit (`twice`) that did not join the shutdown under way;
//   - and for a quit while DevHub starts: a Workspace or an Agent of the last
//     run gone from `state.json`, a held `devhub` command told anything but
//     that DevHub was quit, a window that came up all the same, the login
//     shell or what its profile was running left behind, or (when the start
//     was held at that shell) a quit that found DevHub started.
//
//   ../../scripts/with-xvfb.sh node test/app/quit-fuzz.mjs [--seeds 6] [--first 1]
//       [--stride 1] [--scenario agents|orchestrator|terminal|cli|github|start]
//       [--quit term|int|twice|hidden|cli] [--keep] [--verbose]
//
// The scenarios: Agents starting (`agents`), the Orchestrator running with
// tasks being made (`orchestrator`), and it polling a fake GitHub
// (`github`), a burst through a Workspace's terminal (`terminal`), `devhub`
// commands in flight (`cli`), and DevHub starting on what a run before left
// (`start`: at a stage of the start the seed picks, `startupTrace.ts`; one the
// login shell's answer comes after has a shell that does not answer). The quits: SIGTERM, SIGINT (both `app.quit()`,
// as the menu's Quit is), a second quit 30 ms after the first (`twice`), the
// window closed (it hides) and then the quit (`hidden`), and a `devhub`
// command in flight as the quit comes (`cli`). Seed n is the scenario
// (n - 1) mod 6 with the quit (n - 1) mod 5, so 30 seeds are every scenario
// with every quit, and six in a row are every scenario and every quit. The
// moment is 0 to 6 s after the work was started (100 ms after a stage of the
// start), which its generator picks, so a failure is reproduced by its seed:
// `--first <seed> --seeds 1`. Every failure is printed with its stack; the
// run exits 1 if there was one. `--keep` keeps every run's directory.
import { execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import minimist from "minimist";
import {
  identifyFromFile,
  isRunning,
  signalProcess,
} from "../../src/main/ownedProcess.testKit.ts";
import { startApp, trustUnder } from "../harness/app.mjs";
import { makeProfile } from "../harness/profile.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const argv = minimist(process.argv.slice(2), {
  boolean: ["keep", "verbose"],
  string: ["scenario", "quit"],
  default: { seeds: 6, first: 1, stride: 1 },
});
const SCENARIOS = [
  "agents",
  "orchestrator",
  "terminal",
  "cli",
  "github",
  "start",
];
const QUITS = ["term", "int", "twice", "hidden", "cli"];
/** How long a quit may take, from the signal to the process gone. */
const EXIT_WITHIN_MS = 15_000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A small deterministic generator (mulberry32): the seed is the whole run. */
function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
  };
}

/**
 * `devhub <args>` without waiting: a request in flight when the quit comes.
 * `app.outstanding` counts this run's calls not yet answered.
 */
function cliAsync(app, args, cwd) {
  app.outstanding = (app.outstanding ?? 0) + 1;
  return new Promise((resolve) => {
    const child = spawn(app.cliPath, args, {
      cwd,
      env: app.cliEnv,
      timeout: 30_000,
    });
    let out = "";
    let ended = false;
    const done = (code) => {
      if (ended) return;
      ended = true;
      app.outstanding -= 1;
      resolve({ args, code, out: out.trim(), endedAt: Date.now() });
    };
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("error", (error) => {
      out += String(error);
      done(-1);
    });
    child.on("close", done);
  });
}

/** The fake GitHub, for the orchestrator's GitHub source (its README). */
async function startFakeGitHub(root, seed) {
  const server = join(here, "..", "fakeGitHub", "server.mjs");
  // From the seed, as everything else of a run is.
  const port = 18600 + (seed % 1000);
  const child = spawn(process.execPath, [server], {
    cwd: root,
    stdio: "ignore",
    env: {
      ...process.env,
      PORT: String(port),
      STATE_FILE: join(root, "fake-github.json"),
      LOG_FILE: join(root, "fake-github.log"),
    },
  });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try {
      const reply = await fetch(`${url}/_sim/reset`, {
        method: "POST",
        body: "{}",
      });
      if (reply.ok) break;
    } catch {
      // not listening yet
    }
    if (child.exitCode !== null)
      throw new Error(`the fake GitHub exited (${child.exitCode})`);
    await sleep(100);
  }
  for (let i = 0; i < 3; i++)
    await fetch(`${url}/_sim/issue`, {
      method: "POST",
      body: JSON.stringify({
        repo: "acme/alpha",
        title: `Quit issue ${i + 1}`,
        lane: "Todo",
      }),
    });
  return { child, url };
}

/**
 * Starts the scenario's work. Resolves once the quit may come — for the
 * Orchestrator, once it is running, so the quit lands in its passes — with
 * the requests still in flight.
 */
async function startWork(scenario, app, paths, next) {
  const tell = (...args) =>
    cliAsync(app, ["--tell", ...args], paths.workspaceA);
  const inFlight = [];
  switch (scenario) {
    case "agents": {
      // The Workspace first: an Agent is started in an open one.
      inFlight.push(
        Promise.resolve(
          await cliAsync(app, [paths.workspaceA], paths.workspaceA),
        ),
      );
      const count = 1 + Math.floor(next() * 3);
      for (let i = 0; i < count; i++)
        inFlight.push(
          tell(
            "agent",
            "new",
            "--workspace",
            paths.workspaceA,
            "--profile",
            "fake",
            "--unmanaged",
            "--name",
            `quit${i}`,
            "--prompt",
            "work",
          ),
        );
      break;
    }
    case "orchestrator":
    case "github": {
      const started = await tell(
        "orchestrator",
        "start",
        "--root",
        paths.workspaceA,
      );
      inFlight.push(Promise.resolve(started));
      if (scenario === "github" && started.code === 0) {
        // The quit lands among the polls: the first is waited for.
        const asked = await githubPolled(app, paths.workspaceA, 20_000);
        inFlight.push(
          Promise.resolve({
            args: ["(the GitHub source's first poll)"],
            code: asked ? 0 : 1,
            out: asked ? "" : "the GitHub source had not polled in 20 s",
            endedAt: Date.now(),
          }),
        );
      }
      inFlight.push(
        (async () => {
          const results = [await tell("orchestrator", "mode", "full")];
          const deadline = new Date(Date.now() + 7 * 86400_000)
            .toISOString()
            .slice(0, 16);
          for (let i = 0; i < 4; i++)
            results.push(
              await tell(
                "task",
                "new",
                "--title",
                `Quit task ${i + 1}`,
                "--deadline",
                deadline,
              ),
            );
          return results;
        })(),
      );
      break;
    }
    case "terminal": {
      // A Workspace's terminal, and a burst of output through it (a few
      // seconds of it: long enough to be under way when the quit comes).
      // The quit's delay counts from the burst running (`inFlight.ready`): a
      // quit before it, while DevHub still makes the terminal, has nothing
      // of the terminal's under way to prove anything about.
      // The Workspace starts with nothing: its terminal, as the person
      // starts one, once it is open.
      const opened = cliAsync(app, [paths.workspaceA], paths.workspaceA);
      inFlight.push(opened);
      inFlight.push(
        opened.then(() =>
          cliAsync(
            app,
            ["--tell", "pane", "tab", "new", "--workspace", paths.workspaceA],
            paths.workspaceA,
          ),
        ),
      );
      const burst = (async () => {
        await opened;
        for (let i = 0; i < 60; i++) {
          // The Workspace's terminal: a window of the PTY session, of kind
          // terminal (an Agent's are its others).
          const pty = ptyWindows(app).find(
            (window) => window.kind === "terminal",
          )?.id;
          if (pty !== undefined) {
            // Output until the quit, whenever it comes, from one process
            // (a loop would have the shell in front between its rounds):
            // the terminal is busy then, and `busyAtQuit` checks it is.
            app.tmux("send-keys", "-t", pty, "seq 1 1000000000", "Enter");
            for (let j = 0; j < 50; j++) {
              const command = app
                .tmux(
                  "display-message",
                  "-p",
                  "-t",
                  pty,
                  "#{pane_current_command}",
                )
                .trim();
              if (!SHELLS.has(command))
                return {
                  args: ["burst"],
                  code: 0,
                  out: "",
                  endedAt: Date.now(),
                };
              await sleep(20);
            }
            return {
              args: ["burst"],
              code: 1,
              out: "seq was not running 1 s after it was typed",
              endedAt: Date.now(),
            };
          }
          await sleep(100);
        }
        return {
          args: ["burst"],
          code: 1,
          out: "no terminal PTY appeared in 6 s",
          endedAt: Date.now(),
        };
      })();
      inFlight.push(burst);
      inFlight.ready = burst;
      break;
    }
    case "cli": {
      inFlight.push(cliAsync(app, [paths.workspaceA], paths.workspaceA));
      // Four callers asking one after another until the quit is sent, so
      // requests are under way whenever it comes, not only in the first
      // half second.
      for (let i = 0; i < 4; i++)
        inFlight.push(
          (async () => {
            const results = [];
            while (!app.quitSent)
              results.push(
                await (i % 2 === 0
                  ? tell("orchestrator", "status")
                  : cliAsync(app, ["--metrics"], paths.workspaceA)),
              );
            return results;
          })(),
        );
      break;
    }
    default:
      throw new Error(`no scenario ${scenario}`);
  }
  return inFlight;
}

/**
 * The stages of a start a quit is sent at, in order (the steps of
 * `bootstrapShell.ts`, as `startupTrace.ts` marks them). Up
 * to the wait for the login shell, the shell is one that does not answer, so
 * the quit is sure to find DevHub starting, whatever the machine is doing.
 */
const HELD_STAGES = [
  "main:ready",
  "main:devhubコマンドの受付",
  "main:設定の読み込み",
  "main:ウインドウの作成",
  "main:前回の状態の読み込み",
  "main:画面の表示",
];
const LATE_STAGES = [
  "main:ログインシェルの環境の読み取り",
  "main:ターミナルの起動",
  "main:起動の記録",
];
const HELD_REFUSAL = "起動の途中で終了しました";

/** The Workspaces and Agents of `state.json`, by their ids. */
function rowsKept(userData) {
  const state = JSON.parse(
    readFileSync(join(userData, "devhub", "state.json"), "utf8"),
  );
  return state.workspaces
    .flatMap((workspace) => [
      `the Workspace ${workspace.canonical_path}`,
      ...workspace.agents.map((agent) => `the Agent ${agent.agent_id}`),
    ])
    .sort();
}

/**
 * A run before the one that is quit: a Workspace opened and an Agent started
 * in it, quit once both are on disk. Its Agent runs on, as after any quit.
 */
async function runBefore(paths, options) {
  const app = await startApp(paths, options);
  try {
    const started = [
      await cliAsync(app, [paths.workspaceA], paths.workspaceA),
      await cliAsync(
        app,
        [
          ...["--tell", "agent", "new", "--workspace", paths.workspaceA],
          ...["--profile", "fake", "--unmanaged", "--name", "kept"],
          ...["--prompt", "work"],
        ],
        paths.workspaceA,
      ),
    ];
    for (const one of started)
      if (one.code !== 0)
        throw new Error(
          `the run before: \`devhub ${one.args.join(" ")}\` failed (${one.code}): ${one.out}`,
        );
    await quit("term", app, paths);
    if ((await exited(app.child, EXIT_WITHIN_MS)) === undefined)
      throw new Error("the run before did not end");
    const rows = rowsKept(app.userData);
    if (!rows.some((row) => row.startsWith("the Agent")))
      throw new Error("the run before kept no Agent");
    return rows;
  } catch (error) {
    app.stop();
    throw error;
  }
}

/**
 * A login shell that does not answer: bash's profile writes its shell's pid
 * and what it is running to `pids` and waits, deaf to SIGTERM as an
 * interactive shell is.
 */
function holdLoginShell(paths, pids) {
  writeFileSync(
    join(paths.home, ".bash_profile"),
    [
      "trap '' TERM",
      "sleep 60 &",
      `echo $! > '${pids}.child'`,
      `echo $$ > '${pids}.shell'`,
      "wait",
      "",
    ].join("\n"),
  );
}

/** Waits for `stage` of the start on the app's log. */
async function reached(app, logPath, stage) {
  const deadline = Date.now() + 60_000;
  while (!readFileSync(logPath, "utf8").includes(` ${stage}\n`)) {
    if (app.child.exitCode !== null || Date.now() > deadline)
      throw new Error(`the start never came to ${stage}`);
    await sleep(5);
  }
}

/** The windows of the app on the screen (Linux; elsewhere nobody can say). */
function windowsShown(app) {
  if (process.platform !== "linux") return [];
  try {
    return execFileSync(
      "xdotool",
      ["search", "--onlyvisible", "--pid", String(app.child.pid)],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    )
      .split("\n")
      .filter((line) => line !== "");
  } catch {
    return []; // none: xdotool then exits with 1
  }
}

/**
 * Whether the Orchestrator's GitHub source has read the fake within
 * `withinMs`, as `devhub --tell orchestrator status` says it.
 */
async function githubPolled(app, cwd, withinMs) {
  const until = Date.now() + withinMs;
  while (Date.now() < until) {
    const status = await cliAsync(
      app,
      ["--tell", "orchestrator", "status"],
      cwd,
    );
    if (/last GraphQL poll [^,]+ \(ok\)/.test(status.out)) return true;
    await sleep(250);
  }
  return false;
}

const SHELLS = new Set(["bash", "sh", "zsh", "fish", "dash"]);

/**
 * What was under way at the quit, or undefined: a run that quits an idle
 * app proves nothing. `requests` are the `devhub` requests not yet answered.
 */
function busyAtQuit(scenario, app, requests) {
  if (requests > 0) return `${requests} request(s) in flight`;
  const windows = ptyWindows(app);
  if (["agents", "orchestrator", "github"].includes(scenario)) {
    // An Agent is a window of the PTY session, named by its id.
    const agent = windows.find((window) => window.kind !== "terminal");
    return agent === undefined ? undefined : `an Agent running (${agent.name})`;
  }
  if (scenario === "terminal") {
    for (const window of windows.filter((one) => one.kind === "terminal")) {
      if (!SHELLS.has(window.command))
        return `the terminal running ${window.command}`;
    }
  }
  return undefined;
}

/**
 * The PTY session's windows: one per PTY (`pty/tmux/names.ts`), each with
 * its kind (`@devhub-pty-kind`: agent, agent-host or terminal) and the
 * program in front. None when there is no server or no session.
 */
function ptyWindows(app) {
  let listing = "";
  try {
    listing = app.tmux(
      "list-windows",
      "-t",
      "=devhub-pty",
      "-F",
      "#{window_id}\t#{window_name}\t#{@devhub-pty-kind}\t#{pane_current_command}",
    );
  } catch {
    // no tmux server, or no PTY session yet: nothing runs there
  }
  return listing
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const [id, name, kind, command] = line.split("\t");
      return { id, name, kind, command: command.trim() };
    });
}

/** Ask the app to quit the way `how` names. */
async function quit(how, app, paths) {
  const send = (signal) => {
    if (!signalProcess(app.main, signal))
      throw new Error(`the app was gone before its ${signal}`);
  };
  switch (how) {
    case "term":
      send("SIGTERM");
      return;
    case "int":
      send("SIGINT");
      return;
    case "twice":
      // A second request while the first shutdown runs: Quit pressed again,
      // or a signal on top of the menu's quit. Back to back, so the second
      // is answered while the first's shutdown awaits its first write; that
      // it joined is checked on the log (`joinedAgain`).
      send("SIGTERM");
      send("SIGINT");
      return;
    case "hidden": {
      // The window's close as a person closes it (it hides), then the quit.
      await closeWindow(app);
      send("SIGTERM");
      return;
    }
    case "cli":
      // `devhub --tell` in flight, then the quit, as an Agent's request
      // would be when a person quits.
      void cliAsync(
        app,
        ["--tell", "orchestrator", "status"],
        paths.workspaceA,
      );
      send("SIGTERM");
      return;
    default:
      throw new Error(`no quit ${how}`);
  }
}

/**
 * Close DevHub's window as a person does, and wait until it has hidden: on
 * Linux the window manager's close (`x-close.py`, Xvfb has none), on macOS
 * the File menu's close (System Events, which needs the Accessibility
 * permission). Not the page's own `window.close()`: Electron destroys the
 * window for that without asking it, so it neither hides nor tests a close.
 */
async function closeWindow(app) {
  if (process.platform === "linux") {
    const windows = windowsShown(app);
    if (windows.length !== 1)
      throw new Error(`DevHub shows ${windows.length} windows, not its one`);
    execFileSync("python3", [join(here, "x-close.py"), windows[0]]);
  } else if (process.platform === "darwin") {
    execFileSync("osascript", [
      "-e",
      `tell application "System Events" to tell (first process whose unix id is ${app.child.pid}) to click menu item "ウインドウを閉じる" of menu "ファイル" of menu bar 1`,
    ]);
  } else throw new Error(`no window close to send on ${process.platform}`);
  const deadline = Date.now() + 5000;
  while ((await cdpValue(app.port, "document.visibilityState")) !== "hidden") {
    if (Date.now() > deadline)
      throw new Error("the window's close did not hide it in 5 s");
    await sleep(50);
  }
}

/**
 * Waits for the window's first appearance. Its document says "visible" from
 * the start, before the window is shown (at its first paint), so where the
 * display can be asked, the window is to be there too.
 */
async function windowShown(app) {
  const deadline = Date.now() + 20_000;
  for (;;) {
    const visibility = await cdpValue(
      app.port,
      "document.visibilityState",
    ).catch(() => undefined); // no page to ask yet
    if (
      visibility === "visible" &&
      (process.platform !== "linux" || windowsShown(app).length === 1)
    )
      return;
    if (Date.now() > deadline)
      throw new Error("the window did not appear in 20 s");
    await sleep(50);
  }
}

/** `expression`'s value in the shell page (the window's own), over CDP. */
async function cdpValue(port, expression) {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const page = targets.find(
    (t) => t.type === "page" && /\/index\.html/.test(t.url),
  );
  if (!page)
    throw new Error(
      `no shell page among the app's CDP targets: ${targets.map((t) => t.url).join(", ")}`,
    );
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  const answered = new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`no answer to ${expression} in 5 s`)),
      5000,
    );
    ws.onmessage = (message) => {
      const reply = JSON.parse(String(message.data));
      if (reply.id !== 1) return;
      clearTimeout(timer);
      if (reply.error || reply.result?.exceptionDetails)
        reject(new Error(`${expression}: ${JSON.stringify(reply)}`));
      else resolve(reply.result?.result?.value);
    };
  });
  ws.send(
    JSON.stringify({
      id: 1,
      method: "Runtime.evaluate",
      params: { expression, returnByValue: true },
    }),
  );
  try {
    return await answered;
  } finally {
    ws.close();
  }
}

/** Waits for the app's process to end; its exit status, or undefined. */
function exited(child, withinMs) {
  if (child.exitCode !== null || child.signalCode !== null)
    return Promise.resolve({ code: child.exitCode, signal: child.signalCode });
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), withinMs);
    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
}

/**
 * Everything under the scratch root trusted, as Settings ▸ Trust would have it
 * after "Everything under …": an Agent there starts without asking.
 */
function trustRoot(userData, root) {
  trustUnder(userData, root);
}

/** The main log's lines from the shutdown on, which must have no ERROR. */
function mainLog(userData) {
  const log = join(userData, "logs", "devhub-main.log");
  return existsSync(log) ? readFileSync(log, "utf8") : undefined;
}

/** `quits`: how many the log is to have; the last is this run's. */
function shutdownErrors(userData, quits) {
  const text = mainLog(userData);
  if (text === undefined) return ["no main log"];
  const lines = text.split("\n");
  const said = lines.flatMap((line, at) =>
    line.includes("before-quit") ? [at] : [],
  );
  if (said.length !== quits)
    return [
      `the main log says before-quit ${said.length} times, for ${quits} quit(s)`,
    ];
  const from = said.at(-1);
  const errors = lines.filter((line) =>
    line.includes("[devhub] the test's error file"),
  );
  for (let i = from; i < lines.length; i++) {
    // The quit's own warnings are said as warnings on purpose (DevHub
    // leaves anyway), but each is what this test exists to catch: a
    // shutdown past its deadline, effects left running, a change to the
    // model after the state was written.
    if (/^\S+ WARN \[devhub\] quit: /.test(lines[i])) errors.push(lines[i]);
    if (!/^\S+ ERROR /.test(lines[i])) continue;
    // The stack lines that follow belong to it.
    let entry = lines[i];
    while (i + 1 < lines.length && !/^\d{4}-\d\d-\d\dT/.test(lines[i + 1]))
      entry += `\n${lines[++i]}`;
    errors.push(entry);
  }
  return errors;
}

/** What `results` say was made and is not in DevHub's files after the exit. */
function notKept(userData, results) {
  const read = (name) => {
    const file = join(userData, "devhub", name);
    return existsSync(file) ? readFileSync(file, "utf8") : "";
  };
  const tasks = read("orchestrator-tasks.json");
  const state = read("state.json");
  const lost = [];
  for (const one of results) {
    if (one.code !== 0) continue;
    const [first, ...rest] = one.args;
    if (first === "--tell" && rest[0] === "task" && rest[1] === "new") {
      const title = rest[rest.indexOf("--title") + 1];
      if (!tasks.includes(JSON.stringify(title)))
        lost.push(
          `task "${title}" was made, and is not in orchestrator-tasks.json`,
        );
    } else if (one.args.length === 1 && first.startsWith("/")) {
      // `devhub <folder>`: the Workspace opened.
      if (!state.includes(JSON.stringify(first).slice(1, -1)))
        lost.push(
          `the Workspace ${first} was opened, and is not in state.json`,
        );
    }
  }
  return lost;
}

/** `state.json`'s `shutdown.clean`, or why it could not be read. */
function shutdownClean(userData) {
  const file = join(userData, "devhub", "state.json");
  if (!existsSync(file)) return "no state.json";
  try {
    return JSON.parse(readFileSync(file, "utf8")).shutdown?.clean;
  } catch (error) {
    return `unreadable: ${error.message}`;
  }
}

async function runSeed(seed) {
  const next = random(seed);
  const scenario = argv.scenario || SCENARIOS[(seed - 1) % SCENARIOS.length];
  const how = argv.quit || QUITS[(seed - 1) % QUITS.length];
  // A window is there to be closed only once its pages are answered.
  const stages =
    how === "hidden" ? ["main:画面の表示"] : [...HELD_STAGES, ...LATE_STAGES];
  const stage =
    scenario === "start"
      ? stages[Math.floor(next() * stages.length)]
      : undefined;
  const held = stage !== undefined && HELD_STAGES.includes(stage);
  const delay = Math.floor(next() * (stage === undefined ? 6000 : 100));
  // Short: the control socket's path has to fit a socket address.
  const root = mkdtempSync(join(tmpdir(), "dh-quit-"));
  const paths = makeProfile(root);
  // Made here, empty: the app appends to it, and a file gone at the end is
  // a failure, not a pass (`diagnostics/mainErrors.ts`).
  const errorsFile = join(root, "main-errors.jsonl");
  writeFileSync(errorsFile, "");
  const bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  // The Orchestrator and its forks run `claude`: the harness's fake.
  symlinkSync(
    join(here, "..", "harness", "fake-claude.mjs"),
    join(bin, "claude"),
  );
  const env = {
    PATH: `${bin}:${process.env.PATH}`,
    DEVHUB_TEST_MAIN_ERRORS: errorsFile,
  };
  let github;
  if (scenario === "github") {
    github = await startFakeGitHub(root, seed);
    const fake = join(here, "..", "fakeGitHub");
    env.PATH = `${join(fake, "bin")}:${env.PATH}`;
    env.NODE_OPTIONS = `--require ${join(fake, "redirect.cjs")}`;
    env.FAKE_GITHUB_URL = github.url;
    // The Workspace is the repository the Project's issues are in.
    execFileSync("git", ["init", "-q", paths.workspaceA]);
    execFileSync("git", [
      "-C",
      paths.workspaceA,
      "remote",
      "add",
      "origin",
      "https://github.com/acme/alpha.git",
    ]);
    writeFileSync(
      paths.settings,
      `${readFileSync(paths.settings, "utf8")}\n[orchestrator.github]\nprojects = ["acme/1"]\n`,
    );
  }
  const logPath = join(root, "app.log");
  const label = `seed ${seed}: ${scenario}, quit ${how} ${delay} ms after ${stage ?? "the work began"}`;
  const failures = [];
  const loginShell = join(root, "login-shell");
  let app;
  try {
    const options = {
      port: 9900 + (seed % 400),
      logPath,
      size: [1000, 700],
      env,
      seed: (userData) => trustRoot(userData, root),
    };
    let inFlight = [];
    let kept;
    if (stage === undefined) {
      app = await startApp(paths, options);
      inFlight = await startWork(scenario, app, paths, next);
      await inFlight.ready;
    } else {
      kept = await runBefore(paths, options);
      if (held) holdLoginShell(paths, loginShell);
      app = await startApp(paths, {
        ...options,
        env: { ...env, DEVHUB_STARTUP_TRACE: "1" },
        seed: undefined,
        starting: true,
      });
      if (stage !== "main:ready") {
        // Asked as soon as there is a socket to ask on: it waits for the start.
        await reached(app, logPath, "main:devhubコマンドの受付");
        inFlight = [
          cliAsync(app, ["--tell", "orchestrator", "status"], paths.workspaceA),
        ];
      }
      await reached(app, logPath, stage);
      if (how === "hidden") await windowShown(app);
    }
    await sleep(delay);
    const busy =
      stage === undefined
        ? busyAtQuit(scenario, app, app.outstanding ?? 0)
        : `the start, past ${stage}`;
    if (busy === undefined)
      failures.push(
        "nothing was under way at the quit: the run proves nothing",
      );
    else if (argv.verbose) console.log(`  at the quit: ${busy}`);
    const shownAtQuit = held ? windowsShown(app).length : 0;
    let shown = shownAtQuit;
    const quitAt = Date.now();
    // The `cli` scenario's callers stop asking.
    app.quitSent = true;
    await quit(how, app, paths);
    // Nothing comes up once a start is quit.
    const watch = held
      ? setInterval(() => {
          shown = Math.max(shown, windowsShown(app).length);
        }, 50)
      : undefined;
    const status = await exited(app.child, EXIT_WITHIN_MS);
    clearInterval(watch);
    if (shown > shownAtQuit)
      failures.push(
        `${shown - shownAtQuit} window(s) came up after the quit of the start`,
      );
    if (status === undefined)
      failures.push(`did not exit within ${EXIT_WITHIN_MS} ms of the quit`);
    else if (status.code !== 0)
      failures.push(
        `exited with ${status.code ?? status.signal} ${Date.now() - quitAt} ms after the quit`,
      );
    // A request answered before the quit must have worked: a scenario whose
    // work was refused quits an idle app, and proves nothing.
    const settled = await Promise.race([
      Promise.allSettled(inFlight),
      sleep(5000).then(() => []),
    ]);
    const results = settled
      .flatMap((one) => (one.status === "fulfilled" ? [one.value].flat() : []))
      .filter((one) => one !== undefined);
    for (const one of results) {
      if (one.endedAt < quitAt && one.code !== 0)
        failures.push(
          `before the quit, \`devhub ${one.args.join(" ")}\` failed (${one.code}): ${one.out.slice(0, 400)}`,
        );
    }
    if (argv.verbose)
      for (const one of results)
        console.log(
          `  ${one.endedAt < quitAt ? "before" : "after "} the quit: ${one.code} devhub ${one.args.join(" ").slice(0, 80)}`,
        );
    failures.push(
      ...shutdownErrors(app.userData, stage === undefined ? 1 : 2).map(
        (line) => `logged: ${line}`,
      ),
    );
    if (stage !== undefined && status !== undefined) {
      const now = rowsKept(app.userData);
      for (const row of kept)
        if (!now.includes(row))
          failures.push(`${row} is not in state.json after the quit`);
    }
    if (held) {
      for (const one of results)
        if (one.code === 0 || !one.out.includes(HELD_REFUSAL))
          failures.push(
            `\`devhub ${one.args.join(" ")}\`, held for the start, was told: ${one.out.slice(0, 400)}`,
          );
      if (!/was still starting/.test(mainLog(app.userData) ?? ""))
        failures.push("the quit did not find DevHub starting");
      for (const file of [`${loginShell}.shell`, `${loginShell}.child`])
        if (existsSync(file) && isRunning(identifyFromFile(file)))
          failures.push(`${file.split(".").at(-1)} of the login shell runs on`);
    }
    // What a request was answered as done is on disk after the exit: every
    // task made (the task store, written through once the Orchestrator is
    // disposed) and every Workspace opened (`state.json`, written after the
    // effects under way ended).
    if (status !== undefined) failures.push(...notKept(app.userData, results));
    // The second quit joined the shutdown under way (`answerQuits`).
    if (
      how === "twice" &&
      !/asked again while shutting down/.test(mainLog(app.userData) ?? "")
    )
      failures.push("the second quit did not join the shutdown under way");
    // The shutdown's purpose: the next launch finds the state written and the
    // quit a clean one, not a crash to recover from.
    if (status !== undefined) {
      const clean = shutdownClean(app.userData);
      if (clean !== true)
        failures.push(
          `state.json does not say the shutdown was clean (${clean})`,
        );
    }
  } catch (error) {
    failures.push(`the run failed: ${error.stack ?? error}`);
  } finally {
    try {
      app?.stop();
    } catch (error) {
      failures.push(`ending the run: ${error.message}`);
    }
    github?.child.kill();
  }
  if (!existsSync(errorsFile))
    failures.push(`the error file ${errorsFile} is gone`);
  else {
    for (const line of readFileSync(errorsFile, "utf8").split("\n")) {
      if (line === "") continue;
      const record = JSON.parse(line);
      failures.push(
        `${record.kind} while ${record.phase}: ${record.stack ?? record.message}`,
      );
    }
  }
  if (failures.length === 0 && !argv.keep)
    rmSync(root, { recursive: true, force: true });
  return { label, failures, root };
}

let failed = 0;
const first = Number(argv.first);
for (let i = 0; i < Number(argv.seeds); i++) {
  const seed = first + i * Number(argv.stride);
  const { label, failures, root } = await runSeed(seed);
  if (failures.length === 0) {
    console.log(`ok   ${label}`);
    continue;
  }
  failed += 1;
  console.log(`FAIL ${label} (kept in ${root})`);
  for (const failure of failures)
    console.log(`  ${failure.replaceAll("\n", "\n    ")}`);
}
console.log(
  `quit-fuzz: ${Number(argv.seeds) - failed} of ${argv.seeds} seeds quit cleanly`,
);
if (failed > 0) process.exitCode = 1;
