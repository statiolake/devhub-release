/**
 * The latency guard: a key typed in a terminal and in Monaco reaches the
 * screen as soon with three conversations streaming in the same document as
 * with them still (`docs/decisions/window.md`, `docs/process-model.md`).
 *
 * One document draws every key the person types, so a conversation's drawing
 * work on its thread is a wait for each key. The page (`page.tsx`) holds a
 * terminal, Monaco and three GUI conversations on screen; each key is typed
 * through X (the OS's own input, timed from the event's own time stamp to the
 * frame that paints it) first with the conversations still, then while they
 * stream. What streaming adds to the median is the guard's bound, and the
 * conversations must keep their pace. `LATENCY_PIPELINE=off` draws the
 * conversations in place on the document's thread, without the render
 * workers; what that costs is measured in `docs/decisions/window.md`.
 *
 * Run through run-under-electron.sh (an Xvfb display of its own on Linux).
 */

import { createRequire } from "node:module";
import { join } from "node:path";
import { cpus } from "node:os";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const require = createRequire(import.meta.url);
const { app, BrowserWindow, protocol } = require("electron");

const OUT = new URL("../../out/test-latency/", import.meta.url);
const { registerShellPageProtocol, SHELL_ORIGIN } = await import(
  new URL("main-out/main/shell/shellPageProtocol.js", OUT).href
);

/**
 * What streaming may add to a key's median way to the screen, in ms. The
 * spike measured +5 to +17 ms with the drawing in workers and +76 ms with it
 * on the document's thread, on the same 4 CPUs.
 */
const ADDED_BOUND_MS = 35;
/** Keys typed in each surface, for each measurement. */
const KEYS = 12;
const PIPELINE = process.env.LATENCY_PIPELINE ?? "on";
if (PIPELINE !== "on" && PIPELINE !== "off")
  throw new Error(`LATENCY_PIPELINE is on or off, not ${PIPELINE}`);
/**
 * `big` (the guard's): each answer also has a 160-line code block and a
 * 60-row table, as an Agent's answer writing a file or a results table.
 * `spike`: the spike's answer alone, which no longer separates the
 * pipeline from drawing in place (`docs/decisions/window.md`).
 */
const LOAD = process.env.LATENCY_LOAD ?? "big";
/**
 * The longest the document's thread may be held at once while the
 * conversations stream, in ms: a key typed then waits that long. Three
 * long blocks settling at once held it 110–210 ms with the render workers
 * and 300–430 ms with their parse and colouring on it, on 4 CPUs
 * (`docs/decisions/window.md`).
 */
const LONGEST_TASK_MS = 250;

const scratch = process.env.DEVHUB_TEST_SCRATCH;
if (!scratch) {
  throw new Error(
    "DEVHUB_TEST_SCRATCH is unset: run this through run-under-electron.sh",
  );
}
app.setPath("userData", join(scratch, "profile"));
app.on("window-all-closed", () => undefined);

// As main.ts registers it.
protocol.registerSchemesAsPrivileged([
  {
    scheme: "devhub-app",
    privileges: {
      secure: true,
      standard: true,
      supportFetchAPI: true,
      corsEnabled: true,
      codeCache: true,
    },
  },
]);

const abort = (error) => {
  console.log(`not ok - the run\n  ${String(error?.stack ?? error)}`);
  app.exit(1);
};
process.on("unhandledRejection", abort);
process.on("uncaughtException", abort);
setTimeout(
  () => abort(new Error("the run took over 4 minutes")),
  240_000,
).unref();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The median and the rest of a list of milliseconds. */
function quantiles(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p) =>
    sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
  return {
    n: sorted.length,
    p50: Math.round(at(0.5)),
    p90: Math.round(at(0.9)),
    max: Math.round(sorted.at(-1)),
  };
}

/**
 * The machine as a phase found it, for the report: the whole machine's CPU
 * time (Linux's /proc/stat) and run queue. The guard measures DevHub's
 * pipeline; a phase that shared the CPUs with other work says so here, so a
 * failure tells a slow pipeline from a busy machine.
 */
function machine() {
  if (process.platform !== "linux") return undefined;
  const [, ...ticks] = readFileSync("/proc/stat", "utf8")
    .split("\n")[0]
    .trim()
    .split(/\s+/)
    .map(Number);
  const idle = ticks[3] + ticks[4];
  const total = ticks.reduce((a, b) => a + b, 0);
  return { idle, total, load: readFileSync("/proc/loadavg", "utf8").trim() };
}
/** Between two `machine()` readings: how busy the CPUs were, and the load. */
function busy(from, to) {
  if (from === undefined || to === undefined) return "not measured";
  const total = to.total - from.total;
  const used = total - (to.idle - from.idle);
  return `CPUs ${String(Math.round((100 * used) / Math.max(1, total)))}% busy, load ${to.load.split(" ").slice(0, 3).join(" ")}`;
}

async function main() {
  registerShellPageProtocol(new URL("page/", OUT).pathname, () => undefined);
  const win = new BrowserWindow({
    x: 0,
    y: 0,
    width: 1560,
    height: 960,
    show: true,
    webPreferences: { sandbox: true, contextIsolation: true },
  });
  const logged = [];
  win.webContents.on("console-message", (event) => {
    if (event.level === "error") logged.push(event.message);
  });
  win.webContents.on("render-process-gone", (_event, details) =>
    abort(new Error(`the page's renderer went: ${details.reason}`)),
  );
  const page = (js) => win.webContents.executeJavaScript(js);

  await win.loadURL(
    `${SHELL_ORIGIN}/test/latency/page.html?pipeline=${PIPELINE}&load=${LOAD}`,
  );
  for (let i = 0; ; i += 1) {
    const ready = await page(
      `!!window.latency && !!document.querySelector(".monaco-editor") && document.querySelector("[data-entry-id]") !== null && document.querySelector("[data-unfilled]") === null`,
    );
    if (ready) break;
    if (i > 400)
      throw new Error(
        `the page never drew: ${JSON.stringify(await page("window.failures"))} ${logged.join(" | ")}`,
      );
    await sleep(50);
  }

  /** A real press at a point of the page, through X where there is one. */
  const click = (x, y) => {
    if (process.platform !== "linux") return;
    const content = win.getContentBounds();
    execFileSync("xdotool", [
      "mousemove",
      "--sync",
      String(content.x + x),
      String(content.y + y),
    ]);
    execFileSync("xdotool", ["click", "1"]);
  };
  const type = (char) => {
    if (process.platform === "linux") {
      execFileSync("xdotool", ["key", char]);
      return;
    }
    for (const kind of ["keyDown", "char", "keyUp"])
      win.webContents.sendInputEvent({ type: kind, keyCode: char });
  };

  /** Each key's way to the screen in `surface`, in ms. */
  async function measure(surface, char, x, y) {
    click(x, y);
    await sleep(200);
    await page(
      `latency.${surface === "term" ? "focusTerminal" : "focusMonaco"}(); latency.stats.${surface}.length = 0`,
    );
    for (let i = 0; i < KEYS; i += 1) {
      const before = await page(`latency.stats.${surface}.length`);
      type(char);
      const deadline = Date.now() + 10_000;
      while ((await page(`latency.stats.${surface}.length`)) <= before) {
        if (Date.now() > deadline)
          throw new Error(`a key typed in the ${surface} never painted`);
        await sleep(20);
      }
      // Spread over the stream's own beat, as a person types.
      await sleep(300 + Math.random() * 300);
    }
    return quantiles(await page(`latency.stats.${surface}.slice()`));
  }
  const both = async () => ({
    term: await measure("term", "x", 200, 200),
    monaco: await measure("monaco", "y", 300, 600),
  });

  const m0 = machine();
  const still = await both();
  const m1 = machine();
  await page("latency.stream(true)");
  await sleep(6000);
  const pace0 = await page("({ ...latency.stats })");
  const started = Date.now();
  const m2 = machine();
  const streaming = await both();
  const m3 = machine();
  const pace1 = await page("({ ...latency.stats })");
  await page("latency.stream(false)");
  const seconds = (Date.now() - started) / 1000;
  const eventsPerSecond = Math.round((pace1.events - pace0.events) / seconds);
  const commitsPerSecond = Math.round(
    (pace1.commits - pace0.commits) / seconds,
  );
  const drawn = await page("latency.drawn()");
  const keys = await page(
    "({ term: latency.stats.term.map(Math.round), monaco: latency.stats.monaco.map(Math.round) })",
  );
  const longTasks = await page("latency.stats.longTasks.slice()");
  const failures = await page("window.failures");

  console.log(
    `# latency (pipeline ${PIPELINE}, load ${LOAD}): terminal still ${JSON.stringify(still.term)} streaming ${JSON.stringify(streaming.term)}`,
  );
  console.log(
    `# latency (pipeline ${PIPELINE}, load ${LOAD}): monaco still ${JSON.stringify(still.monaco)} streaming ${JSON.stringify(streaming.monaco)}`,
  );
  console.log(
    `# stream: ${String(eventsPerSecond)} events/s, ${String(commitsPerSecond)} commits/s; drawn ${JSON.stringify(drawn)}; long tasks ${String(longTasks.length)}, longest ${JSON.stringify([...longTasks].sort((a, b) => b - a).slice(0, 5))} ms, ${String(longTasks.reduce((a, b) => a + b, 0))} ms in all`,
  );

  // Where the machine was while each phase ran (the spike's and the
  // guard's bounds are a quiet machine's 4 CPUs: docs/decisions/window.md).
  const machineSaid = `still: ${busy(m0, m1)}; streaming: ${busy(m2, m3)}; ${String(cpus().length)} CPUs`;
  console.log(`# machine: ${machineSaid}`);

  let failed = 0;
  const check = (name, ok, detail) => {
    if (ok) console.log(`ok - ${name}`);
    else {
      failed += 1;
      console.log(`not ok - ${name}\n  ${detail}\n  machine: ${machineSaid}`);
    }
  };
  // Not a still page measured twice: the three conversations streamed the
  // whole time, and what they streamed was drawn — math, coloured code. Each
  // is fed every 20 ms on the document's thread, so its pace is what that
  // thread has to spare: about 130 events/s for the three, and under 50
  // when a frame cost the thread what a context changed at every frame did
  // (`docs/decisions/window.md`).
  check(
    "the conversations kept their pace while the keys were typed, and were drawn",
    eventsPerSecond >= 70 &&
      commitsPerSecond >= 60 &&
      drawn.katex > 0 &&
      drawn.coloured > 0,
    `${String(eventsPerSecond)} events/s, ${String(commitsPerSecond)} commits/s, drawn ${JSON.stringify(drawn)}`,
  );
  // A Mermaid diagram is drawn in a frame of another site, so a process of
  // its own: the library's layout never runs on the keys' thread.
  const main = win.webContents.mainFrame;
  const diagramsFrame = main.framesInSubtree.find((frame) =>
    frame.url.startsWith("devhub-app://diagrams/"),
  );
  check(
    "the diagrams were drawn, in a frame that is a process of its own",
    drawn.diagrams > 0 &&
      drawn.diagramsFailed === 0 &&
      diagramsFrame !== undefined &&
      diagramsFrame.osProcessId !== main.osProcessId,
    `${String(drawn.diagrams)} drawn, ${String(drawn.diagramsFailed)} failed; the frame ${diagramsFrame === undefined ? "absent" : `in process ${String(diagramsFrame.osProcessId)}, the document in ${String(main.osProcessId)}`}`,
  );
  for (const [surface, name] of [
    ["term", "a terminal"],
    ["monaco", "Monaco"],
  ]) {
    const added = streaming[surface].p50 - still[surface].p50;
    check(
      `a key in ${name} reaches the screen within ${String(ADDED_BOUND_MS)} ms of its time with the conversations still`,
      added <= ADDED_BOUND_MS,
      `median ${String(still[surface].p50)} ms still, ${String(streaming[surface].p50)} ms streaming (+${String(added)}); streaming, each key: ${JSON.stringify(keys[surface])} ms`,
    );
  }
  // The median of a dozen keys rarely lands on the one long task a block
  // costs as it settles; the thread held that long is what a key then
  // waits, so it is bounded itself.
  const longest = Math.max(0, ...longTasks);
  check(
    `the document's thread was never held over ${String(LONGEST_TASK_MS)} ms while the conversations streamed`,
    longest <= LONGEST_TASK_MS,
    `its long tasks: ${JSON.stringify([...longTasks].sort((a, b) => b - a))} ms`,
  );
  check(
    "the page raised nothing",
    failures.length === 0 && logged.length === 0,
    JSON.stringify({ failures, logged }),
  );
  win.destroy();
  console.log(failed === 0 ? "# all passed" : `# ${String(failed)} failed`);
  app.exit(failed === 0 ? 0 : 1);
}

app.whenReady().then(main).catch(abort);
