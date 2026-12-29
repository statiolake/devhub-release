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
import { LINE_HAS_KEYS } from "../harness/onScreen.mjs";
import { START_STEPS, stepTrace } from "../../src/main/shell/startSteps.ts";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { freePort } from "../../src/main/loopback.ts";
import { isSettingsWindow, trustUnder } from "../harness/app.mjs";
import {
  key,
  newRun,
  pointAt,
  type,
  until,
  windowOf,
} from "../harness/drive.mjs";

/** What a terminal says until its shell is there (`ControlTerminalSurface`). */
const CONNECTING = "ターミナルに接続中";

const run = await newRun("dh-slow-shell-");
const { root, paths } = run;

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

// Everything under the run's root trusted, so the Agent starts without asking.
const seed = (userData) => {
  trustUnder(userData, root);
};

const quit = async (app) => {
  app.child.kill("SIGTERM");
  await until(
    "the app has quit",
    () => app.child.exitCode !== null || app.child.signalCode !== null,
  );
};

const PROMPT = "hello from the run before";
const FILE = "src/core/core1.ts";

let app;
try {
  app = await run.start({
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
      await windowOf(port).inDocument(
        `JSON.stringify({
          words: document.body.innerText,
          lines: document.querySelectorAll(".view-line").length,
        })`,
      ),
    );
  await until("the file is in the Editor", async () => {
    const { lines } = await drawn(run.port);
    return lines > 3;
  });
  await quit(app);

  const keptDrawn = async (port) => {
    await until("what was kept is drawn", async () => {
      const { words, lines } = await drawn(port);
      return words.includes("kept") && words.includes("alpha") && lines > 3;
    });
    // X gives a window the keys some time after it is there.
    await until("the window has the keys", () =>
      windowOf(port).inDocument("document.hasFocus()"),
    );
  };

  /** The terminals that wait for their shell. */
  const waiting = async (port) =>
    (await drawn(port)).words.split(CONNECTING).length - 1;
  const commandLine = async (port) => {
    key("super+q", "colon");
    await until("the command line is open", () =>
      windowOf(port).inDocument(LINE_HAS_KEYS),
    );
  };

  // The second run: the shell waits.
  rmSync(go);
  const port = await freePort();
  const startedAt = Date.now();
  app = await run.start({
    port,
    logPath: secondLog,
    size: [1300, 850],
    seed,
    env: { DEVHUB_STARTUP_TRACE: "1" },
    starting: true,
  });
  await keptDrawn(port);
  run.held(
    `the Workspace, its Agent and the file are drawn (${String(Date.now() - startedAt)} ms)`,
  );
  await until("the terminal says that it is coming", async () =>
    (await drawn(port)).words.includes(CONNECTING),
  );
  // Into the terminal under the pointer, which is not there yet.
  const at = JSON.parse(
    await windowOf(port).inDocument(
      `(() => {
        const said = [...document.querySelectorAll("*")].findLast(
          (one) => one.childElementCount === 0 && one.textContent.startsWith(${JSON.stringify(CONNECTING)}),
        );
        const box = said.getBoundingClientRect();
        return JSON.stringify({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
      })()`,
    ),
  );
  pointAt(at.x, at.y, "click", "1");
  await sleep(200);
  type("echo kept-abcdefghij");
  key("Return");
  // "The same" below: another terminal, with the keys in it.
  key("super+q", "S");
  await until("the new pane is there", async () => (await waiting(port)) === 3);
  await sleep(200);
  type("echo new-$FROM_LOGIN-0123456789");
  key("Return");
  // The command line, opened and left again.
  await commandLine(port);
  key("Escape");
  key("super+q", "less");
  await until("Settings is open", async () =>
    (await windowOf(port).targets()).some(isSettingsWindow),
  );
  const log = readFileSync(secondLog, "utf8");
  assert.ok(
    !log.includes(` ${stepTrace(START_STEPS.loginEnvironment)}\n`),
    "the shell has not answered",
  );
  assert.doesNotMatch(log, /pty-host:launch/u, "and nothing was started");
  run.held("a pane was asked for, the command line and Settings opened");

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
  run.held("what was typed arrived in order, in the login shell's environment");
  await until("the conversation is there", async () =>
    (await drawn(port)).words.includes(PROMPT),
  );
  assert.doesNotMatch(
    readFileSync(secondLog, "utf8"),
    /asked for before the login shell|InvariantViolation|request failed/u,
    "nothing was asked too early",
  );
  run.held("nothing was asked for before it was there");
  await quit(app);

  // The third run is quit while its shell waits, and so does what was asked.
  rmSync(go);
  const lastPort = await freePort();
  app = await run.start({
    port: lastPort,
    logPath: join(root, "third.log"),
    size: [1300, 850],
    seed,
    starting: true,
  });
  await keptDrawn(lastPort);
  await commandLine(lastPort);
  type("pane split down");
  key("Return");
  // Beside the three of the run before.
  await until(
    "the new terminal waits",
    async () => (await waiting(lastPort)) === 4,
  );
  const quitAt = Date.now();
  await quit(app);
  const took = Date.now() - quitAt;
  assert.ok(took < 5_000, `the quit took ${String(took)} ms`);
  run.held("a quit does not wait for the shell");
} catch (error) {
  await run.threw(error);
} finally {
  run.end();
}
