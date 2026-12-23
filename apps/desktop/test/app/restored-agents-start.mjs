// A launch after the machine went down: DevHub from this checkout on the
// harness profile (`test/harness/app.mjs`), started again on what it kept,
// with the tmux server and every program in it gone.
//
// The first run opens a Workspace with a terminal and three GUI Agents: one that
// is idle, with words in its composer, one in the middle of a turn, with a
// message waiting for it to end, and one that could not start (its CLI is not
// there), with its first message waiting. DevHub and its tmux server are then
// killed at once (`app.stop`). In the second run (`docs/agent-gui.md`, "Its program
// gone"; `docs/decisions/layout.md`, record 5):
//
// - both Agents are where they were, asleep, and no CLI is started for them;
//   the draft and the waiting message are kept, and nothing is said as a
//   failure;
// - the terminal has a new shell, in the folder the old one was in;
// - a message to the idle one starts its CLI once, on its session;
// - the turn that was cut says so; the next message brings the waiting one with
//   it, each once;
// - the one that never started is there, saying so; 再試行 starts it and its
//   message goes, once.
//
// The second run also has something to say before its runtimes are up, a
// colour theme in the settings that nobody has: `bootstrapShell` raises
// that notice before the terminals are started, and a notice changes the projection.
// A projection change follows the machines' loops; a loop for the restored
// Agent's machine that existed then would ask for a reconcile round before
// the Agent adapter was wired, which ends the process
// (`AgentEffects.reconcile`'s invariant). The loops are made from the wiring
// (`MachineRounds.start`), so the second run comes up and its rounds
// run.
//
//   scripts/with-xvfb.sh node test/app/restored-agents-start.mjs   (after the build)
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  isShellDocument,
  startApp,
  freePort,
  trustUnder,
} from "../harness/app.mjs";
import { makeProfile } from "../harness/profile.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const root = mkdtempSync(join(tmpdir(), "dh-restore-"));
const paths = makeProfile(root);
const port = await freePort();
const secondPort = await freePort();

async function until(what, check, timeout = 60_000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await Promise.resolve()
      .then(check)
      .catch(() => undefined);
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await sleep(250);
  }
}

// Everything under the run's root trusted, so the Agent starts without asking.
const seed = (userData) => {
  trustUnder(userData, root);
};

// Two profiles of the harness's stand-in CLI, each start written down with its
// arguments: one that answers at once, and one whose turn does not get past its
// first step the first time it is started.
// A third has no command until `install` is called.
const starts = join(root, "starts.log");
const fakeClaude = fileURLToPath(
  new URL("../harness/fake-claude.mjs", import.meta.url),
);
const commandOf = (id) => join(root, id);
function install(id, first) {
  writeFileSync(
    commandOf(id),
    `#!/bin/sh\nstep=5\ngrep -q '^${id} ' '${starts}' || step=${String(first)}\n` +
      `printf '%s %s\\n' ${id} "$*" >> '${starts}'\n` +
      `FAKE_STEP_MS=$step exec '${process.execPath}' '${fakeClaude}' "$@"\n`,
    { mode: 0o755 },
  );
}
function profile(id) {
  return (
    `\n[[agent_profiles]]\nid = "${id}"\ndisplay_name = "${id}"\n` +
    `kind = "claude"\ncommand = ${JSON.stringify(commandOf(id))}\n`
  );
}
writeFileSync(starts, "");
install("quick", 5);
install("stuck", 600_000);
appendFileSync(
  paths.settings,
  profile("quick") +
    profile("stuck") +
    profile("absent") +
    // A notice holds until it is looked for here.
    "\n[general]\nnotice_seconds = 0\n",
);
/** Each start of a CLI so far, of profile `id`. */
const startsOf = (id) =>
  readFileSync(starts, "utf8")
    .split("\n")
    .filter((line) => line.startsWith(`${id} `));

/** An expression in the window's document (CDP). */
async function inDocument(on, expression) {
  const targets = await (
    await fetch(`http://127.0.0.1:${String(on)}/json/list`)
  ).json();
  const target = targets.find(isShellDocument);
  if (target === undefined) return undefined;
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  try {
    return await new Promise((resolve, reject) => {
      ws.onclose = () => {
        reject(new Error("the page closed"));
      };
      ws.onmessage = (event) => {
        const m = JSON.parse(event.data);
        if (m.id !== 1) return;
        if (m.error || m.result.exceptionDetails)
          reject(new Error(JSON.stringify(m.error ?? m.result)));
        else resolve(m.result.result.value);
      };
      ws.send(
        JSON.stringify({
          id: 1,
          method: "Runtime.evaluate",
          params: { expression, awaitPromise: true, returnByValue: true },
        }),
      );
    });
  } finally {
    ws.close();
  }
}

/** `devhub --tell --json <words>` of `app`, read. */
async function tell(app, ...words) {
  const { stdout } = await promisify(execFile)(
    app.cliPath,
    ["--tell", "--json", ...words],
    { cwd: paths.workspaceA, env: app.cliEnv, timeout: 60_000 },
  );
  return JSON.parse(stdout);
}

/** The restored model's Agents' names, from the state file. */
function agentsInState(userData) {
  const file = join(userData, "devhub", "state.json");
  if (!existsSync(file)) return [];
  const text = readFileSync(file, "utf8");
  return [...text.matchAll(/"temporary_name":\s*"(restored-[a-z]+)"/gu)].map(
    (match) => match[1],
  );
}

const DRAFT = "words not sent yet";
const WAITING = "after this turn";
const FIRST = "the first words of all";
const FOLDER = join(paths.workspaceA, "src");
/** The composer on screen of the Agent, and of no other: another's is there until the window has gone to this one. */
const composerOf = (agent) =>
  `[...document.querySelectorAll('[data-region-key$=":agent:${agent}"] textarea.conversation-composer-input')].find((one) => one.getClientRects().length > 0)`;

/** Type `words` in the composer of `agent`, on screen. */
const typed = (agent, words) =>
  `(() => {
    const field = ${composerOf(agent)};
    field.focus();
    return document.execCommand("insertText", false, ${JSON.stringify(words)});
  })()`;
/** Press the button on screen that `selector` or, with it, `label` finds. */
const pressed = (selector, label) =>
  `(() => {
    const button = [...document.querySelectorAll(${JSON.stringify(selector)})].find(
      (one) =>
        one.getClientRects().length > 0 &&
        !one.disabled &&
        (${JSON.stringify(label)} === undefined || one.textContent === ${JSON.stringify(label)}),
    );
    button?.click();
    return button !== undefined;
  })()`;
const onScreen = (words) =>
  `document.body.innerText.includes(${JSON.stringify(words)})`;

const draftsIn = (app) => {
  const file = join(app.userData, "devhub", "unsent.json");
  return existsSync(file) ? readFileSync(file, "utf8") : "";
};
async function agentCalled(app, name) {
  const { agents } = await tell(app, "agent", "list");
  const agent = agents.find((one) => one.name === name);
  assert.ok(agent, `${name} is in DevHub: ${JSON.stringify(agents)}`);
  return agent;
}
/** A file of the Agent's host (`hostScript.ts`), whichever profile's folder it is in. */
function hostFile(id, name) {
  const under = join(paths.home, ".devhub");
  const folder = readdirSync(under).find((one) =>
    existsSync(join(under, one, id, name)),
  );
  assert.ok(folder, `the host of ${id} has ${name}`);
  return join(under, folder, id, name);
}

let failed = false;
let second;
let terminal;
let drafts;
try {
  // The first run: a Workspace, and a GUI Agent in it, written down.
  const first = await startApp(paths, {
    port,
    logPath: join(root, "first.log"),
    size: [1200, 800],
    seed,
  });
  try {
    first.cli([paths.workspaceA], paths.workspaceA);
    const start = (name, profileId, prompt) =>
      tell(
        first,
        ...["agent", "new", "--workspace", paths.workspaceA],
        ...["--profile", profileId, "--unmanaged", "--name", name],
        ...["--prompt", prompt],
      );
    await start("restored-idle", "quick", "hello");
    await start("restored-cut", "stuck", "a long piece of work");
    await until("the first Agent's turn is over", async () => {
      const idle = await agentCalled(first, "restored-idle");
      return idle.status === "idle" && idle.state.turn !== "connecting";
    });
    await until(
      "the second Agent is at work",
      async () =>
        (await agentCalled(first, "restored-cut")).status === "working",
    );
    // Theirs to have after its turn, which never ends.
    await tell(first, "agent", "send", "restored-cut", "--text", WAITING);

    // A terminal, moved to another folder.
    const made = await tell(
      first,
      ...["pane", "tab", "new", "--workspace", paths.workspaceA],
    );
    terminal = made.pane ?? made.id;
    first.tmux("send-keys", "-t", `devhub-pty:${terminal}`, "cd src", "Enter");
    const places = join(first.userData, "devhub", "terminal-places.json");
    await until("the terminal's folder is kept", () =>
      readFileSync(places, "utf8").includes(FOLDER),
    );

    // One whose CLI is not there, started from the window as the person does:
    // it stays, and is written to.
    const { workspaceId } = await agentCalled(first, "restored-idle");
    const asked = { type: "create_agent", workspaceId };
    void inDocument(
      port,
      `void window.devhub.dispatch(${JSON.stringify({ ...asked, profileId: "absent" })})`,
    );
    const absentId = await until("the third Agent did not start", async () => {
      const absent = await agentCalled(first, "absent");
      return absent.controlState === "launch-failed" && absent.id;
    });
    await until("its composer", () =>
      inDocument(
        port,
        `${composerOf(absentId)}?.placeholder.startsWith("起動していません")`,
      ),
    );
    await inDocument(port, typed(absentId, FIRST));
    await until("its message is sent", () =>
      inDocument(port, pressed("button.conversation-send")),
    );
    await until("its message waits", () =>
      readFileSync(
        join(first.userData, "devhub", "held-messages.json"),
        "utf8",
      ).includes(FIRST),
    );

    // Words in the idle one's composer, not sent.
    await tell(first, "focus", "restored-idle");
    const { id: idleId } = await agentCalled(first, "restored-idle");
    await until("the composer", () =>
      inDocument(port, `${composerOf(idleId)} !== undefined`),
    );
    await inDocument(port, typed(idleId, DRAFT));
    await until("the draft is kept", () => draftsIn(first).includes(DRAFT));
    assert.deepEqual(
      JSON.parse(draftsIn(first)).words,
      { [JSON.stringify({ kind: "agent", agentId: idleId })]: DRAFT },
      "the draft is the Agent's it was written to",
    );
    drafts = draftsIn(first);
    await until("both Agents in the state file", () => {
      const named = agentsInState(first.userData);
      return ["restored-idle", "restored-cut"].every((one) =>
        named.includes(one),
      );
    });
  } finally {
    first.stop();
  }

  // The second run: the same state, and a theme nobody has.
  const settings = readFileSync(paths.settings, "utf8");
  const broken = settings.replace(
    /^theme = .*$/mu,
    'theme = "light:No Such Theme,dark:No Such Theme"',
  );
  assert.notEqual(broken, settings, "the settings name a theme to replace");
  writeFileSync(paths.settings, broken);

  second = await startApp(paths, {
    port: secondPort,
    logPath: join(root, "second.log"),
    size: [1200, 800],
    seed: (userData) => {
      seed(userData);
      assert.deepEqual(
        agentsInState(userData).sort(),
        ["restored-cut", "restored-idle"],
        "the second run starts on the state with the Agents",
      );
    },
  });
  // Long enough for several of the restored Agents' rounds.
  await sleep(8_000);
  const log = readFileSync(join(root, "second.log"), "utf8");
  assert.equal(
    second.child.exitCode,
    null,
    `the second run is still up; its log ends:\n${log.slice(-3000)}`,
  );
  assert.doesNotMatch(
    log,
    /InvariantViolation|before the Agent adapter was wired/u,
    "no round was asked before its adapter",
  );
  console.log("ok - a launch with restored Agents and an early notice");

  // Both are there, asleep, and nothing was started or lost.
  const asleep = async (name, status) => {
    const agent = await agentCalled(second, name);
    assert.equal(agent.status, status, name);
    assert.equal(agent.state.asleep, true, `${name} is asleep`);
  };
  await asleep("restored-idle", "idle");
  // On the person, whose message waits.
  await asleep("restored-cut", "waiting");
  assert.equal(startsOf("quick").length, 1, "no CLI started by the launch");
  assert.equal(startsOf("stuck").length, 1, "no CLI started by the launch");
  assert.equal(draftsIn(second), drafts, "the draft is as it was");
  await tell(second, "focus", "restored-idle");
  const { id: idleAgain } = await agentCalled(second, "restored-idle");
  await until("the draft is in the composer", () =>
    inDocument(
      secondPort,
      `${composerOf(idleAgain)}?.value === ${JSON.stringify(DRAFT)}`,
    ),
  );
  const said = JSON.parse(
    await inDocument(
      secondPort,
      `JSON.stringify([...document.querySelectorAll(".toast")].map((one) => one.textContent))`,
    ),
  );
  assert.deepEqual(
    // Of an Agent, a pane or a terminal: the stand-in CLI has notices of its
    // own (it tells no usage limits).
    said.filter(
      (one) =>
        /restored-|ペーン|ターミナル/u.test(one) &&
        !one.includes("新しいシェルを開きました"),
    ),
    [],
    "a restart is no failure of theirs",
  );
  console.log("ok - the Agents are asleep where they were, the draft kept");

  // The terminal: a new shell in the same pane, where the old one was.
  const panes = await tell(
    second,
    ...["pane", "list", "--workspace", paths.workspaceA],
  );
  const shell = panes.panes.find((one) => one.id === terminal);
  assert.equal(shell?.cwd, FOLDER, "the terminal's shell is in its folder");
  assert.equal(shell.command, "bash");
  console.log("ok - the terminal has a new shell in its folder");

  // The idle one: a message wakes it, once, on its session.
  await tell(second, "agent", "send", "restored-idle", "--text", "go on");
  const idle = await agentCalled(second, "restored-idle");
  await until(
    "its answer",
    () =>
      readFileSync(hostFile(idle.id, "out"), "utf8").split('"type":"result"')
        .length === 3,
  );
  const woken = startsOf("quick");
  assert.equal(woken.length, 2, "one CLI, once");
  assert.match(woken[1], /--resume 00000000-0000-4000-8000-00000000057a/u);
  assert.equal(
    draftsIn(second),
    drafts,
    "a message of another's sends no draft",
  );
  console.log("ok - a message wakes the idle one on its session");

  // The cut one: nothing went by itself; the next word brings what waited.
  assert.equal(startsOf("stuck").length, 1, "nothing woke the cut one");
  const cut = await tell(second, "agent", "read", "restored-cut");
  assert.match(JSON.stringify(cut), /ターンはここで切れています/u);
  assert.doesNotMatch(JSON.stringify(cut), new RegExp(WAITING, "u"));
  await tell(second, "agent", "send", "restored-cut", "--text", "now go on");
  const { id } = await agentCalled(second, "restored-cut");
  const journal = () => readFileSync(hostFile(id, "in.log"), "utf8");
  await until("both messages written", () => {
    const written = journal();
    return written.includes(WAITING) && written.includes("now go on");
  });
  assert.equal(startsOf("stuck").length, 2, "one CLI, once");
  assert.ok(
    journal().indexOf(WAITING) < journal().indexOf("now go on"),
    "what waited goes first",
  );
  for (const words of ["a long piece of work", WAITING, "now go on"])
    assert.equal(
      journal().split(words).length - 1,
      1,
      `"${words}" was written once`,
    );
  console.log("ok - the cut one goes on when it is told to, nothing twice");

  // The one that never started: there, saying so, until it is tried again.
  const absent = await agentCalled(second, "absent");
  assert.equal(absent.controlState, "launch-failed");
  assert.equal(absent.failure.code, "not_started");
  await tell(second, "focus", absent.id);
  await until("it says it has not started", () =>
    inDocument(secondPort, onScreen("起動していませんでした")),
  );
  await until("its message is still there", () =>
    inDocument(secondPort, onScreen(FIRST)),
  );
  install("absent", 5);
  await until("it is tried again", () =>
    inDocument(secondPort, pressed("button", "再試行")),
  );
  await until("its message is written", () =>
    readFileSync(hostFile(absent.id, "in.log"), "utf8").includes(FIRST),
  );
  assert.equal(
    readFileSync(hostFile(absent.id, "in.log"), "utf8").split(FIRST).length - 1,
    1,
    "its message was written once",
  );
  assert.equal(startsOf("absent").length, 1, "one CLI, once");
  console.log("ok - one that never started stays, and starts when tried again");
} catch (error) {
  failed = true;
  console.log(`not ok - ${String(error.stack ?? error)}`);
} finally {
  second?.stop();
  if (!failed) rmSync(root, { recursive: true, force: true, maxRetries: 10 });
  else console.log(`the run's files: ${root}`);
}
if (failed) process.exit(1);
