/**
 * The window's drag band stays the window's handle whatever its regions
 * hold: with every region's list scrolled, so that rows the region clips lie
 * over the band above it, the region Electron hit-tests a press against is
 * still the whole title bar (less its controls) with `shown`, and the band
 * over the Sidebar's column with `hidden`.
 *
 * Read off Electron itself, not off the DOM: a frameless window (so Electron
 * applies the page's drag regions, as it does to DevHub's `hiddenInset`
 * window on macOS) and Electron's own debugging aid,
 * `ELECTRON_DEBUG_DRAGGABLE_REGIONS`, which logs the hit-test region it
 * computed from what the renderer sent, after every change
 * ("N rect(s), bounds x,y wxh"). `run-under-electron.sh` sets it, with the
 * log in `ELECTRON_LOG_FILE`.
 *
 * Electron 44 counts a descendant's unclipped box where an `overflow` clips
 * it (electron/electron#55476), and `-webkit-app-region` is inherited: when a
 * region said `no-drag` on itself, every row of a scrolled list said it too,
 * over the title bar, and the window could not be moved by its bar (seen
 * after moving the window to another display, which lays the page out
 * again). This fails on that build.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { app, BrowserWindow } = require("electron");

const PAGE = fileURLToPath(
  new URL("../../out/test-title-bar/drag-page.html", import.meta.url),
);
const LOG = process.env.ELECTRON_LOG_FILE;
const BAND = 32;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Every hit-test region Electron logged, in order. */
function updates() {
  const text = readFileSync(LOG, "utf8");
  return [
    ...text.matchAll(
      /\[draggable-regions\] webContents \d+: update #(\d+).*?: (\d+) rect\(s\), bounds (\S+ \S+)/gu,
    ),
  ].map((m) => ({ update: Number(m[1]), rects: Number(m[2]), bounds: m[3] }));
}

async function settled(window) {
  await window.webContents.executeJavaScript(
    `new Promise((resolve) => { const wait = () => document.body.dataset.ready ? setTimeout(resolve, 300) : setTimeout(wait, 20); wait(); })`,
  );
  await sleep(500);
}

/** A name far longer than the bar: cut with an ellipsis in its room. */
const CUT = `Running: ${"pnpm exec vitest run --reporter=verbose ".repeat(12)}— devhub — DevHub`;

/** The band's region with every list at its top, and again scrolled. */
async function check(window, chrome, title) {
  window.setContentSize(1000, 600);
  await window.loadFile(PAGE, {
    query: title === undefined ? { chrome } : { chrome, title },
  });
  await settled(window);
  const sidebar = await window.webContents.executeJavaScript(
    `document.querySelector('.region[data-region="sidebar"]').getBoundingClientRect().width`,
  );
  const expected = (width) =>
    chrome === "shown" ? `0,0 ${width}x${BAND}` : `0,0 ${sidebar}x${BAND}`;
  const before = updates().at(-1);
  assert.ok(before, `${chrome}: Electron logged no drag region`);
  assert.equal(
    before.bounds,
    expected(1000),
    `${chrome}: the band's region with nothing scrolled`,
  );

  // Every list to its end: its first rows now lie, clipped, over the band.
  await window.webContents.executeJavaScript(
    `document.querySelectorAll('.drag-list').forEach((l) => { l.scrollTop = l.scrollHeight; }); 1`,
  );
  await sleep(300);
  // And the page laid out again, as a move to another display does, so the
  // renderer sends its regions again in the scrolled state.
  window.setContentSize(1040, 600);
  await settled(window);
  const after = updates().at(-1);
  assert.ok(
    after.update > before.update,
    `${chrome}: the renderer sent no regions after the relayout`,
  );
  assert.equal(
    after.bounds,
    expected(1040),
    `${chrome}: a scrolled region's rows took the band (region ${after.rects} rect(s), bounds ${after.bounds})`,
  );
  assert.equal(
    after.rects,
    before.rects,
    `${chrome}: the band's region changed shape when the lists scrolled`,
  );
  console.log(
    `ok - ${chrome}${title === undefined ? "" : ", a cut title"}: the band is the window's handle with every region scrolled (${after.bounds})`,
  );
  return before;
}

/**
 * A cut title leaves the band as it is with a whole one: the name between the
 * controls is the handle's, cut or not (a name that took the pointer for a
 * tooltip once it was cut said `no-drag` over the whole room between the
 * buttons, and the window could not be moved by its title).
 */
async function checkCut(window, whole) {
  const cut = await check(window, "shown", CUT);
  const name = await window.webContents.executeJavaScript(
    `(() => { const h = document.querySelector(".title-bar-name-head"); return h !== null && h.scrollWidth > h.clientWidth; })()`,
  );
  assert.ok(name, "the long title is not cut");
  assert.equal(
    cut.rects,
    whole.rects,
    `a cut title changed the band's region (${cut.rects} rect(s), a whole one ${whole.rects})`,
  );
  assert.equal(cut.bounds, whole.bounds);
  console.log(
    `ok - a cut title leaves the band the window's handle (${cut.rects} rect(s), as a whole one)`,
  );
}

async function main() {
  assert.ok(
    LOG,
    "ELECTRON_LOG_FILE is not set (run-under-electron.sh sets it)",
  );
  assert.ok(
    process.env.ELECTRON_DEBUG_DRAGGABLE_REGIONS,
    "ELECTRON_DEBUG_DRAGGABLE_REGIONS is not set (run-under-electron.sh sets it)",
  );
  const window = new BrowserWindow({
    width: 1000,
    height: 600,
    frame: false,
    show: true,
    useContentSize: true,
  });
  let failed = false;
  try {
    const whole = await check(window, "shown");
    await checkCut(window, whole);
    await check(window, "hidden");
  } catch (error) {
    failed = true;
    console.error(error);
  } finally {
    app.exit(failed ? 1 : 0);
  }
}

void app.whenReady().then(main);
