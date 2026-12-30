// A key's way to the screen, end to end (`docs/pane-motion.md`, "The card first"), typed as X
// input: from the key going down to the first frame in which the layout is another one, or what it
// opens is there (`docs/design-language.md`, section 11).
//
// The bounds are two frames for what only changes the tree, and one reading of the terminals more
// for a close (which asks what runs in front first). Measured on 4 CPUs under Xvfb from the key's
// own event, medians of 10: 8-17 ms and 40-44 ms.
//
// A picker, a dialog and the Sidebar are main's answer (1-7 ms after the key) and the document's
// commits of it: first change 9-21 ms after the key on the same machine, its frame 15-29 ms. The
// command line and the file tree make an editor in the document before anything of them is drawn
// (first change 27-34 ms, frame 31-51 ms). The file tree leaves the screen in 17 ms.
import { SAMPLED_BOX, laidOut } from "../harness/onScreen.mjs";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { cpus } from "node:os";
import { join } from "node:path";
import { terminalOrigin } from "../harness/app.mjs";
import { firstTerminal, newRun, xdotool } from "../harness/drive.mjs";
import { median } from "../../src/model/median.ts";

const run = await newRun();
const { root, paths } = run;
const ROUNDS = 8;
/**
 * A key that only changes the tree: the frame it lands in and the next,
 * and xdotool's own start (the time is read before it; 3-8 ms).
 */
const TREE_BOUND_MS = 40;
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
 * A split's terminal, from the key to its first picture, over what tmux itself
 * takes from `split-window` to the new pane's first byte with the same shell
 * and home (measured here each run; 14 ms on 4 CPUs). DevHub takes 90 ms over
 * it on a quiet machine (99 and 103 ms against 12): the origin's kind read, two
 * tmux clients, the view and its frame. The bound is that with the stage's own
 * load on it (190 ms over at a load of 7 on 4 CPUs).
 */
const PICTURE_OVER_TMUX_MS = 250;
const TYPED_AFTER_MS = 80;

const app = await run.start();
const now = () => performance.timeOrigin + performance.now();

// Times are the wall clock's, as this process reads it.
const SAMPLER = `(() => {
  const m = (window.__paneLatency = { frames: [], keys: [] });
  const regionOf = (el) => el?.closest?.(".region")?.dataset.regionKey ?? null;
  ${SAMPLED_BOX}
  window.addEventListener("keydown", (e) => m.keys.push({ key: e.key, pane: regionOf(e.target), input: e.target?.classList?.contains("control-input") === true }), true);
  const loop = () => requestAnimationFrame((frame) => {
    const pages = ${laidOut(".region[data-region='page']")};
    m.frames.push({
      at: performance.timeOrigin + frame,
      look: JSON.stringify([
        pages.map((p) => [p.dataset.regionKey, box(p), p.style.clipPath]),
        [...document.querySelectorAll(".pane-edge")].map((e) => [e.dataset.pane, box(e), e.className]),
        document.querySelectorAll("[role='tab']").length,
        regionOf(document.activeElement),
        ${laidOut(".region:not([data-region='page'])")}.map((r) => [r.dataset.regionKey, box(r)]),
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

const said = (values) =>
  `median ${String(Math.round(median(values)))} ms, each ${JSON.stringify(values.map(Math.round))}`;
/** For a failure's report: a bound is a quiet machine's. */
const machine = () =>
  `${String(cpus().length)} CPUs, load ${readFileSync("/proc/loadavg", "utf8").trim().split(" ").slice(0, 3).join(" ")}`;

/**
 * On a server of its own: `split-window` to the first byte the new pane's shell
 * writes, the median of 9. Nothing when there is no tmux to ask.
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

const check = (name, ok, detail) => {
  if (ok) run.held(name);
  else run.failed(name, `${detail}\nmachine: ${machine()}`);
};

try {
  const page = await firstTerminal(app, paths.workspaceA);
  // The start's own work (the Sidebar, the first readings) is over.
  await sleep(3000);
  await page.evaluate(SAMPLER);
  await sleep(300);

  /**
   * `<D-q>` then `key` (`key` alone with `prefix` false), and what followed:
   * the time to the first frame that looks another way (or, with `shows`, the
   * first that has that drawn), and the panes of the frame before.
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
  const paneOf = (regionKey) =>
    page.evaluate(
      `document.querySelector('[data-region-key="${regionKey}"] .pane-page').dataset.pane`,
    );
  const capture = (pane) =>
    execFileSync(
      app.cliPath,
      ["--tell", "term", "capture", "--workspace", paths.workspaceA, pane],
      {
        cwd: paths.workspaceA, // The person's own `devhub`, from a terminal of DevHub's: not asked about.
        env: { ...app.cliEnv, ...terminalOrigin() },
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
    // That it got there: on the new pane's screen, once its shell has it. A
    // shell still starting has not drawn its prompt yet, on a machine that is
    // busy.
    let screen = "";
    for (let tries = 0; tries < 8; tries += 1) {
      screen = capture(await paneOf(state.made));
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
    took.fold.push((await press("b")).ms);
    await sleep(700);
    took.unfold.push((await press("b")).ms);
    await sleep(700);
    // Made as any page: the new-page picker asked for on the command line, its
    // row chosen, timed from that Return.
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

  // With nothing between them, each key waits for the placements before it
  // (`main/shell/heldKeys.ts`): the second split is the first's pane's, and the
  // character the second's.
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
      const made = await Promise.all(state.made.map(paneOf));
      screens = made.map((one) => capture(one).trimEnd());
      if (screens.some((screen) => /[#$] x$/u.test(screen))) break;
      await sleep(500);
    }
    burst.push({
      panes: state.made.length,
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
  await run.threw(error);
} finally {
  run.end();
}
