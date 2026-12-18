#!/usr/bin/env node
// The person's moves around the window, timed (statiolake/project-items#275):
// switching Workspaces from the Sidebar, the pane keys, a picker and the
// command line, and the browser — a link to a new tab, a link in the same
// tab, Back, a tab closed. Against an isolated DevHub that
// `test/sim/launch.mjs` started (never one of the person's), driven by real
// X input on its own display, read over CDP.
//
//   scripts/with-xvfb.sh --screen 1440x900x24 \
//     node apps/desktop/test/sim/launch.mjs /tmp/pf --size 1440x900 \
//       --trust alpha --trust beta --trust home &
//   node apps/desktop/test/perf/navigation.mjs /tmp/pf [--rounds 6]
//     [--trace FILE] [--main-profile] [--renders] [--json FILE]
//
// It sets the window up itself the first time (four Workspaces: alpha with
// two terminals, beta with a terminal and a browser on a local page, gamma
// with a GUI Agent, delta with a terminal, and an Editor with a file in
// alpha), then runs each move `--rounds` times. For each it prints, from the
// key or the press (read just before xdotool starts, so long by its own few
// ms, never short):
//
// - first: the first frame that looks another way (the regions on screen,
//   the browser pages shown, the tabs, where the keys are);
// - settled: the last frame that changed within 1.5 s of it;
// - worst frame: the longest gap between two frames from the input until
//   settled (what the eye sees as a stall);
// - event: the document's own Event Timing of the input (input to the next
//   paint), split into waiting, handlers and the rest of the frame, when the
//   document had the input (not a press in a browser's page).
//
// --trace FILE records a Chrome trace of every process (the window's
// renderer, the browsers' guests, the GPU process and main's UI thread) over
// the run, for DevTools' Performance panel. --main-profile takes main's
// JavaScript profile over the run (`devhub --tell debug cpu-profile`).
// --renders counts the React components drawn per move: it reloads the
// window's document with a DevTools hook installed first, so read its
// numbers from a build with names (`vite build --minify false`).
//
// Under Xvfb there is no GPU: the compositing and raster are Chromium's
// software path, slower than a Mac's. `first` and the worst frame carry that
// cost; Event Timing's handlers and the trace's script, style and layout do
// not.
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import minimist from "minimist";

const argv = minimist(process.argv.slice(2), {
  boolean: ["main-profile", "renders", "busy", "cost"],
  string: ["trace", "json"],
  default: { rounds: 6, extra: 0 },
});
const root = resolve(String(argv._[0] ?? ""));
const state = JSON.parse(readFileSync(join(root, "state.json"), "utf8"));
const work = join(state.paths.home, "work");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => performance.timeOrigin + performance.now();

// The app's display, read from its own environment: never the person's.
const appEnv = Object.fromEntries(
  readFileSync(`/proc/${String(state.pid)}/environ`, "utf8")
    .split("\0")
    .filter((kv) => /^(DISPLAY|XAUTHORITY)=/u.test(kv))
    .map((kv) => [kv.slice(0, kv.indexOf("=")), kv.slice(kv.indexOf("=") + 1)]),
);
const x = (...args) =>
  execFileSync("xdotool", args, { env: { PATH: process.env.PATH, ...appEnv } });
const devhub = (args, cwd = state.paths.home) =>
  execFileSync(state.cliPath, args, {
    cwd,
    // The person's own `devhub`, from a terminal of DevHub's.
    env: { ...state.env, DEVHUB_ORIGIN: "local\tscratch\tnone" },
    timeout: 60_000,
  }).toString();

/** A CDP session on one target's websocket. */
async function cdp(url) {
  const ws = new WebSocket(url);
  await new Promise((ok, fail) => {
    ws.onopen = ok;
    ws.onerror = fail;
  });
  let id = 0;
  const pending = new Map();
  const listeners = new Map();
  ws.onmessage = (event) => {
    const m = JSON.parse(event.data);
    if (m.method !== undefined) listeners.get(m.method)?.(m.params);
    const waiting = pending.get(m.id);
    if (waiting === undefined) return;
    pending.delete(m.id);
    if (m.error) waiting.fail(new Error(JSON.stringify(m.error)));
    else waiting.ok(m.result);
  };
  const send = (method, params = {}) =>
    new Promise((ok, fail) => {
      id += 1;
      pending.set(id, { ok, fail });
      ws.send(JSON.stringify({ id, method, params }));
    });
  return {
    send,
    on: (method, listener) => listeners.set(method, listener),
    async evaluate(expression) {
      const r = await send("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (r.exceptionDetails)
        throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 800));
      return r.result.value;
    },
    close: () => ws.close(),
  };
}

const base = `http://127.0.0.1:${String(state.port)}`;
const targets = async () => (await fetch(`${base}/json/list`)).json();
async function documentSession() {
  const target = (await targets()).find(
    (t) => t.type === "page" && new URL(t.url).pathname.endsWith("/index.html"),
  );
  if (target === undefined) throw new Error("no window document over CDP");
  return cdp(target.webSocketDebuggerUrl);
}

// A local site for the browser: five pages of a few hundred rows, linking
// to each other in the same tab and in a new one.
const site = createServer((req, res) => {
  const n = Number(/page(\d)/u.exec(req.url ?? "")?.[1] ?? 0);
  const rows = Array.from(
    { length: 300 },
    (_, i) =>
      `<li><a href="page${String((n + i) % 5)}.html">item ${String(i)}</a> ${"lorem ipsum ".repeat(3 + ((i * 7) % 10))}</li>`,
  ).join("");
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(
    `<!doctype html><title>Page ${String(n)}</title><style>body{font-family:sans-serif;margin:24px}li{padding:4px;border-bottom:1px solid #ddd}</style>` +
      `<h1>Page ${String(n)}</h1><p><a id="newtab" href="page${String((n + 1) % 5)}.html" target="_blank">next in a new tab</a> | <a id="same" href="page${String((n + 1) % 5)}.html">next here</a></p><ul>${rows}</ul>`,
  );
});
await new Promise((ok) => site.listen(0, "127.0.0.1", ok));
const siteUrl = `http://127.0.0.1:${String(site.address().port)}`;

let page = await documentSession();

// Each frame: when, and what the window looks like — the regions on screen
// with their boxes, the browser pages drawn, the tabs, where the keys are,
// the popups. Cheap enough to run every frame (a few hundred elements read).
const sampler = (frames) => `(() => {
  if (window.__nav) return true;
  const m = (window.__nav = { frames: [], events: [] });
  const box = (el) => { const b = el.getBoundingClientRect(); return [b.left, b.top, b.width, b.height].map(Math.round).join(","); };
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) if (e.interactionId) m.events.push({ at: performance.timeOrigin + e.startTime, name: e.name, duration: e.duration, wait: e.processingStart - e.startTime, handlers: e.processingEnd - e.processingStart });
  }).observe({ type: "event", buffered: false, durationThreshold: 16 });
  // The look is read again only after the document changed (a mutation, a
  // focus moved), so the sampler costs little beside what it measures.
  let dirty = true, look = "";
  new MutationObserver(() => { dirty = true; }).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  for (const type of ["focusin", "focusout", "resize"]) window.addEventListener(type, () => { dirty = true; }, true);
  const read = () => {
    const regions = [...document.querySelectorAll(".region:not([data-hidden])")].filter((r) => r.getClientRects().length > 0).map((r) => r.dataset.regionKey + "@" + box(r));
    const slots = [...document.querySelectorAll(".browser-page-slot")].filter((w) => w.closest("[data-hidden]") === null).map((w) => box(w));
    const tabs = [...document.querySelectorAll("[role='tab']")].filter((t) => t.getClientRects().length > 0).map((t) => t.textContent);
    const active = document.activeElement?.closest?.(".region")?.dataset.regionKey ?? null;
    const popups = document.querySelectorAll(".modal-slot:not([data-leaving]), .devhub-command-line-layer *").length;
    return JSON.stringify([regions, slots, tabs, active, popups, document.title]);
  };
  const loop = () => requestAnimationFrame((t) => {
    if (dirty) { dirty = false; look = read(); }
    m.frames.push({ at: performance.timeOrigin + t, look });
    if (m.frames.length > 2000) m.frames.splice(0, 1000);
    loop();
  });
  if (${String(frames)}) loop();
  return true;
})()`;

// --renders: a DevTools hook that counts, per commit, the components that
// rendered (a fiber with PerformedWork), by name.
const RENDER_HOOK = `(() => {
  const counts = (window.__renders = { commits: 0, byName: {}, props: {} });
  const name = (f) => { const t = f.type; return typeof t === "function" ? (t.displayName || t.name || "?") : typeof t === "object" && t !== null ? (t.displayName || (t.type && (t.type.displayName || t.type.name)) || (t.render && (t.render.displayName || t.render.name)) || "?") : null; };
  // A subtree this render did not reach keeps its fibers (the child is the
  // alternate's own) with the flags of the render that last drew them: not
  // walked.
  const walk = (f) => { for (; f; f = f.sibling) { if ((f.flags & 1) && (f.tag === 0 || f.tag === 1 || f.tag === 11 || f.tag === 14 || f.tag === 15)) { const n = name(f) || "?"; counts.byName[n] = (counts.byName[n] || 0) + 1; const was = f.alternate?.memoizedProps; if (was && f.memoizedProps && typeof was === "object") for (const k of Object.keys(f.memoizedProps)) if (k !== "children" && was[k] !== f.memoizedProps[k]) counts.props[n + "." + k] = (counts.props[n + "." + k] || 0) + 1; let c = f.dependencies?.firstContext, a = f.alternate?.dependencies?.firstContext, i = 0; for (; c && a; c = c.next, a = a.next, i++) if (c.memoizedValue !== a.memoizedValue) { const v = c.memoizedValue; const key = n + ".context" + i + "(" + (v !== null && typeof v === "object" ? Object.keys(v).slice(0, 3).join(",") : typeof v) + ")"; counts.props[key] = (counts.props[key] || 0) + 1; } } if (f.child && !(f.alternate && f.alternate.child === f.child)) walk(f.child); } };
  let next = 1;
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { isDisabled: false, supportsFiber: true, renderers: new Map(), inject(r) { const id = next++; this.renderers.set(id, r); return id; }, checkDCE() {}, onScheduleFiberRoot() {}, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {}, setStrictMode() {},
    onCommitFiberRoot(_id, root) { counts.commits += 1; walk(root.current.child); } };
})()`;

if (argv.renders) {
  await page.send("Page.enable");
  await page.send("Page.addScriptToEvaluateOnNewDocument", {
    source: RENDER_HOOK,
  });
  // The script is this session's: it stays open across the reload.
  await page.send("Page.reload");
  await sleep(8000);
}

/**
 * A log of a few lines every 100 ms, as a dev server or a watcher prints,
 * with bash's builtins only: no process forked per line, so the machine is
 * not what is loaded (the wait is a read that times out on a pipe that never
 * speaks).
 */
const BUSY =
  "exec 9< <(sleep infinity); i=0; while :; do i=$((i+1)); printf '%(%T)T [info] request %d GET /api/items?page=%d 200 %dms\\n' -1 $i $((i%50)) $((i%300)); [ $((i%5)) = 0 ] && printf '\\033[33mwarn\\033[0m slow query took %dms\\n' $((i%900)); read -t 0.1 -u 9; done";

/** The Workspaces this run uses, made once; beta's browser on this run's site. */
async function setUp() {
  const listed = devhub(["--tell", "workspace", "list"]);
  if (listed.includes(join(work, "delta"))) {
    devhub([join(work, "beta")], join(work, "beta"));
    await sleep(1500);
    await browseTo(`${siteUrl}/page0.html`);
    return;
  }
  for (const name of ["alpha", "beta", "gamma", "delta"]) {
    execFileSync("mkdir", ["-p", join(work, name)]);
    devhub([join(work, name)], join(work, name));
    await sleep(800);
  }
  const at = (name) => ["--workspace", join(work, name)];
  devhub(["--tell", "pane", "tab", "new", ...at("alpha")], join(work, "alpha"));
  devhub(
    ["--tell", "pane", "split", "right", ...at("alpha")],
    join(work, "alpha"),
  );
  devhub(["--tell", "pane", "tab", "new", ...at("beta")], join(work, "beta"));
  devhub(
    ["--tell", "pane", "split", "right", "--kind", "browser", ...at("beta")],
    join(work, "beta"),
  );
  devhub(
    [
      "--tell",
      "pane",
      "tab",
      "new",
      "--kind",
      "agent",
      "--profile",
      "fake",
      ...at("gamma"),
    ],
    join(work, "gamma"),
  );
  devhub(["--tell", "pane", "tab", "new", ...at("delta")], join(work, "delta"));
  // --extra N: more Workspaces, each with a terminal and every other one a
  // browser on the site too, all shown once (so kept, as a person's are).
  for (let i = 0; i < Number(argv.extra); i += 1) {
    const name = `extra${String(i)}`;
    execFileSync("mkdir", ["-p", join(work, name)]);
    devhub([join(work, name)], join(work, name));
    await sleep(600);
    // --busy: its terminal prints a log as a dev server or a build does.
    devhub(
      [
        "--tell",
        "pane",
        "tab",
        "new",
        ...at(name),
        ...(argv.busy ? ["--", "bash", "-c", BUSY] : []),
      ],
      join(work, name),
    );
    if (i % 2 === 0)
      devhub(
        ["--tell", "pane", "split", "right", "--kind", "browser", ...at(name)],
        join(work, name),
      );
    await sleep(1200);
    if (i % 2 === 0)
      await browseTo(`${siteUrl}/page${String(i % 5)}.html?extra=${String(i)}`);
  }
  devhub([join(work, "alpha")], join(work, "alpha"));
  await sleep(1000);
  devhub(["src/ui/ui0.ts"], join(work, "alpha"));
  await sleep(1500);
  // beta's browser on the local site: its address typed as a person would.
  devhub([join(work, "beta")], join(work, "beta"));
  await sleep(1500);
  await browseTo(`${siteUrl}/page0.html`);
}

/** The blank browser on screen goes to `url`, its address typed as a person would. */
async function browseTo(url) {
  const address = await page.evaluate(
    `(() => { const a = [...document.querySelectorAll(".browser-address input")].find((i) => i.getClientRects().length > 0); if (!a) return null; const b = a.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; })()`,
  );
  if (address === null) throw new Error("no browser address on screen");
  x(
    "mousemove",
    String(Math.round(address[0])),
    String(Math.round(address[1])),
    "click",
    "1",
  );
  await sleep(200);
  x("key", "ctrl+a");
  x("type", url);
  x("key", "Return");
  await sleep(2500);
}

await setUp();
await page.send("Performance.enable");
// --cost: the document's thread alone, without this script's frame sampler
// (whose reads are a part of what it would count): the thread's numbers and
// Event Timing, no frames.
await page.evaluate(sampler(!argv.cost));
await sleep(1000);

const settledWithin = 1500;
/**
 * Runs `act` (the input) and reads the frames after it: first change,
 * last change within `settledWithin`, the worst frame gap until then, and
 * the document's Event Timing of it.
 */
async function measure(act) {
  await sleep(150);
  const before = await metrics();
  const down = now();
  await act();
  await sleep(settledWithin + 300);
  const after = await metrics();
  // The document's thread over the move and the settling after it: its
  // tasks, scripts, style and layout (CDP's counters, no tracing's cost).
  const thread = {};
  for (const [k, name] of [
    ["TaskDuration", "task"],
    ["ScriptDuration", "script"],
    ["RecalcStyleDuration", "style"],
    ["LayoutDuration", "layout"],
  ])
    thread[name] = (after[k] - before[k]) * 1000;
  thread.styles = after.RecalcStyleCount - before.RecalcStyleCount;
  thread.layouts = after.LayoutCount - before.LayoutCount;
  const seen = await page.evaluate(`(() => {
    const down = ${String(down)};
    const f = window.__nav.frames;
    const i0 = f.findLastIndex((one) => one.at <= down);
    if (i0 < 0) return null;
    let first, last = f[i0].at, worst = 0;
    for (let i = i0 + 1; i < f.length && f[i].at <= down + ${String(settledWithin)}; i++) {
      if (f[i].look !== f[i - 1].look) { first ??= f[i].at; last = f[i].at; }
    }
    for (let i = i0 + 1; i < f.length && f[i - 1].at <= last; i++) worst = Math.max(worst, f[i].at - Math.max(f[i - 1].at, down));
    const ev = window.__nav.events.filter((e) => e.at >= down - 5 && e.at <= down + 1000).sort((a, b) => b.duration - a.duration)[0];
    return { first: first === undefined ? null : first - down, settled: first === undefined ? null : last - down, worst, event: ev ?? null };
  })()`);
  return seen === null ? null : { ...seen, thread };
}
async function metrics() {
  return Object.fromEntries(
    (await page.send("Performance.getMetrics")).metrics.map((m) => [
      m.name,
      m.value,
    ]),
  );
}

/** The centre of the first element on screen that `selector` and `filter` find. */
async function centre(selector, filter = "true") {
  const at = await page.evaluate(
    `(() => { const e = [...document.querySelectorAll(${JSON.stringify(selector)})].find((el) => el.getClientRects().length > 0 && (${filter})); if (!e) return null; const b = e.getBoundingClientRect(); return [Math.round(b.left + b.width / 2), Math.round(b.top + b.height / 2)]; })()`,
  );
  if (at === null) throw new Error(`nothing on screen for ${selector}`);
  return at;
}
const click = ([cx, cy]) =>
  x("mousemove", String(cx), String(cy), "click", "1");
const workspaceRow = (name) =>
  centre(
    ".sidebar-context-button",
    `el.textContent.trim() === ${JSON.stringify(name)}`,
  );
/** `Cmd+Q` then `key`: timed from `key`, as the prefix is only a prefix. */
const chord = async (key) => {
  x("key", "super+q");
  await sleep(100);
  return measure(() => x("key", "--delay", "0", key));
};

/** A guest's link, in the window's coordinates. */
async function guestLink(id) {
  // The page shown is the site's page that is visible (a tab's view, laid
  // to the shown slot); the slot is where it is in the window.
  const guest = await shownGuest();
  const slot = await page.evaluate(
    `(() => { const w = [...document.querySelectorAll(".browser-page-slot")].find((v) => v.closest("[data-hidden]") === null); if (!w) return null; const b = w.getBoundingClientRect(); return [b.left, b.top]; })()`,
  );
  if (guest === undefined || slot === null)
    throw new Error("no browser page on screen");
  const at = await inGuest(
    guest,
    `(() => { const b = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect(); return [b.left + 10, b.top + b.height / 2]; })()`,
  );
  return [Math.round(slot[0] + at[0]), Math.round(slot[1] + at[1])];
}

// In each of the site's pages: the frames it draws (only while it is shown:
// a page not shown draws none), so a page coming on screen is timed by its
// own first frame, not by the document's.
const GUEST_FRAMES = `(() => { if (window.__frames) return true; const f = (window.__frames = []); const loop = () => requestAnimationFrame((t) => { f.push(performance.timeOrigin + t); if (f.length > 600) f.splice(0, 300); loop(); }); loop(); return true; })()`;
const siteGuests = async () =>
  (await targets()).filter(
    (t) => t.type === "page" && t.url.startsWith(siteUrl),
  );
async function inGuest(target, expression) {
  const session = await cdp(target.webSocketDebuggerUrl);
  try {
    return await session.evaluate(expression);
  } finally {
    session.close();
  }
}
async function watchGuests() {
  for (const guest of await siteGuests())
    await inGuest(guest, GUEST_FRAMES).catch(() => undefined);
}
/** The site's page shown now: the one its own document says is visible. */
async function shownGuest() {
  for (const guest of await siteGuests())
    if (
      (await inGuest(guest, "document.visibilityState").catch(
        () => "hidden",
      )) === "visible"
    )
      return guest;
  return undefined;
}
/** The shown browser page's address. */
const shownUrl = async () => (await shownGuest())?.url ?? null;
/** The first frame the page at `url` drew after `down`, in ms after it. */
async function guestFrame(url, down) {
  const guest = (await siteGuests()).find((t) => t.url === url);
  if (guest === undefined) return null;
  const at = await inGuest(
    guest,
    `(window.__frames ?? []).find((t) => t > ${String(down)}) ?? null`,
  );
  return at === null ? null : at - down;
}
/**
 * A page loaded in place after `down`: when its request went, its answer
 * came and it first painted, in ms after `down` (Navigation and Paint
 * Timing of the guest).
 */
async function guestLoad(url, down) {
  const guest = (await siteGuests()).find((t) => t.url === url);
  if (guest === undefined) return null;
  return inGuest(
    guest,
    `(() => { const n = performance.getEntriesByType("navigation")[0]; const p = performance.getEntriesByName("first-paint")[0]; const at = (v) => v === undefined ? null : performance.timeOrigin + v - ${String(down)}; return { start: at(0), fetch: at(n?.fetchStart), response: at(n?.responseEnd), paint: at(p?.startTime) }; })()`,
  );
}
/** Runs a move that brings the page at `url` (or the one shown after it) on screen. */
async function reveal(act, url) {
  await watchGuests();
  let down;
  const seen = await measure(() => {
    down = now();
    return act();
  });
  const shown = url ?? (await shownUrl());
  return {
    ...seen,
    page: shown === null ? null : await guestFrame(shown, down),
  };
}

const results = {};
const record = (what, value) => {
  (results[what] ??= []).push(value);
};

let tracing;
if (argv.trace) {
  const version = await (await fetch(`${base}/json/version`)).json();
  tracing = await cdp(version.webSocketDebuggerUrl);
  await tracing.send("Tracing.start", {
    transferMode: "ReturnAsStream",
    traceConfig: {
      includedCategories: [
        "devtools.timeline",
        "disabled-by-default-devtools.timeline",
        "disabled-by-default-devtools.timeline.frame",
        "disabled-by-default-devtools.timeline.stack",
        "v8.execute",
        "disabled-by-default-v8.cpu_profiler",
        "blink.user_timing",
        "toplevel",
        "latencyInfo",
        "input",
        "ipc",
      ],
    },
  });
}
let profiler;
if (argv["main-profile"]) {
  const seconds = Math.min(120, Math.ceil(Number(argv.rounds) * 12));
  profiler = new Promise((ok) => {
    const child = spawn(
      state.cliPath,
      ["--tell", "debug", "cpu-profile", String(seconds)],
      {
        cwd: state.paths.home,
        env: { ...state.env, DEVHUB_ORIGIN: "local\tscratch\tnone" },
      },
    );
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("exit", () => ok(out.trim()));
  });
}

const renders = async (what, act) => {
  if (!argv.renders) return act();
  await page.evaluate(
    "(() => { window.__renders.commits = 0; window.__renders.byName = {}; window.__renders.props = {}; })()",
  );
  const r = await act();
  const counts = await page.evaluate("window.__renders");
  const total = Object.values(counts.byName).reduce((a, b) => a + b, 0);
  const top = Object.entries(counts.byName)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12);
  const props = Object.entries(counts.props)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8);
  record(`${what} renders`, { commits: counts.commits, total, top, props });
  return r;
};

// The window at rest on alpha (two quiet terminals): what the document's
// thread does when the person does nothing, over 10 s (CDP's own counters).
click(await workspaceRow("alpha"));
await sleep(2000);
const metric = metrics;
if (argv.renders)
  await page.evaluate(
    "(() => { window.__renders.commits = 0; window.__renders.byName = {}; window.__renders.props = {}; })()",
  );
const before = await metric();
await sleep(10_000);
const after = await metric();
if (argv.renders) {
  const counts = await page.evaluate("window.__renders");
  const top = Object.entries(counts.byName)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12);
  console.log(
    `at rest, 10 s: ${String(counts.commits)} commits, ${JSON.stringify(top)}`,
  );
  console.log(
    `  props that changed: ${JSON.stringify(
      Object.entries(counts.props)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 12),
    )}`,
  );
}
const rest = {};
for (const k of [
  "TaskDuration",
  "ScriptDuration",
  "RecalcStyleDuration",
  "LayoutDuration",
])
  rest[k] = `${String(Math.round(((after[k] - before[k]) / 10) * 1000) / 10)}%`;
rest.Nodes = after.Nodes;
rest.JSHeapUsedMB = Math.round(after.JSHeapUsedSize / 1e6);
console.log(`at rest, document thread: ${JSON.stringify(rest)}`);
// Where the document's elements are: by region kind, the regions shown and
// those kept hidden apart (what is kept for Workspaces off screen,
// `docs/window-and-pages.md`, "Pages of Workspaces not shown recently").
console.log(
  `at rest, elements by region: ${JSON.stringify(
    await page.evaluate(`(() => {
      const out = { all: document.getElementsByTagName("*").length };
      for (const region of document.querySelectorAll(".region")) {
        const key = (region.dataset.region ?? "?") + (region.hasAttribute("data-hidden") ? " hidden" : "");
        const n = region.getElementsByTagName("*").length + 1;
        out[key] = (out[key] ?? 0) + n;
        out[key + " count"] = (out[key + " count"] ?? 0) + 1;
      }
      return out;
    })()`),
  )}`,
);

const order = ["alpha", "beta", "gamma", "delta", "alpha"];
for (let round = 0; round < Number(argv.rounds); round += 1) {
  // Workspaces from the Sidebar.
  for (let i = 1; i < order.length; i += 1) {
    const to = order[i];
    const row = await workspaceRow(to);
    record(
      `workspace ${order[i - 1]}→${to}`,
      await renders(`workspace →${to}`, () => reveal(() => click(row))),
    );
  }
  // The pane keys in delta (its one terminal has the keys).
  click(await workspaceRow("delta"));
  await sleep(600);
  record("split (Cmd+Q V)", await renders("split", () => chord("shift+v")));
  record("close pane (Cmd+Q X)", await chord("x"));
  await sleep(500);
  record("new tab (Cmd+Q C)", await chord("shift+c"));
  record("close tab (Cmd+Q X)", await chord("x"));
  await sleep(500);
  record("picker (Cmd+Q G)", await renders("picker", () => chord("g")));
  record("picker Esc", await measure(() => x("key", "Escape")));
  record("command line (Cmd+Q :)", await chord("colon"));
  record("command line Esc", await measure(() => x("key", "Escape")));
  // The browser in beta.
  click(await workspaceRow("beta"));
  await sleep(800);
  const newTab = await guestLink("newtab");
  record(
    "browser: link → new tab",
    await renders("browser new tab", () => measure(() => click(newTab))),
  );
  await sleep(800);
  // The web tabs of the pane: the first (the page the link was on) and back.
  const webTab = (title) =>
    centre(
      ".region[data-of='browser'] [data-tab]",
      `el.textContent.includes(${JSON.stringify(title)})`,
    );
  const firstUrl = `${siteUrl}/page0.html`;
  const opened = `${siteUrl}/page1.html`;
  record(
    "browser: web tab → other",
    await reveal(async () => click(await webTab("Page 0")), firstUrl),
  );
  await sleep(500);
  record(
    "browser: web tab → back",
    await reveal(async () => click(await webTab("Page 1")), opened),
  );
  await sleep(500);
  record(
    "browser: close tab (Ctrl+W)",
    await measure(() => x("key", "ctrl+w")),
  );
  await sleep(800);
  const same = await guestLink("same");
  let clicked;
  const sameTab = await measure(() => {
    clicked = now();
    click(same);
  });
  record("browser: link, same tab", {
    ...sameTab,
    load: await guestLoad(opened, clicked),
  });
  await sleep(500);
  const back = await centre(
    "button[aria-label]",
    `/戻る|Back/u.test(el.getAttribute("aria-label")) && el.closest(".region[data-region='page']") !== null && !el.disabled`,
  );
  record("browser: Back", await measure(() => click(back)));
  await sleep(500);
}

// With --extra: to a Workspace not shown recently, whose pages were
// discarded and are made again (`main/shell/livePages.ts`), from alpha,
// each extra once (the laps above keep alpha … delta live).
for (let i = 0; i < Math.min(Number(argv.extra), 4); i += 1) {
  click(await workspaceRow("alpha"));
  await sleep(800);
  const row = await workspaceRow(`extra${String(i)}`);
  record(
    "workspace alpha→extra (not shown recently)",
    await reveal(() => click(row)),
  );
  await sleep(500);
}

if (tracing !== undefined) {
  const done = new Promise((ok) => tracing.on("Tracing.tracingComplete", ok));
  await tracing.send("Tracing.end");
  const { stream } = await done;
  const parts = [];
  for (;;) {
    const chunk = await tracing.send("IO.read", {
      handle: stream,
      size: 1 << 22,
    });
    parts.push(
      chunk.base64Encoded
        ? Buffer.from(chunk.data, "base64").toString()
        : chunk.data,
    );
    if (chunk.eof) break;
  }
  writeFileSync(argv.trace, parts.join(""));
  tracing.close();
  console.log(`trace: ${String(argv.trace)}`);
}
if (profiler !== undefined) console.log(`main profile: ${await profiler}`);

const median = (values) => {
  const sorted = values
    .filter((v) => v !== null && v !== undefined)
    .sort((a, b) => a - b);
  return sorted.length === 0 ? null : sorted[Math.floor(sorted.length / 2)];
};
const r = (v) => (v === null ? "-" : String(Math.round(v)));
const summary = {};
for (const [what, runs] of Object.entries(results)) {
  if (what.endsWith(" renders")) {
    summary[what] = runs.at(-1);
    console.log(`${what}: ${JSON.stringify(runs.at(-1))}`);
    continue;
  }
  const s = {
    n: runs.length,
    first: median(runs.map((v) => v?.first)),
    settled: median(runs.map((v) => v?.settled)),
    worstFrame: median(runs.map((v) => v?.worst)),
    worstFrameMax: Math.max(...runs.map((v) => v?.worst ?? 0)),
    event: median(runs.map((v) => v?.event?.duration)),
    handlers: median(runs.map((v) => v?.event?.handlers)),
    task: median(runs.map((v) => v?.thread.task)),
    script: median(runs.map((v) => v?.thread.script)),
    style: median(runs.map((v) => v?.thread.style)),
    layout: median(runs.map((v) => v?.thread.layout)),
    layouts: median(runs.map((v) => v?.thread.layouts)),
    page: median(runs.map((v) => v?.page)),
    fetch: median(runs.map((v) => v?.load?.fetch)),
    response: median(runs.map((v) => v?.load?.response)),
    paint: median(runs.map((v) => v?.load?.paint)),
  };
  summary[what] = s;
  console.log(
    `${what.padEnd(32)} first ${r(s.first).padStart(5)}  settled ${r(s.settled).padStart(5)}  worst frame ${r(s.worstFrame).padStart(4)} (max ${r(s.worstFrameMax)})  event ${r(s.event).padStart(4)} (handlers ${r(s.handlers)})  thread ${r(s.task)} = js ${r(s.script)} + style ${r(s.style)} + layout ${r(s.layout)} (${r(s.layouts)} layouts)${s.page === null ? "" : `  page's first frame ${r(s.page)}`}${s.paint === null ? "" : `  load: fetch ${r(s.fetch)} response ${r(s.response)} paint ${r(s.paint)}`}`,
  );
}
console.log(`load: ${readFileSync("/proc/loadavg", "utf8").trim()}`);
if (argv.json)
  writeFileSync(argv.json, JSON.stringify({ summary, results }, null, 1));
page.close();
site.close();
process.exit(0);
