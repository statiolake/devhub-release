// The title bar's Back and Forward, pressed as a person presses them
// (statiolake/project-items#256, #246): DevHub from this checkout on the
// harness profile (`test/harness/app.mjs`), a folder opened, a file opened
// beside its terminal (the keys in the Editor), a second tab, another
// Workspace, a tab closed — and after each, the real button clicked with
// the pointer (X input through `xdotool`) for as long as it is enabled.
// The rule under test is the one definition in `AppModel.samePlace`:
// **an arrow is enabled exactly when pressing it changes the place on
// screen, and every press does.** A press that leaves the window showing
// what it showed fails here, as does a walk back and forward again that
// does not end where it began.
//
//   scripts/with-xvfb.sh node test/app/history-back.mjs   (after the build)
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startApp } from "../harness/app.mjs";
import { makeProfile } from "../harness/profile.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Short: the control socket's path has to fit a socket address.
const root = mkdtempSync(join(tmpdir(), "dh-back-"));
const paths = makeProfile(root);
const port = 9400 + Math.floor(Math.random() * 400);
const app = await startApp(paths, {
  port,
  logPath: join(root, "app.log"),
  size: [1200, 800],
  // Everything under the run's root trusted, as Settings ▸ Trust would
  // have it: the Agent starts without asking (as `quit-fuzz.mjs` does).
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

/** X input, as a person's keyboard gives it. */
const xdotool = (...args) =>
  execFileSync("xdotool", args, { env: process.env }).toString();
const key = (...keys) => xdotool("key", "--delay", "60", ...keys);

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

/**
 * Whether the window's one document answers `test` truthily: it draws the
 * Agents, the terminals and the Editor, each in its region
 * (`[data-region]`).
 */
async function inDocument(test) {
  return Boolean(await fromDocument(test));
}

/** What the window's one document answers to `expression`. */
async function fromDocument(expression) {
  const targets = await (
    await fetch(`http://127.0.0.1:${String(port)}/json/list`)
  ).json();
  const document = targets.find(
    (t) => t.type === "page" && t.url.includes("index.html"),
  );
  if (document === undefined) return undefined;
  const session = await cdp(document.webSocketDebuggerUrl).catch(
    () => undefined,
  );
  if (session === undefined) return undefined;
  const value = await session.evaluate(expression).catch(() => undefined);
  session.close();
  return value;
}

async function until(what, check, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await sleep(250);
  }
}

const failures = [];
const check = async (name, fn) => {
  try {
    await fn();
    console.log(`ok - ${name}`);
  } catch (error) {
    failures.push(name);
    console.log(
      `not ok - ${name}\n${String(error.message).replace(/^/gm, "  ")}`,
    );
  }
};

/** The pointer pressed at a point of the window's document. */
const click = (x, y) =>
  xdotool(
    "mousemove",
    String(Math.round(x)),
    String(Math.round(y)),
    "click",
    "1",
  );

/**
 * The place on screen, as the document draws it: the areas that are shown
 * (a Workspace's tree, and the page of each pane of the tab on screen),
 * and the two arrows.
 */
const READ = `(() => {
  const arrow = (label) => {
    const button = document.querySelector("button[aria-label='" + label + "']");
    if (button === null) return undefined;
    const box = button.getBoundingClientRect();
    return {
      enabled: !button.disabled,
      x: window.screenX + box.x + box.width / 2,
      y: window.screenY + box.y + box.height / 2,
    };
  };
  return {
    place: [...document.querySelectorAll(".region:not([data-hidden])")]
      .map((region) => region.dataset.regionKey)
      .filter((key) => key !== undefined && key !== "sidebar")
      .sort()
      .join(" "),
    back: arrow("戻る"),
    forward: arrow("進む"),
  };
})()`;

/** The screen once it has stopped moving: two readings alike. */
async function settled() {
  let last = await fromDocument(READ);
  for (let tries = 0; tries < 40; tries += 1) {
    await sleep(300);
    const now = await fromDocument(READ);
    if (
      now !== undefined &&
      last !== undefined &&
      now.back !== undefined &&
      JSON.stringify(now) === JSON.stringify(last)
    )
      return now;
    last = now;
  }
  throw new Error("the window never settled");
}

/**
 * One arrow pressed for as long as it is enabled: each press must change
 * the place on screen. The places it went through.
 */
async function walk(direction) {
  const places = [];
  for (let presses = 0; ; presses += 1) {
    assert.ok(
      presses < 20,
      `${direction} never ran out: ${places.join(" → ")}`,
    );
    const before = await settled();
    const arrow = before[direction];
    if (!arrow.enabled) return places;
    click(arrow.x, arrow.y);
    await sleep(600);
    const after = await settled();
    assert.notEqual(
      after.place,
      before.place,
      `${direction} was enabled and pressing it changed nothing on screen (${before.place}), after ${places.join(" → ")}`,
    );
    places.push(after.place);
  }
}

/** Back to the end and Forward to the end: every press moves, and the walk ends where it began. */
async function backAndForward(name, least) {
  await check(name, async () => {
    const start = await settled();
    assert.ok(start.back.enabled, "Back is not enabled");
    const back = await walk("back");
    assert.ok(
      back.length >= least,
      `Back went through ${String(back.length)} places, fewer than ${String(least)}: ${back.join(" → ")}`,
    );
    const forward = await walk("forward");
    assert.equal(forward.length, back.length, "Forward's steps are not Back's");
    assert.equal((await settled()).place, start.place);
  });
}

const shows = (selector) =>
  inDocument(
    `[...document.querySelectorAll(${JSON.stringify(selector)})].some((el) => el.getBoundingClientRect().width > 0)`,
  );
const TERMINAL = ".region[data-of='terminal']:not([data-hidden])";
const treeOf = (folder) =>
  `.region[data-region-key=${JSON.stringify(`tree:${folder}`)}]:not([data-hidden])`;
const pages = async () =>
  (await settled()).place.split(" ").filter((key) => key.startsWith("page:"))
    .length;

try {
  const A = paths.workspaceA;
  const B = paths.workspaceB;
  writeFileSync(join(A, "back.txt"), "one\n");
  // Scratch starts with nothing: its terminal, as the person starts one.
  app.cli(["--tell", "pane", "tab", "new", "--workspace", "scratch"], root);
  await until("the window's first terminal", () => shows(TERMINAL));

  // A folder opened, and its terminal started: one place, not two.
  app.cli([A], root);
  await until("A's tree", () => shows(treeOf(A)));
  app.cli(["--tell", "pane", "tab", "new", "--workspace", A], root);
  await until("A's terminal", () => shows(TERMINAL));
  await backAndForward("a folder just opened: one press of Back leaves it", 1);

  // A file opened from it: the Editor beside the terminal, with the keys.
  app.cli(["back.txt"], A);
  await until("the Editor", () =>
    shows(".region[data-of='editor']:not([data-hidden]) .view-lines"),
  );
  await sleep(1500);
  await backAndForward("with the keys in the Editor beside the terminal", 1);

  // A second tab (\`Cmd+Q C\`, the same), from the Editor.
  key("super+q");
  key("C");
  await until(
    "the second tab alone on screen",
    async () => (await pages()) === 1,
  );
  await backAndForward(
    "from a second tab: the first tab, then out of the folder",
    2,
  );

  // Another Workspace, and back through both tabs of the first, twice.
  app.cli([B], root);
  await until("B's tree", () => shows(treeOf(B)));
  app.cli(["--tell", "pane", "tab", "new", "--workspace", B], root);
  await until("B's terminal", () => shows(TERMINAL));
  await backAndForward("from another Workspace", 3);

  // One press back is the first Workspace's second tab; closed
  // (`Cmd+Q x`), it is no place any more, and what is left of the history
  // still moves at every press.
  await check(
    "after a tab is closed: every enabled press still moves",
    async () => {
      const from = await settled();
      click(from.back.x, from.back.y);
      await until(
        "A's second tab",
        async () => shows(treeOf(A)) && (await pages()) === 1,
      );
      key("super+q");
      key("x");
      await until("A's first tab", async () => (await pages()) === 2);
      const back = await walk("back");
      assert.ok(back.length >= 1, "Back went nowhere");
      await walk("forward");
      await walk("back");
    },
  );
} catch (error) {
  failures.push(String(error));
  console.log(`not ok - ${String(error.stack ?? error)}`);
} finally {
  app.stop();
  if (failures.length === 0) {
    try {
      rmSync(root, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 200,
      });
    } catch {
      // What the app's last processes still write: the run's own, in tmp.
    }
  } else console.log(`the run's files: ${root}`);
}
if (failures.length > 0) {
  console.log(`${String(failures.length)} failed`);
  process.exit(1);
}
