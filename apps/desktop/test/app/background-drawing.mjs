// What no Agent works on follows the platform's power saving, and nothing is
// lost by it (docs/decisions/window.md, 2): DevHub from this checkout on the
// harness profile (`test/harness/app.mjs`), a conversation streaming and a
// terminal printing in its window. With another X window focused over it and
// DevHub's window minimized as a window manager does it (Xvfb has
// none: `x-minimize.py`), the window's document is throttled (it
// draws nothing), the terminal's program is not held back, and once the
// window is seen again it draws at once what came meanwhile: every message
// of the stream, in order.
//
//   scripts/with-xvfb.sh node test/app/background-drawing.mjs   (after the build)
import { drawnCount, drawnRate, TRANSCRIPT } from "../harness/onScreen.mjs";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { trustUnder } from "../harness/app.mjs";
import { newRun, until, windowOf, xdotool } from "../harness/drive.mjs";
import { fakeClaudeIn, FAKE_STREAM_PROFILE } from "../harness/profile.mjs";

const run = await newRun("dh-bg-");
const { root, paths, port } = run;
const { check } = run;
const { drawn } = windowOf(port);
const here = new URL(".", import.meta.url).pathname;
appendFileSync(paths.settings, FAKE_STREAM_PROFILE);

// What DevHub runs as `claude` besides the Agent: the harness's fake.
const bin = fakeClaudeIn(root);

const app = await run.start({
  env: { PATH: `${bin}:${process.env.PATH}` },
  // The profile's folders trusted, so the Agent starts without asking.
  seed: (userData) => {
    trustUnder(userData, root);
  },
});

/** A window minimized or restored as a window manager does (`x-minimize.py`). */
const minimize = (window, how) =>
  execFileSync("python3", [join(here, "x-minimize.py"), window, how], {
    env: process.env,
  });

/**
 * A document's frames, timer ticks (every 10 ms), what it changed in its
 * DOM, and what it is told of its visibility: counted from the first call.
 */
const COUNT = drawnCount(
  "changes: 0",
  `new MutationObserver((records) => { drawn.changes += records.length; })
      .observe(document.body, { subtree: true, childList: true, characterData: true });`,
);

let other;
try {
  const doc = await drawn();
  const devhub = xdotool("getwindowfocus");

  // A Workspace, its terminal printing, an Agent streaming in it.
  app.cli([paths.workspaceA], paths.workspaceA);
  app.newTab(paths.workspaceA);
  await sleep(3000);
  const pane = await until("a terminal pane", async () =>
    app
      .tmux("list-panes", "-a", "-F", "#{pane_id}")
      .trim()
      .split("\n")
      .find((one) => one.startsWith("%")),
  );
  app.tmux(
    "send-keys",
    "-t",
    pane,
    // The count is put in place whole (a rename), never truncated and then
    // written, so that a read between the two cannot see it empty.
    `i=0; while :; do i=$((i+1)); echo "line $i"; echo $i > ${join(root, "count.new")}; mv ${join(root, "count.new")} ${join(root, "count")}; sleep 0.02; done`,
    "Enter",
  );
  // Not waited for: the Agent is told to work, and works on.
  const told = spawn(
    app.cliPath,
    [
      "--tell",
      "agent",
      "new",
      "--workspace",
      paths.workspaceA,
      "--profile",
      "fakestream",
      "--unmanaged",
      "--name",
      "streamer",
      "--prompt",
      "work",
    ],
    {
      cwd: paths.workspaceA,
      env: app.cliEnv,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let said = "";
  told.stdout.on("data", (d) => (said += d));
  told.stderr.on("data", (d) => (said += d));
  // Its conversation in front, as a person opens it from the Sidebar.
  await until("the Agent's row", () =>
    doc.evaluate(`(() => {
      const row = document.querySelector('button[data-tree-item-id^="agent:"]');
      if (row === null) return false;
      row.click();
      return true;
    })()`),
  );
  await until(
    "the conversation streaming",
    () =>
      doc.evaluate(
        `[...document.querySelectorAll(${JSON.stringify(TRANSCRIPT)})].some((one) => one.getBoundingClientRect().width > 0 && one.textContent.includes("three folders"))`,
      ),
    60_000,
  ).catch(async (error) => {
    throw new Error(
      `${error.message}; devhub said: ${said}; drawn: ${await doc.evaluate(`document.body.innerText.slice(-800) + ' | transcripts: ' + [...document.querySelectorAll(${JSON.stringify(TRANSCRIPT)})].map((one) => one.getBoundingClientRect().width + ':' + one.textContent.slice(0, 200)).join(' / ')`)}`,
    );
  });
  /** How many lines the terminal's program has printed: 0 before its first. */
  const counted = () => {
    let text;
    try {
      text = readFileSync(join(root, "count"), "utf8");
    } catch (error) {
      if (error.code === "ENOENT") return 0;
      throw error;
    }
    const count = Number(text.trim());
    if (!Number.isSafeInteger(count) || text.trim() === "") {
      throw new Error(
        `the terminal's program wrote an unreadable count: ${JSON.stringify(text)}`,
      );
    }
    return count;
  };
  /** The highest round of the stream the transcript shows, and whether every one before it down to `from` is there. */
  const rounds = (from) =>
    doc.evaluate(`(() => {
      const text = [...document.querySelectorAll(${JSON.stringify(TRANSCRIPT)})].map((one) => one.textContent).join("\\n");
      const seen = new Set([...text.matchAll(/src\\/module(\\d+)/gu)].map((m) => Number(m[1])));
      const last = Math.max(0, ...seen);
      const missing = [];
      for (let n = ${String(from)}; n <= last; n++) if (!seen.has(n)) missing.push(n);
      return { last, missing };
    })()`);
  await until(
    "a round of the stream drawn",
    async () => (await rounds(1)).last > 0,
  );

  await doc.evaluate(COUNT);
  /** The document's rates over two seconds now. */
  const rate = async () => {
    const before = await doc.evaluate(COUNT);
    const started = Date.now();
    await sleep(2000);
    return drawnRate(before, await doc.evaluate(COUNT), started);
  };
  const front = await rate();
  console.log(`# in front: ${JSON.stringify(front)}`);
  assert.ok(front.frames >= 20, "drawn in front");

  // Another window: an xterm, the person's other app, over DevHub's.
  other = spawn("xterm", ["-geometry", "200x60+0+0", "-e", "sleep", "600"], {
    env: { DISPLAY: process.env.DISPLAY, PATH: process.env.PATH },
    stdio: "ignore",
  });
  // Once it is mapped: X refuses the focus of a window not yet viewable
  // (BadMatch), and `search` finds it as soon as it is made.
  const xterm = await until(
    "the other window",
    async () =>
      xdotool("search", "--onlyvisible", "--pid", String(other.pid)).split(
        "\n",
      )[0],
  );
  xdotool("windowfocus", "--sync", xterm);
  xdotool("windowraise", xterm);
  const before = (await rounds(1)).last;
  const countedBefore = counted();
  const hiddenAt = Date.now();
  minimize(devhub, "minimize");
  await sleep(500);
  const hidden = await rate();
  console.log(`# minimized: ${JSON.stringify(hidden)}`);
  await check("the document saves power while unseen", async () => {
    assert.equal(hidden.state, "hidden");
    assert.ok(hidden.frames <= 2, `${String(hidden.frames)} frames a second`);
    assert.ok(
      hidden.ticks <= 5,
      `${String(hidden.ticks)} timer ticks a second`,
    );
  });
  await sleep(4000);
  const hiddenFor = (Date.now() - hiddenAt) / 1000;
  const printed = counted() - countedBefore;
  console.log(
    `# hidden ${hiddenFor.toFixed(1)} s: the terminal's program printed ${String(printed)} lines; the stream was at round ${String(before)}`,
  );
  await check(
    "the terminal's program is not held back while unseen",
    async () => {
      // `sleep 0.02` a line: some 40 a second, at least half of it.
      assert.ok(
        printed >= hiddenFor * 20,
        `${String(printed)} lines in ${hiddenFor.toFixed(1)} s`,
      );
    },
  );
  minimize(devhub, "restore");
  const shownAt = Date.now();
  await check(
    "seen again, it draws at once what came meanwhile, every message in order",
    async () => {
      await until(
        "drawing again",
        async () => (await doc.evaluate(COUNT)).state === "visible",
        2000,
      );
      // Some 1.5 s a round: four rounds or more came while it was unseen.
      const caught = await until(
        "the rounds that came meanwhile",
        async () => {
          const now = await rounds(Math.max(1, before));
          return now.last >= before + 3 ? now : undefined;
        },
        2000,
      );
      console.log(
        `# shown: round ${String(caught.last)} drawn ${String(Date.now() - shownAt)} ms after; missing ${JSON.stringify(caught.missing)}`,
      );
      assert.deepEqual(caught.missing, [], "every round between");
      const again = await rate();
      console.log(`# shown again: ${JSON.stringify(again)}`);
      assert.ok(again.frames >= 20, `${String(again.frames)} frames a second`);
    },
  );
  doc.close();
} catch (error) {
  await run.threw(error);
} finally {
  other?.kill();
  run.end();
}
