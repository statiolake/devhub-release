/**
 * The Settings window's rows are the row the design language states, on
 * every screen (`rows.mjs` says the rules and how each is measured): a
 * setting is a line with its name at the line's start, a sentence under the
 * name at `--text-small`, and its control at the line's end on the name's
 * centre line (what is said there, not a control, has its first line on the
 * name's), taking at most two thirds of the line; a field of many lines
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
import { loadPage } from "../harness/page.mjs";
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
  "Secrets",
  "Trust",
  "Advanced",
];
const TOLERANCE = 0.5;
const BEFORE = `.sf-row { align-items: start !important; border-top: 0 !important; }
.sf-row:has(> .sf-value .sf-fact) { align-items: center !important; }
.sf-value { max-width: none !important; flex: 1 !important; justify-content: flex-start !important; }
.sf-row:has(> .sf-value textarea) { flex-direction: row !important; }
.sf-name { flex: none !important; }
.sf-help { font-size: inherit !important; }`;
const BEFORE_RULES = [
  "the control takes at most two thirds of the line",
  "the name and the control share one centre line",
  "what is said has its first line on the name's baseline",
  "what the control holds ends at the line's end",
  "a hairline parts the line from the one above",
  "a field of many lines starts at the line's start",
  "the sentence is at --text-small",
];

async function measured(window, section, css) {
  await loadPage(window, PAGE, { query: { section } }, 300);
  if (css !== undefined) await window.webContents.insertCSS(css);
  return window.webContents.executeJavaScript(MEASURE_ROWS);
}

const off = (facts) => facts.filter((fact) => Math.abs(fact.off) > TOLERANCE);

/**
 * A file changed outside is said while a field is typed in: in a row of its
 * own under the page, at every width. The field stays where it is, but for
 * one the row takes the place of, which stays in sight; and it is where it
 * was once the notice has gone, scrolled to the end or not.
 */
const PENDING = {
  pending: {
    revision: "outside",
    lines: Array.from({ length: 6 }, (_, at) => `editor.option_${at}: 1 → 2`),
  },
};
const FACTS = `(() => {
  const box = (of) => { const { top, bottom, left, right } = of.getBoundingClientRect(); return { top, bottom, left, right }; };
  const row = document.querySelector(".page-notices-here");
  return {
    field: box(document.activeElement),
    page: box(document.querySelector(".settings-body")),
    window: { bottom: innerHeight, right: innerWidth },
    row: row && box(row),
    buttons: row === null ? [] : [...row.querySelectorAll("button")].map(box),
  };
})()`;

async function noticesCoverNothing(window) {
  const run = (script) => window.webContents.executeJavaScript(script);
  const settled = () =>
    run(
      "new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))",
    );
  for (const width of [480, 640, 960])
    for (const [which, scrolled] of [
      ["first", 0],
      ["last", 100_000],
    ]) {
      window.setContentSize(width, 640);
      await loadPage(window, PAGE, { query: { section: "Editor" } }, 300);
      await run(`(() => {
        const list = document.querySelector(".sf-form");
        list.scrollTop = ${scrolled};
        const seen = list.getBoundingClientRect();
        const fields = [...list.querySelectorAll("input, textarea, select, button")].filter((one) => {
          const at = one.getBoundingClientRect();
          return at.height > 0 && at.top >= seen.top && at.bottom <= seen.bottom;
        });
        fields.at(${which === "first" ? 0 : -1}).focus({ preventScroll: true });
      })()`);
      await settled();
      const at = `${width} wide, the ${which} field in sight`;
      const before = await run(FACTS);
      await run(`tellSettings(${JSON.stringify(PENDING)})`);
      await settled();
      const said = await run(FACTS);
      assert.ok(said.row, `${at}: no notice is drawn`);
      assert.ok(
        said.row.top >= said.page.bottom,
        `${at}: the row is over the page`,
      );
      assert.ok(said.row.bottom <= said.window.bottom, `${at}: the row is cut`);
      assert.ok(
        said.field.bottom <= said.page.bottom + TOLERANCE,
        `${at}: the field is out of sight`,
      );
      if (which === "first")
        assert.deepEqual(said.field, before.field, `${at}: the field moved`);
      assert.ok(said.buttons.length > 0);
      for (const button of said.buttons)
        assert.ok(
          button.left >= 0 && button.right <= said.window.right,
          `${at}: a button is out of the window`,
        );
      await run(`tellSettings({ pending: undefined })`);
      await settled();
      const gone = await run(FACTS);
      assert.equal(gone.row, null, `${at}: the notice stayed`);
      assert.ok(
        Math.abs(gone.field.top - said.field.top) <= TOLERANCE,
        `${at}: the field moved by ${gone.field.top - said.field.top}px as the notice went`,
      );
    }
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
    await noticesCoverNothing(window);
    console.log(
      "ok - a notice covers and moves nothing, at each width, as it comes and goes",
    );
    window.setContentSize(960, 1600);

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
