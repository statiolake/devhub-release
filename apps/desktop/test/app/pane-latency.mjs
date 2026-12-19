// A pane key's way to the screen, end to end (`docs/pane-motion.md`, "The
// card first"): DevHub from this checkout on the harness profile
// (`test/harness/app.mjs`), a Workspace's terminal, and the prefix keys typed
// as X input. For each of a split, a new tab, a move of the keyboard, a zoom
// and a close: the time from the key going down to the first frame in which
// the layout is another one — a pane's place or clip, a card, the tab strip,
// where the keyboard is. And a character typed 80 ms after the key that
// splits is the new pane's, on its screen once its shell is up.
//
// And what opens over the panes or beside them, by the same clock: a picker,
// a dialog, the command line, the Sidebar folded and unfolded, the file tree
// made from the picker and closed (`docs/design-language.md`, section 11: the motion
// begins on the frame after the input).
//
// The bounds are two frames for what only changes the tree, and one reading
// of the terminals more for a close (which asks what runs in front first).
// Measured on 4 CPUs under Xvfb from the key's own event, medians of 10:
// 8-17 ms and 40-44 ms.
// Before the card came first a split waited for a reading and the PTY (83
// ms, worst 137), a move of the keyboard for a reading (45 ms), a close for
// three readings and the PTY's end (147 ms, worst 257), and the character
// went to the pane the keys were typed in.
//
// A picker, a dialog and the Sidebar are main's answer (1-7 ms after the
// key) and the document's commits of it: first change 9-21 ms after the key
// on the same machine, its frame 15-29 ms. The command line and the file
// tree make an editor in the document before anything of them is drawn
// (first change 27-34 ms, frame 31-51 ms). The file tree's going was 59 ms
// (worst 102) while its close listed the terminals first; it is 17 ms.
//
//   ../../scripts/with-xvfb.sh node test/app/pane-latency.mjs     (after the app's build; Linux: xdotool)
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { startApp } from "../harness/app.mjs";
import { makeProfile } from "../harness/profile.mjs";

/** Rounds: each key is measured once a round, and its median bounded. */
const ROUNDS = 8;
/**
 * A key that only changes the tree: the frame it lands in and the next,
 * and xdotool's own start (the time is read before it; 3-8 ms).
 */
const TREE_BOUND_MS = 40;
/** A close: one reading of the terminals (a tmux started), then the tree. */
const CLOSE_BOUND_MS = 90;
/**
 * What opens from main's answer alone (a picker, a dialog, the Sidebar's
 * fold, the file tree's going): the commits of the answer, a frame and
 * xdotool's start. Three frames and that start.
 */
const OPEN_BOUND_MS = 60;
/** What makes an editor in the document first (the command line, the file tree). */
const EDITOR_BOUND_MS = 90;
/**
 * A split's terminal, from the key to its first picture, over what tmux
 * itself takes from `split-window` to the new pane's first byte with the
 * same shell and home (measured here each run; 14 ms on 4 CPUs). DevHub
 * took 300 ms over it while the view listed the terminals again for a
 * pane the layout had just made, 160 ms while the PTY's making was six
 * tmux clients and every kind's pages were read for the folder first, and
 * takes 90 ms over it on a quiet machine now (99 and 103 ms against 12):
 * the origin's kind read, two tmux clients, the view and its frame. The
 * bound is that with the stage's own load on it (190 ms over at a load of
 * 7 on 4 CPUs).
 */
const PICTURE_OVER_TMUX_MS = 250;
/** A fast typist's next key after the one that splits. */
const TYPED_AFTER_MS = 80;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Short: the control socket's path has to fit a socket address.
const root = mkdtempSync(join(tmpdir(), "dh-panelat-"));
const paths = makeProfile(root);
const port = 9400 + Math.floor(Math.random() * 400);
const app = await startApp(paths, {
  port,
  logPath: join(root, "app.log"),
  size: [1400, 900],
});
const xdotool = (...args) =>
  execFileSync("xdotool", args, { env: process.env });
const now = () => performance.timeOrigin + performance.now();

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

// Installed in the page: each frame, what the layout looks like (every
// pane's page with its place and clip, every card, the tabs, where the
// keyboard is), and each key the page was given with the pane it went to.
// Times are the wall clock's, as this process reads it.
const SAMPLER = `(() => {
  const m = (window.__paneLatency = { frames: [], keys: [] });
  const regionOf = (el) => el?.closest?.(".region")?.dataset.regionKey ?? null;
  const box = (el) => { const b = el.getBoundingClientRect(); return [b.left, b.top, b.width, b.height].map(Math.round).join(","); };
  window.addEventListener("keydown", (e) => m.keys.push({ key: e.key, pane: regionOf(e.target), input: e.target?.classList?.contains("control-input") === true }), true);
  const loop = () => requestAnimationFrame((frame) => {
    const pages = [...document.querySelectorAll(".region[data-region='page']")].filter((p) => p.getClientRects().length > 0);
    m.frames.push({
      at: performance.timeOrigin + frame,
      look: JSON.stringify([
        pages.map((p) => [p.dataset.regionKey, box(p), p.style.clipPath]),
        [...document.querySelectorAll(".pane-edge")].map((e) => [e.dataset.pane, box(e), e.className]),
        document.querySelectorAll("[role='tab']").length,
        regionOf(document.activeElement),
        [...document.querySelectorAll(".region:not([data-region='page'])")].filter((r) => r.getClientRects().length > 0).map((r) => [r.dataset.regionKey, box(r)]),
        document.querySelectorAll(".modal-slot:not([data-leaving])").length,
        document.querySelectorAll(".devhub-command-line-layer *").length > 0,
      ]),
      pages: pages.map((p) => p.dataset.regionKey),
      drawn: pages.filter((p) => p.querySelector("canvas.grid-canvas") !== null).map((p) => p.dataset.regionKey),
      keyboard: regionOf(document.activeElement),
      commandLine: document.querySelectorAll(".devhub-command-line-layer *").length > 0,
      tree: document.querySelector(".region[data-region='page']:not([data-hidden]) .devhub-editor-tree") !== null,
    });
    if (m.frames.length > 600) m.frames.splice(0, 300);
    loop();
  });
  loop();
  return true;
})()`;

const median = (values) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const said = (values) =>
  `median ${String(Math.round(median(values)))} ms, each ${JSON.stringify(values.map(Math.round))}`;
/** The machine, for a failure's report: a bound is a quiet machine's. */
const machine = () =>
  `${String(cpus().length)} CPUs, load ${readFileSync("/proc/loadavg", "utf8").trim().split(" ").slice(0, 3).join(" ")}`;

/**
 * tmux alone, on a server of its own: `split-window` to the first byte the
 * new pane's shell writes, the median of 9. Nothing when there is no tmux
 * to ask.
 */
async function tmuxFloor(home) {
  const tmux = spawn(
    "tmux",
    ["-S", join(root, "floor.sock"), "-f", "/dev/null", "-C", "new-session"],
    {
      cwd: home,
      env: {
        PATH: process.env.PATH,
        HOME: home,
        SHELL: "/bin/bash",
        TERM: "xterm-256color",
        LANG: "C.UTF-8",
      },
      stdio: ["pipe", "pipe", "ignore"],
    },
  );
  const failed = new Promise((resolve) => {
    tmux.on("error", () => resolve(undefined));
    tmux.on("exit", () => resolve(undefined));
  });
  const seen = new Set();
  let heard = () => undefined;
  let rest = "";
  tmux.stdout.on("data", (chunk) => {
    rest += String(chunk);
    for (;;) {
      const end = rest.indexOf("\n");
      if (end < 0) break;
      const pane = /^%output (%\d+) /u.exec(rest.slice(0, end))?.[1];
      rest = rest.slice(end + 1);
      if (pane === undefined || seen.has(pane)) continue;
      seen.add(pane);
      heard(performance.now());
    }
  });
  const took = [];
  await Promise.race([sleep(1500), failed]);
  for (let round = 0; round < 9 && tmux.exitCode === null; round += 1) {
    const first = new Promise((resolve) => {
      heard = resolve;
    });
    const asked = performance.now();
    tmux.stdin.write("split-window -h\n");
    const at = await Promise.race([first, failed, sleep(3000)]);
    if (at === undefined) break;
    took.push(at - asked);
    await sleep(300);
    tmux.stdin.write("kill-pane\n");
    await sleep(200);
  }
  if (tmux.exitCode === null) tmux.stdin.write("kill-server\n");
  return took.length === 0 ? undefined : median(took);
}

const failures = [];
const check = (name, ok, detail) => {
  if (ok) console.log(`ok - ${name}`);
  else {
    failures.push(name);
    console.log(`not ok - ${name}\n  ${detail}\n  machine: ${machine()}`);
  }
};

try {
  /** The window's document, once the Workspace terminal's first picture is drawn. */
  const findPage = async () => {
    app.cli([paths.workspaceA], paths.workspaceA);
    // It starts with nothing: its terminal, as the person starts one.
    app.cli(
      ["--tell", "pane", "tab", "new", "--workspace", paths.workspaceA],
      paths.workspaceA,
    );
    for (let i = 0; i < 120; i += 1) {
      await sleep(500);
      // Asked again now and then: a start still settling can drop the first.
      if (i % 30 === 29) app.cli([paths.workspaceA], paths.workspaceA);
      const targets = await (
        await fetch(`http://127.0.0.1:${String(port)}/json/list`)
      ).json();
      for (const target of targets.filter((t) => t.type === "page")) {
        const session = await cdp(target.webSocketDebuggerUrl).catch(
          () => undefined,
        );
        if (session === undefined) continue;
        const has = await session
          .evaluate("!!document.querySelector('.control-grids .grid-canvas')")
          .catch(() => false);
        if (has) return session;
        session.close();
      }
    }
    return undefined;
  };
  const page = await findPage();
  assert.ok(page, "no Workspace terminal came up");
  // The start's own work (the Sidebar, the first readings) is over.
  await sleep(3000);
  await page.evaluate(SAMPLER);
  await sleep(300);

  /**
   * `<D-q>` then `key` (`key` alone with `prefix` false), and what
   * followed: the time from the key going down to the first frame that
   * looks another way (or, with `shows`, the first that has that drawn),
   * and the panes of the frame before.
   */
  const press = async (key, then, shows, prefix = true) => {
    if (prefix) xdotool("key", "super+q");
    // Read before xdotool starts: the key goes down a few ms later (its
    // own start), so what is measured is long by that, never short. Read
    // after, the frame that answers the key was often before it.
    const down = now();
    // No pause between a modifier and its key: the pause would be measured.
    xdotool("keydown", "--delay", "0", key);
    xdotool("keyup", "--delay", "0", key);
    await then?.(down);
    const deadline = Date.now() + 3000;
    for (;;) {
      const seen = await page.evaluate(`(() => {
        const frames = window.__paneLatency.frames;
        const before = frames.findLast((f) => f.at <= ${String(down)});
        const after = frames.find((f) => f.at > ${String(down)} && before !== undefined && ${shows === undefined ? "f.look !== before.look" : `f.${shows}`});
        return before === undefined || after === undefined ? null : { ms: after.at - ${String(down)}, down: ${String(down)}, before: before.pages };
      })()`);
      if (seen !== null) return seen;
      if (Date.now() > deadline)
        throw new Error(
          `nothing changed on screen after ${prefix ? "<D-q>" : ""}${key}: ${await page.evaluate("JSON.stringify({ look: window.__paneLatency.frames.at(-1).look, keys: window.__paneLatency.keys.slice(-6), active: document.activeElement?.outerHTML.slice(0, 200) })")}`,
        );
      await sleep(50);
    }
  };
  /** A pane's id, from its page's region key. */
  const paneOf = (regionKey) => regionKey.split(":").at(-1);
  const capture = (pane) =>
    execFileSync(
      app.cliPath,
      ["--tell", "term", "capture", "--workspace", paths.workspaceA, pane],
      {
        cwd: paths.workspaceA, // The person's own `devhub`, from a terminal of DevHub's: not asked about.
        env: { ...app.cliEnv, DEVHUB_ORIGIN: "local\tscratch\tnone" },
        timeout: 30_000,
      },
    ).toString();

  const took = {
    split: [],
    keyboard: [],
    zoom: [],
    unzoom: [],
    tab: [],
    closeTab: [],
    close: [],
    picker: [],
    dialog: [],
    help: [],
    commandLine: [],
    fold: [],
    unfold: [],
    tree: [],
    treeGone: [],
  };
  const typed = [];
  const prompt = [];
  for (let round = 0; round < ROUNDS; round += 1) {
    // A split, and a character typed after it as a person would.
    await page.evaluate("window.__paneLatency.keys.length = 0");
    const split = await press("shift+v", async (down) => {
      await sleep(Math.max(0, TYPED_AFTER_MS - (now() - down)));
      xdotool("key", "a");
    });
    took.split.push(split.ms);
    await sleep(900);
    const state = await page.evaluate(`(() => {
      const m = window.__paneLatency;
      const last = m.frames.at(-1);
      const made = last.pages.find((key) => !${JSON.stringify(split.before)}.includes(key));
      const drawn = m.frames.find((f) => f.drawn.includes(made));
      return { made, keyboard: last.keyboard, key: m.keys.find((k) => k.key === "a")?.pane ?? null, input: m.keys.find((k) => k.key === "a")?.input ?? null, drawn: drawn === undefined ? null : drawn.at - ${String(split.down)} };
    })()`);
    assert.ok(
      state.made,
      `the split made no pane: ${JSON.stringify({ split, state })}`,
    );
    // Where it went, and that it got there: on the new pane's screen.
    // Once its shell has it: a shell still starting has not drawn its
    // prompt yet, on a machine that is busy.
    let screen = "";
    for (let tries = 0; tries < 8; tries += 1) {
      screen = capture(paneOf(state.made));
      if (/[#$] a\s*$/u.test(screen.trimEnd())) break;
      await sleep(500);
    }
    if (state.drawn !== null) prompt.push(state.drawn);
    typed.push({
      pane: state.key === state.made,
      keyboard: state.keyboard === state.made,
      screen: /[#$] a\s*$/u.test(screen.trimEnd()),
      // For a failure's report: whether the key found the terminal's own
      // input in its pane (else the bare region had the keyboard), and
      // what the screen ends with.
      input: state.input,
      saw: screen.trimEnd().slice(-60),
    });
    took.keyboard.push((await press("o")).ms);
    await sleep(500);
    took.zoom.push((await press("z")).ms);
    await sleep(600);
    took.unzoom.push((await press("z")).ms);
    await sleep(600);
    took.tab.push((await press("shift+c")).ms);
    await sleep(900);
    took.closeTab.push((await press("x")).ms);
    await sleep(800);
    took.close.push((await press("x")).ms);
    await sleep(800);
    // What opens over the panes, each closed again by its own key.
    took.picker.push((await press("g")).ms);
    await sleep(500);
    xdotool("key", "Escape");
    await sleep(500);
    took.dialog.push((await press("r")).ms);
    await sleep(500);
    xdotool("key", "Escape");
    await sleep(500);
    took.help.push((await press("question")).ms);
    await sleep(500);
    xdotool("key", "Escape");
    await sleep(500);
    took.commandLine.push((await press("colon", undefined, "commandLine")).ms);
    await sleep(600);
    xdotool("key", "ctrl+c");
    await sleep(500);
    // And beside them.
    took.fold.push((await press("b")).ms);
    await sleep(700);
    took.unfold.push((await press("b")).ms);
    await sleep(700);
    // The file tree, made as any page: the new-page picker asked for on
    // the command line, its row chosen, timed from that Return; then
    // closed as any pane (`<D-q>x`) from the tree, which has the keys.
    await press("colon", undefined, "commandLine");
    await sleep(300);
    xdotool("type", "--delay", "0", "pane split left --choose --focus");
    xdotool("key", "Return");
    await sleep(600);
    xdotool("type", "--delay", "0", "File Tree");
    await sleep(300);
    took.tree.push((await press("Return", undefined, "tree", false)).ms);
    await sleep(900);
    took.treeGone.push((await press("x")).ms);
    await sleep(800);
  }

  // Two splits and a character with nothing between them: the second
  // split is the first's pane's, and the character the second's. Each key
  // waits for the placements before it (`main/shell/heldKeys.ts`).
  const burst = [];
  for (let round = 0; round < 4; round += 1) {
    await page.evaluate("window.__paneLatency.keys.length = 0");
    const before = await page.evaluate(
      "window.__paneLatency.frames.at(-1).pages",
    );
    xdotool(
      "key",
      "--delay",
      "0",
      "super+q",
      "shift+v",
      "super+q",
      "shift+v",
      "x",
    );
    await sleep(1500);
    const state = await page.evaluate(`(() => {
      const m = window.__paneLatency;
      const last = m.frames.at(-1);
      const made = last.pages.filter((key) => !${JSON.stringify(before)}.includes(key));
      const x = m.keys.find((k) => k.key === "x");
      return { made, keyboard: last.keyboard, key: x?.pane ?? null };
    })()`);
    let screens = [];
    for (let tries = 0; tries < 8; tries += 1) {
      screens = state.made.map((one) => capture(paneOf(one)).trimEnd());
      if (screens.some((screen) => /[#$] x$/u.test(screen))) break;
      await sleep(500);
    }
    burst.push({
      panes: state.made.length,
      // The character went to the pane that has the keyboard, a new one,
      // and is on that pane's screen and no other's.
      pane: state.made.includes(state.key) && state.key === state.keyboard,
      screen:
        screens.filter((screen) => /[#$] x$/u.test(screen)).length === 1 &&
        /[#$] x$/u.test(screens[state.made.indexOf(state.key)] ?? ""),
      saw: screens.map((screen) => screen.slice(-30)),
    });
    for (let closing = 0; closing < state.made.length; closing += 1) {
      xdotool("key", "ctrl+c");
      await sleep(300);
      await press("x");
      await sleep(800);
    }
  }
  check(
    "two splits and a character typed at once: two panes, and the character is the second's",
    burst.every((one) => one.panes === 2 && one.pane && one.screen),
    JSON.stringify(burst),
  );

  for (const [what, name] of [
    ["split", "a split's card"],
    ["tab", "a new tab"],
    ["keyboard", "the keyboard moved to the next pane"],
    ["zoom", "a zoom"],
    ["unzoom", "a zoom taken back"],
  ])
    check(
      `${name} is on screen within ${String(TREE_BOUND_MS)} ms of its key`,
      median(took[what]) <= TREE_BOUND_MS,
      said(took[what]),
    );
  for (const [what, name] of [
    ["closeTab", "a tab's last pane closed"],
    ["close", "a pane closed"],
  ])
    check(
      `${name} is off the screen within ${String(CLOSE_BOUND_MS)} ms of its key`,
      median(took[what]) <= CLOSE_BOUND_MS,
      said(took[what]),
    );
  for (const [what, name, bound] of [
    ["picker", "a picker", OPEN_BOUND_MS],
    ["dialog", "a dialog", OPEN_BOUND_MS],
    ["help", "the sheet of every chord", OPEN_BOUND_MS],
    ["fold", "the Sidebar folding", OPEN_BOUND_MS],
    ["unfold", "the Sidebar unfolding", OPEN_BOUND_MS],
    ["treeGone", "the file tree going", OPEN_BOUND_MS],
    ["commandLine", "the command line", EDITOR_BOUND_MS],
    ["tree", "the file tree", EDITOR_BOUND_MS],
  ])
    check(
      `${name} begins on screen within ${String(bound)} ms of its key`,
      median(took[what]) <= bound,
      said(took[what]),
    );
  check(
    `a character typed ${String(TYPED_AFTER_MS)} ms after the key that splits is the new pane's, and reaches its shell`,
    typed.every((one) => one.pane && one.keyboard && one.screen),
    JSON.stringify(typed),
  );
  for (const [what, values] of Object.entries(took))
    console.log(`# ${what}: ${said(values)}`);
  const floor = await tmuxFloor(paths.home);
  if (floor === undefined)
    console.log(
      `# no tmux to compare with: a split's terminal drew its first picture: ${said(prompt)}`,
    );
  else
    check(
      `a split's terminal draws its first picture within ${String(PICTURE_OVER_TMUX_MS)} ms of what tmux alone takes (${String(Math.round(floor))} ms here)`,
      prompt.length === ROUNDS &&
        median(prompt) - floor <= PICTURE_OVER_TMUX_MS,
      said(prompt),
    );
  if (prompt.length > 0)
    console.log(`# a split's terminal drew its first picture: ${said(prompt)}`);
  console.log(`# machine: ${machine()}`);
  page.close();
} catch (error) {
  failures.push(String(error));
  throw error;
} finally {
  app.stop();
  // The app's last writes can still be landing as it goes.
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
console.log("# all passed");
