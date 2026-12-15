/**
 * The Settings window's rows are the row the design language states, on
 * every screen (`rows.mjs` says the rules and how each is measured): a
 * setting is a line with its name at the line's start, a sentence under the
 * name at `--text-small`, and its control at the line's end on the name's
 * centre line, taking at most two thirds of the line; a field of many lines
 * and a row with no name take the line whole; a soft hairline parts two
 * rows; text and smaller text beside it in one control share a baseline.
 * Each within half a pixel. The control: with the rows as they were before
 * (the control stretched from the line's top, uncapped and started beside
 * the name) the same measurement finds them off, so it does measure what it
 * claims to.
 */

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { MEASURE_ROWS } from "./rows.mjs";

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
  "Editor",
  "Extensions",
  "Trust",
  "Advanced",
];
const TOLERANCE = 0.5;
const BEFORE = `.sf-row { align-items: start !important; border-top: 0 !important; }
.sf-value { max-width: none !important; flex: 1 !important; justify-content: flex-start !important; }
.sf-row:has(> .sf-value textarea) { flex-direction: row !important; }
.sf-name { flex: none !important; }
.sf-help { font-size: inherit !important; }`;
const BEFORE_RULES = [
  "the control takes at most two thirds of the line",
  "the name and the control share one centre line",
  "what the control holds ends at the line's end",
  "a hairline parts the line from the one above",
  "a field of many lines starts at the line's start",
  "the sentence is at --text-small",
];

async function measured(window, section, css) {
  await window.loadFile(PAGE, { query: { section } });
  await window.webContents.executeJavaScript(
    `new Promise((resolve) => { const wait = () => document.body.dataset.ready ? setTimeout(resolve, 300) : setTimeout(wait, 20); wait(); })`,
  );
  if (css !== undefined) await window.webContents.insertCSS(css);
  return window.webContents.executeJavaScript(MEASURE_ROWS);
}

const off = (facts) => facts.filter((fact) => Math.abs(fact.off) > TOLERANCE);

async function main() {
  const window = new BrowserWindow({
    width: 960,
    height: 1600,
    show: true,
    useContentSize: true,
  });
  let failed = false;
  try {
    const seen = { lines: 0, whole: 0, nameless: 0, facts: 0 };
    const broken = [];
    for (const section of SECTIONS) {
      const page = await measured(window, section);
      seen.lines += page.lines;
      seen.whole += page.whole;
      seen.nameless += page.nameless;
      seen.facts += page.facts.length;
      for (const fact of off(page.facts))
        broken.push(`${section}: “${fact.row}”: ${fact.rule}: ${fact.off}px`);
    }
    assert.ok(
      seen.lines > 60,
      `only ${seen.lines} rows of a name and a control were found`,
    );
    assert.ok(seen.whole > 0, "no row with a field of many lines was found");
    assert.ok(seen.nameless > 0, "no row with no name was found");
    assert.deepEqual(broken, [], "rows that are not the stated row");
    console.log(
      `ok - ${seen.lines} lines, ${seen.whole} fields of many lines and ${seen.nameless} rows with no name keep ${seen.facts} facts of the stated row within ${TOLERANCE}px`,
    );

    const before = [];
    for (const section of SECTIONS)
      before.push(...off((await measured(window, section, BEFORE)).facts));
    for (const rule of BEFORE_RULES)
      assert.ok(
        before.some((fact) => fact.rule === rule),
        `the measurement did not find the rows as they were before off “${rule}”`,
      );
    console.log("ok - the rows as they were before are found off each rule");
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
