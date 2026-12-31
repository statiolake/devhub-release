// The terminal's panes through `devhub --tell pane|term`
// (docs/panes.md), from a caller DevHub did not start
// (`--as`), which is guarded as an Agent is.
//
// A `devhub` that is in no terminal of the person's may list the question and
// refuse it, never allow.
import { laidOut } from "../harness/onScreen.mjs";
import assert from "node:assert/strict";
import { terminalOrigin, trustUnder } from "../harness/app.mjs";
import { newRun, until, windowOf } from "../harness/drive.mjs";

const run = await newRun();
const { root, paths, port } = run;
const { inDocument } = windowOf(port);
const app = await run.start({
  size: [1200, 800],
  seed: (userData) => {
    trustUnder(userData, root);
  },
});

const devhub = (args, env) =>
  app.cliEnded(args, paths.workspaceA, { env, timeout: 120_000 });
const WS = ["--workspace", paths.workspaceA];
// A caller DevHub did not start, as a script or another tool is. (`--workspace`
// right after the subcommand: after `--` it would be the command's own word.)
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

const told = (words) =>
  devhub(["--tell", "--json", "--as", "pane-test", ...words]);

const listed = async (what) =>
  JSON.parse(ok(await told(["pane", "list", ...WS]), what));

async function question(what) {
  let asked;
  await until(
    `${what}: a question waiting`,
    async () => {
      asked = ok(await claimed("pane", "asks"), "pane asks");
      return !asked.startsWith("待っている質問はありません");
    },
    20_000,
    async () => asked,
  );
  return asked.match(/^(\S+)\s/)[1];
}

const ALLOW = {
  once: "今回だけ許可",
  pane: "この相手にはこのペーンをいつも許可",
};

/** `pending` is an act that asks the person, who picks `word`'s row in the window. */
async function allowed(pending, word, what) {
  const ask = await question(what);
  await until(
    `${what}: the row ${ALLOW[word]} picked`,
    async () => {
      await inDocument(
        `${laidOut("section.picker [role=option]")}.find((row) => row.querySelector(".picker-label")?.textContent === ${JSON.stringify(ALLOW[word])})?.click()`,
      );
      const asks = ok(await claimed("pane", "asks"), "pane asks");
      return !asks.startsWith(`${ask} `);
    },
    20_000,
  );
  return ok(await pending, what);
}

try {
  ok(await devhub([paths.workspaceA]), "open the Workspace");
  ok(await outside("pane", "tab", "new"), "pane tab new");
  ok(await outside("pane", "show", "terminal"), "pane show terminal");
  await until("the panes are listed", async () =>
    ok(await outside("pane", "list"), "pane list"),
  );
  const before = await listed("pane list --json");
  console.log("panes:", JSON.stringify(before));

  const split = JSON.parse(
    ok(await told(["pane", "split", "right", ...WS]), "pane split right"),
  );
  const mine = split.pane;
  assert.match(mine, /^[0-9a-f-]{36}$/, `a pane id: ${JSON.stringify(split)}`);
  ok(await outside("term", "type", mine, "echo pane-$((40+2))"), "term type");
  // Return runs what was typed: asked, even in its own pane.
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

  const ran = await allowed(
    outside("term", "run", "--", "sh", "-c", "echo ran; exit 3"),
    "once",
    "term run",
  );
  assert.match(
    ran,
    /^ran\n\[終了 3\]\n$/,
    `term run's output and status: ${JSON.stringify(ran)}`,
  );

  const theirs = ok(await outside("pane", "list"), "pane list").match(
    /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/g,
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

  // The label is main's, published with the layout, never learnt from a view.
  const unseen = JSON.parse(
    await allowed(
      told([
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
  await until(
    "the tab never shown, called by its title",
    async () => {
      labels = await inDocument(
        `[...document.querySelectorAll(".devhub-tab-label")].map((one) => one.textContent)`,
      );
      return labels.includes("never-shown-tab");
    },
    20_000,
    async () => JSON.stringify(labels),
  );
  console.log("tab labels:", JSON.stringify(labels));

  // Its own pane closes without asking: its shell is idle.
  ok(await outside("pane", "close", mine), "pane close");
  const refused = await outside("pane", "close", unseen);
  assert.notEqual(refused.code, 0, "a running program's pane refuses");
  assert.match(
    refused.out + refused.err,
    /sleep( 600)? is running in it.*--force/su,
    `the refusal: ${refused.out}${refused.err}`,
  );
  ok(await outside("pane", "close", unseen, "--force"), "pane close --force");

  const placed = JSON.parse(
    ok(
      await told([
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
  const withAgent = await listed("pane list with the Agent");
  const agentPane = withAgent.panes.find((one) => one.id === placed);
  assert.equal(
    agentPane?.kind,
    "agent",
    `the Agent's pane is listed: ${JSON.stringify(withAgent)}`,
  );
  assert.equal(agentPane.label, "placed-one", "called by the Agent's name");
  await until("the Agent drawn at its place", () =>
    inDocument(
      `document.querySelector('.pane-page[data-pane="${placed}"]') !== null`,
    ),
  );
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
  await until(
    "the pane's Agent ended",
    async () => {
      agents = ok(await claimed("agent", "list"), "agent list");
      return !agents.includes("placed-one");
    },
    20_000,
    async () => agents,
  );
  run.held("panes from the command line");
} catch (error) {
  await run.threw(error);
} finally {
  run.end();
}
