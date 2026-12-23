// A start whose login shell takes its time: DevHub from this checkout on the
// harness profile (`test/harness/app.mjs`), started again on what it kept,
// with a shell profile that waits until it is let go.
//
// The first run leaves a Workspace with a GUI Agent that has answered, a
// terminal and a file in the Editor, and is quit. In the second, while the
// login shell has not answered (`opensWithoutPrograms`, `src/main/shell/bootstrapShell.ts`):
//
// - the window is drawn with what was kept: the Workspace, the Agent, its
//   conversation, the file's text;
// - no program is started; a terminal says that it is still coming;
// - what is typed into it is kept, and a pane asked for with its chord is
//   there and takes keys too; the command line and Settings open.
//
// Once the shell answers, what was typed arrives, in order, and the new
// pane's shell has what the login shell gave: nothing started with the
// environment DevHub was launched with.
//
// The keys are X's, as a person's keyboard gives them (`xdotool`): the chords
// are read in main. CDP only reads the documents.
//
//   scripts/with-xvfb.sh node test/app/slow-login-shell.mjs   (after the build)
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  isShellDocument,
  startApp,
  freePort,
  trustUnder,
} from "../harness/app.mjs";
import { makeProfile } from "../harness/profile.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const root = mkdtempSync(join(tmpdir(), "dh-slow-shell-"));
const paths = makeProfile(root);
const secondLog = join(root, "second.log");
const go = join(root, "go");
writeFileSync(go, "");
// Asked for its environment the shell waits for `go`, for as long as this run's
// directory is there; and it alone gives
// `FROM_LOGIN`: a terminal's own shell is no login shell.
writeFileSync(
  join(paths.home, ".bash_profile"),
  `if [ -n "$DEVHUB_RESOLVING_ENVIRONMENT" ]; then
  until [ -e '${go}' ] || [ ! -d '${root}' ]; do sleep 0.05; done
fi
export FROM_LOGIN=yes
. "$HOME/.bashrc"
`,
);

async function until(what, check, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  let last;
  for (;;) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    if (Date.now() > deadline)
      throw new Error(`timed out: ${what}`, { cause: last });
    await sleep(50);
  }
}

// Everything under the run's root trusted, so the Agent starts without asking.
const seed = (userData) => {
  trustUnder(userData, root);
};

const xdotool = (...args) =>
  execFileSync("xdotool", args, { env: process.env }).toString();
const type = (text) => xdotool("type", "--delay", "30", text);
const key = (...keys) => xdotool("key", "--delay", "60", ...keys);

const targets = async (port) =>
  (await fetch(`http://127.0.0.1:${String(port)}/json/list`)).json();

/** One evaluation in the window's document. */
async function evaluate(port, expression) {
  const target = (await targets(port)).find(isShellDocument);
  if (target === undefined) return undefined;
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  try {
    const answer = new Promise((resolve, reject) => {
      ws.onclose = () => {
        reject(new Error("the page closed"));
      };
      ws.onmessage = (event) => {
        const message = JSON.parse(event.data);
        if (message.id !== 1) return;
        if (message.error || message.result.exceptionDetails)
          reject(new Error(JSON.stringify(message.error ?? message.result)));
        else resolve(message.result.result.value);
      };
    });
    ws.send(
      JSON.stringify({
        id: 1,
        method: "Runtime.evaluate",
        params: { expression, awaitPromise: true, returnByValue: true },
      }),
    );
    return await answer;
  } finally {
    ws.close();
  }
}

const quit = async (app) => {
  app.child.kill("SIGTERM");
  await until(
    "the app has quit",
    () => app.child.exitCode !== null || app.child.signalCode !== null,
  );
};
const check = (what) => {
  console.log(`ok - ${what}`);
};

const PROMPT = "hello from the run before";
const FILE = "src/core/core1.ts";

let app;
try {
  const firstPort = await freePort();
  app = await startApp(paths, {
    port: firstPort,
    logPath: join(root, "first.log"),
    size: [1300, 850],
    seed,
  });
  const tell = (...words) =>
    app.cli(["--tell", "--json", ...words], paths.workspaceA);
  const here = ["--workspace", paths.workspaceA];
  app.cli([paths.workspaceA], paths.workspaceA);
  tell(
    ...["agent", "new", ...here, "--profile", "fake", "--unmanaged"],
    ...["--name", "kept", "--prompt", PROMPT],
  );
  await until("the Agent has answered", () =>
    /"status":\s*"idle"/u.test(String(tell("agent", "list"))),
  );
  tell("pane", "split", "right", ...here, "--focus");
  tell("pane", "split", "down", ...here, "--focus");
  app.cli([join(paths.workspaceA, FILE)], paths.workspaceA);
  const drawn = async (port) =>
    JSON.parse(
      await evaluate(
        port,
        `JSON.stringify({
          words: document.body.innerText,
          lines: document.querySelectorAll(".view-line").length,
        })`,
      ),
    );
  await until("the file is in the Editor", async () => {
    const { lines } = await drawn(firstPort);
    return lines > 3;
  });
  await quit(app);

  const keptDrawn = (port) =>
    until("what was kept is drawn", async () => {
      const { words, lines } = await drawn(port);
      return words.includes("kept") && words.includes("alpha") && lines > 3;
    });

  // The second run: the shell waits.
  rmSync(go);
  const port = await freePort();
  const startedAt = Date.now();
  app = await startApp(paths, {
    port,
    logPath: secondLog,
    size: [1300, 850],
    seed,
    env: { DEVHUB_STARTUP_TRACE: "1" },
    starting: true,
  });
  await keptDrawn(port);
  check(
    `the Workspace, its Agent and the file are drawn (${String(Date.now() - startedAt)} ms)`,
  );
  await until("the terminal says that it is coming", async () =>
    (await drawn(port)).words.includes("ターミナルに接続中"),
  );
  // Into the terminal under the pointer, which is not there yet.
  const at = JSON.parse(
    await evaluate(
      port,
      `(() => {
        const said = [...document.querySelectorAll("*")].findLast(
          (one) => one.childElementCount === 0 && one.textContent.startsWith("ターミナルに接続中"),
        );
        const box = said.getBoundingClientRect();
        return JSON.stringify({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
      })()`,
    ),
  );
  const geometry = Object.fromEntries(
    xdotool("getwindowfocus", "getwindowgeometry", "--shell")
      .trim()
      .split("\n")
      .map((line) => line.split("=")),
  );
  xdotool(
    ...["mousemove", "--sync"],
    String(Math.round(Number(geometry.X) + at.x)),
    String(Math.round(Number(geometry.Y) + at.y)),
    ...["click", "1"],
  );
  await sleep(200);
  type("echo kept-abcdefghij");
  key("Return");
  // "The same" below: another terminal, with the keys in it.
  key("super+q", "S");
  await until("the new pane is there", async () => {
    const { words } = await drawn(port);
    return words.split("ターミナルに接続中").length - 1 === 3;
  });
  await sleep(200);
  type("echo new-$FROM_LOGIN-0123456789");
  key("Return");
  // The command line, opened and left again.
  key("super+q", "colon");
  await until("the command line is open", async () =>
    evaluate(
      port,
      `document.activeElement?.closest(".command-line, [class*='command-line']") !== null`,
    ),
  );
  key("Escape");
  key("super+q", "less");
  await until("Settings is open", async () =>
    (await targets(port)).some((one) => one.url.includes("settings")),
  );
  const log = readFileSync(secondLog, "utf8");
  assert.doesNotMatch(
    log,
    / main:ログインシェルの環境の読み取り\n/u,
    "the shell has not answered",
  );
  assert.doesNotMatch(log, /pty-host:launch/u, "and nothing was started");
  check("a pane was asked for, the command line and Settings opened");

  writeFileSync(go, "");
  const screens = () =>
    app
      .tmux("list-panes", "-a", "-F", "#{pane_id}")
      .trim()
      .split("\n")
      .map((pane) => app.tmux("capture-pane", "-p", "-t", pane));
  await until("what was typed ran", () => {
    const shown = screens().join("\n");
    return (
      /^kept-abcdefghij$/mu.test(shown) && /^new-yes-0123456789$/mu.test(shown)
    );
  }).catch((failure) => {
    throw new Error(`the terminals show:\n${screens().join("\n---\n")}`, {
      cause: failure,
    });
  });
  check("what was typed arrived in order, in the login shell's environment");
  await until("the conversation is there", async () =>
    (await drawn(port)).words.includes(PROMPT),
  );
  assert.doesNotMatch(
    readFileSync(secondLog, "utf8"),
    /asked for before the login shell|InvariantViolation|request failed/u,
    "nothing was asked too early",
  );
  check("nothing was asked for before it was there");
  await quit(app);

  // The third run is quit while its shell waits, and so does what was asked.
  rmSync(go);
  const lastPort = await freePort();
  app = await startApp(paths, {
    port: lastPort,
    logPath: join(root, "third.log"),
    size: [1300, 850],
    seed,
    starting: true,
  });
  await keptDrawn(lastPort);
  key("super+q", "colon");
  await sleep(300);
  type("pane split down");
  key("Return");
  await until("the new terminal waits", async () => {
    const { words } = await drawn(lastPort);
    return words.split("ターミナルに接続中").length - 1 === 3;
  });
  const quitAt = Date.now();
  await quit(app);
  const took = Date.now() - quitAt;
  assert.ok(took < 5_000, `the quit took ${String(took)} ms`);
  check("a quit does not wait for the shell");
} finally {
  app?.stop();
  rmSync(root, { recursive: true, force: true });
}
