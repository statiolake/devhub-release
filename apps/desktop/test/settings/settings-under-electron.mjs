/**
 * The Settings window's text lines up: on every screen, every label and the
 * first line of its value share one baseline within half a pixel, and so do
 * text and smaller text beside it in one control (`baselines.mjs` says how
 * each is measured). The control: with the rows as they were before
 * (`align-items: start` and the label nudged down by hand) the same
 * measurement finds them apart, so it does measure what it claims to.
 */

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { MEASURE_BASELINES } from "./baselines.mjs";

const require = createRequire(import.meta.url);
const { app, BrowserWindow } = require("electron");

const PAGE = fileURLToPath(
  new URL("../../out/test-settings/page.html", import.meta.url),
);
const SECTIONS = [
  "General",
  "Workspaces",
  "Agents",
  "Actions",
  "Keyboard",
  "Terminal",
  "Trust",
  "Advanced",
];
const TOLERANCE = 0.5;
const BEFORE = `.sf-row { align-items: start !important; }
.sf-label { padding-top: 3px; align-self: auto !important; }
.sf-value, .sf-check, .sf-line { align-items: center !important; }`;

async function measured(window, section, css) {
  await window.loadFile(PAGE, { query: { section } });
  await window.webContents.executeJavaScript(
    `new Promise((resolve) => { const wait = () => document.body.dataset.ready ? setTimeout(resolve, 300) : setTimeout(wait, 20); wait(); })`,
  );
  if (css !== undefined) await window.webContents.insertCSS(css);
  return window.webContents.executeJavaScript(MEASURE_BASELINES);
}

async function main() {
  const window = new BrowserWindow({
    width: 960,
    height: 1600,
    show: true,
    useContentSize: true,
  });
  let failed = false;
  try {
    let pairs = 0;
    const apart = [];
    for (const section of SECTIONS) {
      for (const pair of await measured(window, section)) {
        pairs += 1;
        if (Math.abs(pair.delta) > TOLERANCE)
          apart.push(
            `${section}: “${pair.label}” and ${pair.value}: ${pair.delta}px`,
          );
      }
    }
    assert.ok(pairs > 100, `only ${pairs} label and value pairs were found`);
    assert.deepEqual(apart, [], "text that should share a baseline does not");
    console.log(
      `ok - ${pairs} pairs share their baseline within ${TOLERANCE}px`,
    );

    const before = await measured(window, "Terminal", BEFORE);
    assert.ok(
      before.some((pair) => Math.abs(pair.delta) > TOLERANCE),
      "the measurement did not find the rows as they were before apart",
    );
    console.log("ok - the rows as they were before are found apart");
  } catch (error) {
    failed = true;
    console.error(error);
  } finally {
    app.exit(failed ? 1 : 0);
  }
}

app.commandLine.appendSwitch("force-device-scale-factor", "2");
// Not a top-level await: Electron fires `ready` only once the main module
// has been evaluated.
void app.whenReady().then(main);
