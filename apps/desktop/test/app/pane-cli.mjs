// The terminal's panes through `devhub --tell pane|term`, end to end
// (docs/decisions/layout.md, Step 1): DevHub from this checkout on the
// harness profile (`test/harness/app.mjs`), a Workspace with its terminal,
// and a caller DevHub did not start (`--as`), which is guarded as an Agent
// is. It splits a pane of its own, types into it, presses Return, waits
// for the output and reads it back; runs a command to its exit status.
// Running something in a terminal asks the person, in its own pane too:
// they answer in the window — a `devhub` that is in no terminal of theirs
// may list the question and refuse it, never allow — "this pane" lets it
// have its pane, "once" lets one command run, and a "deny" refuses the key
// in theirs. A tab it opens and nobody looks at is
// called on the tab strip as its program titles it: the label is main's,
// published with the layout, never learnt from a view.
//
//   scripts/with-xvfb.sh node test/app/pane-cli.mjs   (after the build)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  isShellDocument,
  startApp,
  terminalOrigin,
  freePort,
  trustUnder,
} from "../harness/app.mjs";
import { makeProfile } from "../harness/profile.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Short: the control socket's path has to fit a socket address.
const root = mkdtempSync(join(tmpdir(), "dh-pane-"));
const paths = makeProfile(root);
const port = await freePort();
const app = await startApp(paths, {
  port,
  logPath: join(root, "app.log"),
  size: [1200, 800],
  seed: (userData) => {
    trustUnder(userData, root);
  },
});

/** `devhub <args>` from the Workspace's folder; never throws. */
function devhub(args, extraEnv = {}) {
  return new Promise((resolve) => {
    const child = spawn(app.cliPath, args, {
      cwd: paths.workspaceA,
      env: { ...app.cliEnv, ...extraEnv },
      timeout: 120_000,
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (code) => resolve({ code, out, err }));
  });
}
const WS = ["--workspace", paths.workspaceA];
/** A caller DevHub did not start, as a script or another tool is. */
// (`--workspace` right after the subcommand: after `--` it would be the
// command's own word.)
const outside = (verb, sub, ...words) =>
  devhub(["--tell", "--as", "pane-test", verb, sub, ...WS, ...words]);
/** A caller that says it is a terminal of DevHub's, and is in none. */
const claimed = (verb, ...words) =>
  devhub(["--tell", verb, ...words], terminalOrigin());
const ok = (result, what) => {
  assert.equal(
    result.code,
    0,
    `${what}: exit ${result.code}\n${result.out}${result.err}`,
  );
  return result.out;
};

/** The question waiting for the person, by its id, once there is one. */
async function question(what) {
  let asked;
  for (let i = 0; i < 80; i++) {
    asked = ok(await claimed("pane", "asks"), "pane asks");
    if (!asked.startsWith("待っている質問はありません")) break;
    await sleep(250);
  }
  const ask = asked.match(/^(\S+)\s/)?.[1];
  assert.ok(ask !== undefined, `${what}: a question waiting: ${asked}`);
  return ask;
}

/** What each answer that allows is called on its row. */
const ALLOW = {
  once: "許可（今回だけ）",
  pane: "許可（このペーンはこの相手に任せる）",
};

/** `pending`, an act that asks the person, once they picked `word`'s row in the window. */
async function allowed(pending, word, what) {
  const ask = await question(what);
  for (let i = 0; i < 80; i++) {
    await inDocument(
      `[...document.querySelectorAll("section.picker [role=option]")].find((row) => row.getClientRects().length > 0 && row.querySelector(".picker-label")?.textContent === ${JSON.stringify(ALLOW[word])})?.click()`,
    );
    const asks = ok(await claimed("pane", "asks"), "pane asks");
    if (!asks.startsWith(`${ask} `)) return ok(await pending, what);
    await sleep(250);
  }
  assert.fail(`${what}: the row ${ALLOW[word]} was not picked`);
}

/** An expression in the window's document (CDP); undefined if it threw. */
async function inDocument(expression) {
  const targets = await (
    await fetch(`http://127.0.0.1:${String(port)}/json/list`)
  ).json();
  const target = targets.find(isShellDocument);
  if (target === undefined) return undefined;
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  try {
    const answer = await new Promise((resolve, reject) => {
      setTimeout(() => reject(new Error("no answer in 10 s")), 10_000).unref();
      ws.onmessage = (event) => {
        const m = JSON.parse(event.data);
        if (m.id === 1) resolve(m.result);
      };
      ws.send(
        JSON.stringify({
          id: 1,
          method: "Runtime.evaluate",
          params: { expression, returnByValue: true },
        }),
      );
    });
    return answer.exceptionDetails ? undefined : answer.result.value;
  } finally {
    ws.close();
  }
}

let failed = false;
try {
  // The Workspace, and its terminal on screen.
  ok(await devhub([paths.workspaceA]), "open the Workspace");
  // It starts with nothing: its terminal, as the person starts one.
  ok(await outside("pane", "tab", "new"), "pane tab new");
  ok(await outside("pane", "show", "terminal"), "pane show terminal");
  let listed;
  for (let i = 0; i < 80; i++) {
    listed = await outside("pane", "list");
    if (listed.code === 0) break;
    await sleep(250);
  }
  ok(listed, "pane list");
  const before = JSON.parse(
    ok(
      await devhub([
        "--tell",
        "--json",
        "--as",
        "pane-test",
        "pane",
        "list",
        ...WS,
      ]),
      "pane list --json",
    ),
  );
  console.log("panes:", JSON.stringify(before));

  // A pane of its own: split, type, Return, wait, read.
  const split = JSON.parse(
    ok(
      await devhub([
        "--tell",
        "--json",
        "--as",
        "pane-test",
        "pane",
        "split",
        "right",
        ...WS,
      ]),
      "pane split right",
    ),
  );
  const mine = split.pane;
  assert.match(mine, /^r[a-z0-9]{8}$/, `a page id: ${JSON.stringify(split)}`);
  ok(await outside("term", "type", mine, "echo pane-$((40+2))"), "term type");
  // Return runs what was typed: asked, even in its own pane; the person
  // lets it have the pane.
  await allowed(
    outside("term", "keys", mine, "<CR>"),
    "pane",
    "term keys <CR> in its own pane",
  );
  ok(
    await outside("term", "wait", mine, "--text", "pane-42", "--timeout", "20"),
    "term wait --text",
  );
  const captured = ok(await outside("term", "capture", mine), "term capture");
  assert.match(captured, /pane-42/, `the output read back:\n${captured}`);

  // A command to its end, and its exit status: a new terminal given a
  // command, asked, and let run once.
  const ran = await allowed(
    outside("term", "run", "--", "sh", "-c", "echo ran; exit 3"),
    "once",
    "term run",
  );
  assert.match(
    ran,
    /^ran\n\[終了 3\]\n$/,
    `term run's output and status: ${JSON.stringify(ran.out)}`,
  );

  // Return in the person's pane asks the person; no process gives their
  // answer for them, and one may refuse.
  const theirs = ok(await outside("pane", "list"), "pane list").match(
    /\b(r[a-z0-9]{8})\b/g,
  );
  const persons = theirs.find((id) => id !== mine);
  assert.ok(persons !== undefined, `the person's pane among ${theirs}`);
  const pressing = outside("term", "keys", persons, "<CR>");
  const ask = await question("term keys <CR> in the person's pane");
  for (const [who, tell] of Object.entries({ outside, claimed })) {
    const notTheirs = await tell("pane", "answer", ask, "once");
    assert.notEqual(notTheirs.code, 0, `${who}: only the person allows`);
    assert.match(
      notTheirs.out + notTheirs.err,
      /DevHub のウインドウに出ている質問で行ってください/u,
      `${who}: it says where`,
    );
  }
  ok(await claimed("pane", "answer", ask, "deny"), "pane answer deny");
  const pressed = await pressing;
  assert.notEqual(pressed.code, 0, `denied: ${pressed.out}${pressed.err}`);
  console.log("refused as it should be:", (pressed.out + pressed.err).trim());

  // A tab nobody has looked at: its strip says what its program titles it.
  const unseen = JSON.parse(
    await allowed(
      devhub([
        "--tell",
        "--json",
        "--as",
        "pane-test",
        "pane",
        "tab",
        "new",
        ...WS,
        "--",
        "sh",
        "-c",
        "printf '\\033]2;%s\\007' never-shown-tab; exec sleep 600",
      ]),
      "once",
      "pane tab new, not shown",
    ),
  ).pane;
  let labels;
  for (let i = 0; i < 80; i++) {
    labels = await inDocument(
      `[...document.querySelectorAll(".devhub-tab-label")].map((one) => one.textContent)`,
    );
    if (labels?.includes("never-shown-tab")) break;
    await sleep(250);
  }
  assert.ok(
    labels?.includes("never-shown-tab"),
    `the tab never shown is called by its title: ${JSON.stringify(labels)}`,
  );
  console.log("tab labels:", JSON.stringify(labels));

  // Its own pane closes without asking: its shell is idle.
  ok(await outside("pane", "close", mine), "pane close");
  // One with a program in front refuses to end it, saying what runs and
  // the force form; --force closes it.
  const refused = await outside("pane", "close", unseen);
  assert.notEqual(refused.code, 0, "a running program's pane refuses");
  assert.match(
    refused.out + refused.err,
    /sleep( 600)? is running in it.*--force/su,
    `the refusal: ${refused.out}${refused.err}`,
  );
  ok(await outside("pane", "close", unseen, "--force"), "pane close --force");

  // An Agent at a place of its own: made beside a pane with agent new's
  // flags answering its creation question, drawn at that place, and ended
  // by its place's close.
  const placed = JSON.parse(
    ok(
      await devhub([
        "--tell",
        "--json",
        "--as",
        "pane-test",
        "pane",
        "split",
        "right",
        ...WS,
        "--kind",
        "agent",
        "--profile",
        "fake",
        "--name",
        "placed-one",
      ]),
      "pane split right --kind agent",
    ),
  ).pane;
  const withAgent = JSON.parse(
    ok(
      await devhub([
        "--tell",
        "--json",
        "--as",
        "pane-test",
        "pane",
        "list",
        ...WS,
      ]),
      "pane list with the Agent",
    ),
  );
  const agentPane = withAgent.panes.find((one) => one.id === placed);
  assert.equal(
    agentPane?.kind,
    "agent",
    `the Agent's pane is listed: ${JSON.stringify(withAgent)}`,
  );
  assert.equal(agentPane.label, "placed-one", "called by the Agent's name");
  let drawn;
  for (let i = 0; i < 80; i++) {
    drawn = await inDocument(
      `document.querySelector('.pane-page[data-pane="${placed}"]') !== null`,
    );
    if (drawn) break;
    await sleep(250);
  }
  assert.ok(drawn, "the Agent is drawn at its place");
  const closing = await outside("pane", "close", placed);
  if (closing.code !== 0) {
    assert.match(
      closing.out + closing.err,
      /--force/u,
      `a refusal names the force form: ${closing.out}${closing.err}`,
    );
    ok(
      await outside("pane", "close", placed, "--force"),
      "the Agent's pane closed",
    );
  }
  let agents;
  for (let i = 0; i < 80; i++) {
    agents = ok(await claimed("agent", "list"), "agent list");
    if (!agents.includes("placed-one")) break;
    await sleep(250);
  }
  assert.doesNotMatch(agents, /placed-one/u, `its Agent ended:\n${agents}`);
  console.log("pane-cli: ok");
} catch (error) {
  failed = true;
  console.error(error);
  console.error(`(the app's log: ${join(root, "app.log")})`);
} finally {
  await app.stop();
  if (!failed) rmSync(root, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
