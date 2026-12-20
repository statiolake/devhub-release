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
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startApp } from "../harness/app.mjs";
import { makeProfile } from "../harness/profile.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const here = new URL(".", import.meta.url).pathname;
const root = mkdtempSync(join(tmpdir(), "dh-bg-"));
const paths = makeProfile(root);
const port = 9400 + Math.floor(Math.random() * 400);
// An Agent that streams at Claude's real rate for as long as it runs.
appendFileSync(
  paths.settings,
  '\n[[agent_profiles]]\nid = "fakestream"\ndisplay_name = "FakeStream"\nkind = "claude"\n' +
    `command = ${JSON.stringify(join(here, "..", "perf", "fake-claude-stream.mjs"))}\n`,
);

// What DevHub runs as `claude` besides the Agent: the harness's fake.
const bin = join(root, "bin");
mkdirSync(bin, { recursive: true });
symlinkSync(
  join(here, "..", "harness", "fake-claude.mjs"),
  join(bin, "claude"),
);

const app = await startApp(paths, {
  port,
  logPath: join(root, "app.log"),
  size: [1400, 900],
  env: { PATH: `${bin}:${process.env.PATH}` },
  // The profile's folders trusted, so the Agent starts without asking.
  seed: (userData) => {
    const dir = join(userData, "devhub");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "folder-trust.json"),
      JSON.stringify({
        version: 3,
        salt: randomBytes(32).toString("hex"),
        units: [
          {
            unit: { kind: "parent", machine: "local", path: root },
            grantedAt: new Date().toISOString(),
          },
        ],
        servers: [],
        legacyConfigs: [],
      }),
    );
  },
});

/** A CDP session on one target. */
async function cdp(url) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (event) => {
    const m = JSON.parse(event.data);
    const waiting = pending.get(m.id);
    if (waiting === undefined) return;
    pending.delete(m.id);
    if (m.error) waiting.reject(new Error(JSON.stringify(m.error)));
    else waiting.resolve(m.result);
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      id += 1;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  return {
    async evaluate(expression) {
      const r = await send("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (r.exceptionDetails)
        throw new Error(JSON.stringify(r.exceptionDetails));
      return r.result.value;
    },
    close: () => ws.close(),
  };
}

const targets = async () =>
  (await fetch(`http://127.0.0.1:${String(port)}/json/list`)).json();

async function until(what, check, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await check().catch(() => undefined);
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await sleep(250);
  }
}

/** A window minimized or restored as a window manager does (`x-minimize.py`). */
const minimize = (window, how) =>
  execFileSync("python3", [join(here, "x-minimize.py"), window, how], {
    env: process.env,
  });

/** X, as a person's window manager would drive it. */
const xdotool = (...args) =>
  execFileSync("xdotool", args, { env: process.env }).toString().trim();

/**
 * A document's frames, timer ticks (every 10 ms), what it changed in its
 * DOM, and what it is told of its visibility: counted from the first call.
 */
const COUNT = `(() => {
  if (!window.__drawn) {
    window.__drawn = { frames: 0, ticks: 0, changes: 0 };
    (function frame() { window.__drawn.frames++; requestAnimationFrame(frame); })();
    setInterval(() => window.__drawn.ticks++, 10);
    new MutationObserver((records) => { window.__drawn.changes += records.length; })
      .observe(document.body, { subtree: true, childList: true, characterData: true });
  }
  return { ...window.__drawn, state: document.visibilityState };
})()`;

let other;
let failed = false;
async function check(name, run) {
  try {
    await run();
    console.log(`ok - ${name}`);
  } catch (error) {
    failed = true;
    console.log(`not ok - ${name}\n  ${String(error.message ?? error)}`);
  }
}
try {
  const page = await until("the window's document", async () =>
    (await targets()).find(
      (t) => t.type === "page" && t.url.includes("index.html"),
    ),
  );
  const doc = await cdp(page.webSocketDebuggerUrl);
  await until("the document drawn", () =>
    doc.evaluate("document.querySelector('[data-region]') !== null"),
  );
  const devhub = xdotool("getwindowfocus");

  // A Workspace, its terminal printing, an Agent streaming in it.
  app.cli([paths.workspaceA], paths.workspaceA);
  // It starts with nothing: its terminal, as the person starts one.
  app.cli(
    ["--tell", "pane", "tab", "new", "--workspace", paths.workspaceA],
    paths.workspaceA,
  );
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
        `[...document.querySelectorAll(".conversation-transcript")].some((one) => one.getBoundingClientRect().width > 0 && one.textContent.includes("three folders"))`,
      ),
    60_000,
  ).catch(async (error) => {
    throw new Error(
      `${error.message}; devhub said: ${said}; drawn: ${await doc.evaluate("document.body.innerText.slice(-800) + ' | transcripts: ' + [...document.querySelectorAll('.conversation-transcript')].map((one) => one.getBoundingClientRect().width + ':' + one.textContent.slice(0, 200)).join(' / ')")}`,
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
      const text = [...document.querySelectorAll(".conversation-transcript")].map((one) => one.textContent).join("\\n");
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
    const seconds = (Date.now() - started) / 1000;
    const after = await doc.evaluate(COUNT);
    return {
      frames: Math.round((after.frames - before.frames) / seconds),
      ticks: Math.round((after.ticks - before.ticks) / seconds),
      state: after.state,
    };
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
  failed = true;
  console.log(`not ok - ${String(error.stack ?? error)}`);
} finally {
  other?.kill();
  app.stop();
  if (!failed) rmSync(root, { recursive: true, force: true, maxRetries: 10 });
  else console.log(`the run's files: ${root}`);
}
if (failed) process.exit(1);
