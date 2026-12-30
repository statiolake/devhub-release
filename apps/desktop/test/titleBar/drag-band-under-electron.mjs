/**
 * With every region's list scrolled, rows the region clips lie over the drag
 * band above it, and the band must stay the window's handle
 * (`shell/window/Region.tsx` says what Electron does with them).
 *
 * Read off Electron, not off the DOM: `ELECTRON_DEBUG_DRAGGABLE_REGIONS` (set
 * by `run-under-electron.sh`, with the log in `ELECTRON_LOG_FILE`) logs the
 * hit-test region it computed from what the renderer sent, after every change
 * ("N rect(s), bounds x,y wxh"). The window is frameless, so that Electron
 * applies the page's drag regions, as it does to DevHub's `hiddenInset` window
 * on macOS.
 */

import { runMain } from "../harness/suite.mjs";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { loadPage } from "../harness/page.mjs";

const require = createRequire(import.meta.url);
const { BrowserWindow } = require("electron");

const PAGE = fileURLToPath(
  new URL("../../out/test-title-bar/drag-page.html", import.meta.url),
);
const LOG = process.env.ELECTRON_LOG_FILE;
const BAND = 32;

function updates() {
  const text = readFileSync(LOG, "utf8");
  return [
    ...text.matchAll(
      /\[draggable-regions\] webContents \d+: update #(\d+).*?: (\d+) rect\(s\), bounds (\S+ \S+)/gu,
    ),
  ].map((m) => ({ update: Number(m[1]), rects: Number(m[2]), bounds: m[3] }));
}

const SETTLE_MS = 800;

const CUT = `Running: ${"pnpm exec vitest run --reporter=verbose ".repeat(12)}— devhub — DevHub`;

async function check(window, chrome, title) {
  window.setContentSize(1000, 600);
  await loadPage(
    window,
    PAGE,
    { query: title === undefined ? { chrome } : { chrome, title } },
    SETTLE_MS,
  );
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

  await window.webContents.executeJavaScript(
    `document.querySelectorAll('.drag-list').forEach((l) => { l.scrollTop = l.scrollHeight; }); 1`,
  );
  await sleep(300);
  // Laid out again, as a move to another display does, so the renderer sends
  // its regions again in the scrolled state.
  window.setContentSize(1040, 600);
  await sleep(SETTLE_MS);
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
 * A cut name has a tooltip, and must not say `no-drag` for it: it would say so
 * over the whole room between the buttons, and the window could not be moved by
 * its title.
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
  const whole = await check(window, "shown");
  await checkCut(window, whole);
  await check(window, "hidden");
}

runMain(main);
