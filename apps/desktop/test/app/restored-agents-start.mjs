// A launch after the machine went down: started again on what it kept, with the tmux
// server and every program in it gone (`docs/agent-gui.md`, "Its program gone";
// `docs/decisions/layout.md`, record 5).
//
// The second run also has something to say before its runtimes are up, a colour
// theme in the settings that nobody has: that notice is raised before the terminals
// are started, and a notice changes the projection, which the machines' loops
// follow. A loop for the restored Agent's machine that existed then would ask for a
// reconcile round before the Agent adapter was wired, which ends the process.
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import {
  appendFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { freePort } from "../../src/main/loopback.ts";
import { keptFile, trustUnder } from "../harness/app.mjs";
import { FAKE_SESSION } from "../harness/claudeWire.mjs";
import { newRun, until, windowOf } from "../harness/drive.mjs";
import { COMPOSER_FIELD, laidOut } from "../harness/onScreen.mjs";
import { built } from "../harness/profile.mjs";

const { STATE_FILES } = built("main/storage/recordFiles");
const run = await newRun();
const { root, paths } = run;
const secondPort = await freePort();
const { inDocument: inFirst } = windowOf(run.port);
const { inDocument: inSecond } = windowOf(secondPort);

const seed = (userData) => {
  trustUnder(userData, root);
};

// Two profiles of the harness's stand-in CLI, each start written down with its
// arguments: one that answers at once, and one whose turn does not get past its
// first step the first time it is started. A third has no command until
// `install` is called.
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
const startsOf = (id) =>
  readFileSync(starts, "utf8")
    .split("\n")
    .filter((line) => line.startsWith(`${id} `));

async function tell(app, ...words) {
  const { code, out, err } = await app.cliEnded(
    ["--tell", "--json", ...words],
    paths.workspaceA,
    { timeout: 60_000 },
  );
  assert.equal(code, 0, `devhub ${words.join(" ")}: ${out}${err}`);
  return JSON.parse(out);
}

function agentsInState(userData) {
  const file = keptFile(userData, built("model/stateFile").STATE_FILE);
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
/** The Agent's, and no other's: another's is there until the window has gone to this one. */
const composerOf = (pane) =>
  `${laidOut(`.pane-page[data-pane="${pane}"] ${COMPOSER_FIELD}`)}[0]`;

const typed = (pane, words) =>
  `(() => {
    const field = ${composerOf(pane)};
    field.focus();
    return document.execCommand("insertText", false, ${JSON.stringify(words)});
  })()`;
const pressed = (selector, label) =>
  `(() => {
    const button = ${laidOut(selector)}.find(
      (one) =>
        !one.disabled &&
        (${JSON.stringify(label)} === undefined || one.textContent === ${JSON.stringify(label)}),
    );
    button?.click();
    return button !== undefined;
  })()`;
const onScreen = (words) =>
  `document.body.innerText.includes(${JSON.stringify(words)})`;

const draftsIn = (app) => {
  const file = keptFile(app.userData, built("main/drafts/drafts").UNSENT_FILE);
  return existsSync(file) ? readFileSync(file, "utf8") : "";
};
async function agentCalled(app, name) {
  const { agents } = await tell(app, "agent", "list");
  const agent = agents.find((one) => one.name === name);
  assert.ok(agent, `${name} is in DevHub: ${JSON.stringify(agents)}`);
  return agent;
}
/** The pane that shows the Agent. */
const paneOf = (app, agent) =>
  until(`a pane that shows ${agent.name}`, async () => {
    const { panes } = await tell(
      app,
      "pane",
      "list",
      "--workspace",
      agent.workspace.id,
    );
    return panes.find((one) => one.page === agent.id)?.id;
  });
/** A file of the Agent's host, whichever profile's folder it is in. */
function hostFile(id, name) {
  const under = join(paths.home, ".devhub");
  const folder = readdirSync(under).find((one) =>
    existsSync(join(under, one, id, name)),
  );
  assert.ok(folder, `the host of ${id} has ${name}`);
  return join(under, folder, id, name);
}

let terminal;
let drafts;
try {
  const first = await run.start({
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
      return idle.status === "idle" && idle.turn !== "connecting";
    });
    await until(
      "the second Agent is at work",
      async () =>
        (await agentCalled(first, "restored-cut")).status === "working",
    );
    // Waits for the turn's end, which never comes.
    await tell(first, "agent", "send", "restored-cut", "--text", WAITING);

    const terminals = () =>
      first.tmux("list-windows", "-a", "-F", "#{window_id}").trim().split("\n");
    const before = terminals();
    const made = await tell(
      first,
      ...["pane", "tab", "new", "--workspace", paths.workspaceA],
    );
    terminal = made.pane ?? made.id;
    const its = await until("its terminal", () =>
      terminals().find((one) => !before.includes(one)),
    );
    first.tmux("send-keys", "-t", its, "cd src", "Enter");
    const places = keptFile(first.userData, STATE_FILES.terminalPlaces);
    await until("the terminal's folder is kept", () =>
      readFileSync(places, "utf8").includes(FOLDER),
    );

    // Started from the window, as the person does: from there it stays, and is
    // written to.
    const { workspace } = await agentCalled(first, "restored-idle");
    const asked = { kind: "create_agent", workspaceId: workspace.id };
    void inFirst(
      `void window.devhub.dispatch(${JSON.stringify({ ...asked, profileId: "absent" })})`,
    );
    const absent = await until("the third Agent did not start", async () => {
      const one = await agentCalled(first, "absent");
      return one.control === "launch-failed" && one;
    });
    const absentPane = await paneOf(first, absent);
    await until("its composer", () =>
      inFirst(
        `${composerOf(absentPane)}?.placeholder.startsWith("起動していません")`,
      ),
    );
    await inFirst(typed(absentPane, FIRST));
    await until("its message is sent", () =>
      inFirst(pressed("button.conversation-send")),
    );
    await until("its message waits", () =>
      readFileSync(
        keptFile(first.userData, STATE_FILES.heldMessages),
        "utf8",
      ).includes(FIRST),
    );

    await tell(first, "focus", "restored-idle");
    const idle = await agentCalled(first, "restored-idle");
    const idlePane = await paneOf(first, idle);
    await until("the composer", () =>
      inFirst(`${composerOf(idlePane)} !== undefined`),
    );
    await inFirst(typed(idlePane, DRAFT));
    await until("the draft is kept", () => draftsIn(first).includes(DRAFT));
    assert.deepEqual(
      JSON.parse(draftsIn(first)).words,
      { [JSON.stringify({ kind: "agent", agentId: idle.id })]: DRAFT },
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

  const settings = readFileSync(paths.settings, "utf8");
  const broken = settings.replace(
    /^theme = .*$/mu,
    'theme = "light:No Such Theme,dark:No Such Theme"',
  );
  assert.notEqual(broken, settings, "the settings name a theme to replace");
  writeFileSync(paths.settings, broken);

  const second = await run.start({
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
  run.held("a launch with restored Agents and an early notice");

  const asleep = async (name, status) => {
    const agent = await agentCalled(second, name);
    assert.equal(agent.status, status, name);
    assert.equal(agent.asleep, true, `${name} is asleep`);
  };
  await asleep("restored-idle", "idle");
  await asleep("restored-cut", "waiting");
  assert.equal(startsOf("quick").length, 1, "no CLI started by the launch");
  assert.equal(startsOf("stuck").length, 1, "no CLI started by the launch");
  assert.equal(draftsIn(second), drafts, "the draft is as it was");
  await tell(second, "focus", "restored-idle");
  const idleAgain = await paneOf(
    second,
    await agentCalled(second, "restored-idle"),
  );
  await until("the draft is in the composer", () =>
    inSecond(`${composerOf(idleAgain)}?.value === ${JSON.stringify(DRAFT)}`),
  );
  const said = JSON.parse(
    await inSecond(
      `JSON.stringify([...document.querySelectorAll(".toast")].map((one) => one.textContent))`,
    ),
  );
  assert.deepEqual(
    // The stand-in CLI has notices of its own (it tells no usage limits).
    said.filter(
      (one) =>
        /restored-|ペーン|ターミナル/u.test(one) &&
        !one.includes("新しいシェルを開きました"),
    ),
    [],
    "a restart is no failure of theirs",
  );
  run.held("the Agents are asleep where they were, the draft kept");

  const panes = await tell(
    second,
    ...["pane", "list", "--workspace", paths.workspaceA],
  );
  const shell = panes.panes.find((one) => one.id === terminal);
  assert.equal(shell?.cwd, FOLDER, "the terminal's shell is in its folder");
  assert.equal(shell.command, "bash");
  run.held("the terminal has a new shell in its folder");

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
  assert.ok(woken[1].includes(`--resume ${FAKE_SESSION}`), woken[1]);
  assert.equal(
    draftsIn(second),
    drafts,
    "a message of another's sends no draft",
  );
  run.held("a message wakes the idle one on its session");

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
  run.held("the cut one goes on when it is told to, nothing twice");

  const absent = await agentCalled(second, "absent");
  assert.equal(absent.control, "launch-failed");
  assert.match(absent.failure, /^not_started: /u);
  await tell(second, "focus", absent.id);
  await until("it says it has not started", () =>
    inSecond(onScreen("起動していませんでした")),
  );
  await until("its message is still there", () => inSecond(onScreen(FIRST)));
  install("absent", 5);
  await until("it is tried again", () => inSecond(pressed("button", "再試行")));
  await until("its message is written", () =>
    readFileSync(hostFile(absent.id, "in.log"), "utf8").includes(FIRST),
  );
  assert.equal(
    readFileSync(hostFile(absent.id, "in.log"), "utf8").split(FIRST).length - 1,
    1,
    "its message was written once",
  );
  assert.equal(startsOf("absent").length, 1, "one CLI, once");
  run.held("one that never started stays, and starts when tried again");
} catch (error) {
  await run.threw(error);
} finally {
  run.end();
}
