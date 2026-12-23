/**
 * The title bar's name stays out of the controls: a title as long as a very
 * long running command, in windows from narrow to wide, is cut with an
 * ellipsis, in the middle of the window, between the traffic lights and the Sidebar, Back and
 * Forward buttons on one side and the Keep awake and notifications buttons on the
 * other — and never reaches any of them. A short title is whole, and a cut one
 * never takes the pointer (the band stays the window's handle). The control: with the name placed as
 * it was before (absolutely, inset from the Sidebar button only) the same
 * measurement finds it under Back and Forward, so it does measure what it
 * claims to.
 */

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { loadPage } from "../harness/page.mjs";

const require = createRequire(import.meta.url);
const { app, BrowserWindow } = require("electron");

const PAGE = fileURLToPath(
  new URL("../../out/test-title-bar/page.html", import.meta.url),
);
const LIGHTS = 76;
const WIDTHS = [420, 600, 800, 1000, 1400, 2000];
const SUFFIX = " — payments — DevHub";
const COMMAND = `Running: ${"pnpm exec vitest run --reporter=verbose ".repeat(12)}${SUFFIX}`;
// How the name was placed before: out of the flow, inset from the Sidebar
// button alone, so Back and Forward were under it.
const BEFORE = `.title-bar-name { position: absolute; flex: none;
  right: calc(76px + 8px + 22px + 12px); left: calc(76px + 8px + 22px + 12px); }
  .title-bar-trailing { grid-column: 3; }`;

/** Where each part of the bar is, and what the name shows. */
const MEASURE = `(() => {
  const box = (selector) => {
    const element = document.querySelector(selector);
    const r = element.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
  };
  const name = document.querySelector(".title-bar-name");
  const head = name.querySelector(".title-bar-name-head");
  const tail = name.querySelector(".title-bar-name-tail");
  // The ink: the text's own box, not the element's, which may hold padding.
  const range = document.createRange();
  range.selectNodeContents(name);
  const text = range.getBoundingClientRect();
  const buttons = [...document.querySelectorAll(".title-bar-button")].map((b) => {
    const r = b.getBoundingClientRect();
    return { label: b.getAttribute("aria-label"), left: r.left, right: r.right };
  });
  const keys = document.querySelector(".chord-keys");
  if (keys !== null) {
    const r = keys.getBoundingClientRect();
    buttons.push({ label: keys.textContent, left: r.left, right: r.right, cut: keys.scrollWidth > keys.clientWidth });
  }
  return {
    bar: box(".title-bar"),
    name: box(".title-bar-name"),
    // What is drawn of the text: clipped to the element's box.
    ink: {
      left: Math.max(text.left, name.getBoundingClientRect().left),
      right: Math.min(text.right, name.getBoundingClientRect().right),
    },
    buttons,
    // The command part is what gives way; the suffix after it never does.
    cut: head ? head.scrollWidth > head.clientWidth : name.scrollWidth > name.clientWidth,
    tail: tail && {
      headWidth: head ? head.getBoundingClientRect().width : 0,
      whole: tail.scrollWidth <= tail.clientWidth,
      text: tail.textContent,
      rects: [
        name.getBoundingClientRect().left,
        name.getBoundingClientRect().right,
        tail.getBoundingClientRect().left,
        tail.getBoundingClientRect().right,
        head ? head.getBoundingClientRect().width : -1,
      ],
      inside:
        tail.getBoundingClientRect().left >= name.getBoundingClientRect().left &&
        tail.getBoundingClientRect().right <= name.getBoundingClientRect().right + 0.5,
    },
    tooltip: name.getAttribute("title"),
    pointer: getComputedStyle(name).pointerEvents,
    ellipsis: getComputedStyle(head ?? name).textOverflow,
    scroll: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  };
})()`;

async function measured(window, width, title, css, awake = "1", keys) {
  window.setContentSize(width, 200);
  await loadPage(
    window,
    PAGE,
    { query: { title, awake, ...(keys === undefined ? {} : { keys }) } },
    100,
  );
  if (css !== undefined) await window.webContents.insertCSS(css);
  return window.webContents.executeJavaScript(MEASURE);
}

/** The name is in the middle of the bar, whatever stands beside it. */
function centred(m, what) {
  const off = (m.name.left + m.name.right) / 2 - (m.bar.left + m.bar.right) / 2;
  assert.ok(Math.abs(off) <= 0.5, `${what}: the name is ${off}px off centre`);
}

/** The controls the name must keep clear of, with what is wrong if it does not. */
function overlaps(m, width) {
  const problems = [];
  if (m.ink.left < LIGHTS)
    problems.push(`${width}px: text starts at ${m.ink.left}, under the lights`);
  for (const b of m.buttons) {
    if (m.ink.right > b.left && m.ink.left < b.right)
      problems.push(
        `${width}px: text ${m.ink.left}–${m.ink.right} is under “${b.label}” ${b.left}–${b.right}`,
      );
  }
  if (m.ink.right > m.bar.right)
    problems.push(`${width}px: text runs past the window's edge`);
  return problems;
}

/** The Keep awake switch's box, its label's, and the ink of the wording shown. */
const MEASURE_AWAKE = `(() => {
  const button = document.querySelector(".title-bar-keep-awake");
  const sibling = document.querySelector(".title-bar-notifications");
  const label = button.querySelector(".title-bar-keep-awake-label");
  const shown = [...label.querySelectorAll("span")].find((s) => getComputedStyle(s).visibility !== "hidden") ?? label;
  const range = document.createRange();
  range.selectNodeContents(shown);
  return {
    button: button.getBoundingClientRect().width,
    height: button.getBoundingClientRect().height,
    siblingHeight: sibling.getBoundingClientRect().height,
    label: label.getBoundingClientRect().width,
    ink: range.getBoundingClientRect().width,
    text: shown.textContent,
    pressed: button.getAttribute("aria-pressed"),
  };
})()`;

async function main() {
  const window = new BrowserWindow({
    width: 1000,
    height: 200,
    show: true,
    useContentSize: true,
  });
  let failed = false;
  try {
    const problems = [];
    for (const width of WIDTHS) {
      const m = await measured(window, width, COMMAND);
      problems.push(...overlaps(m, width));
      assert.equal(m.scroll, 0, `${width}px: the page scrolls sideways`);
      assert.equal(
        m.ellipsis,
        "ellipsis",
        `${width}px: the command is not cut with an ellipsis`,
      );
      assert.ok(m.cut, `${width}px: the long title was not cut`);
      centred(m, `${width}px`);
      assert.equal(
        m.tail?.text,
        SUFFIX,
        `${width}px: the suffix is not its own part`,
      );
      // The command gives way first: while any of it shows, the suffix is whole.
      // (A bar too narrow even for the suffix cuts that, never past a control.)
      if (m.tail.headWidth > 0)
        assert.ok(m.tail.whole, `${width}px: the suffix is cut`);
      assert.ok(
        m.tail.inside,
        `${width}px: the suffix is outside the name ${JSON.stringify(m.tail.rects)}`,
      );
      // Cut or not, the name is the drag handle's: the whole of it is the
      // window's own title, never a tooltip that needs the pointer.
      assert.equal(m.tooltip, null, `${width}px: a cut name has a tooltip`);
      assert.equal(
        m.pointer,
        "none",
        `${width}px: a cut name takes the pointer`,
      );
      // Back and Forward are the buttons the name once ran under.
      assert.deepEqual(m.buttons.map((b) => b.label).slice(0, 3), [
        "サイドバーの表示切替",
        "戻る",
        "進む",
      ]);
    }
    assert.deepEqual(problems, [], "the title reaches a control");
    console.log(
      `ok - a long title keeps clear of the controls at ${WIDTHS.join(", ")}px`,
    );

    // The keys of a sequence under way stand after Forward: a long title is
    // cut for them, still centred. From the narrowest the window can be.
    for (const width of [720, 1000, 1400]) {
      const m = await measured(window, width, COMMAND, undefined, "1", "⌘Q");
      const [forward, waiting] = [m.buttons[2], m.buttons.at(-1)];
      assert.match(waiting.label, /…$/u);
      assert.ok(!waiting.cut, `${width}px: the keys that wait are cut`);
      assert.ok(
        waiting.left >= forward.right,
        `${width}px: they are over 進む`,
      );
      assert.deepEqual(overlaps(m, width), [], "the title reaches the keys");
      assert.equal(m.scroll, 0, `${width}px: the page scrolls sideways`);
      centred(m, `${width}px, keys waiting`);
    }
    console.log("ok - a long title keeps clear of the keys that wait");

    const short = await measured(window, 1000, "index.ts — devhub — DevHub");
    assert.equal(short.cut, false);
    centred(short, "a short title");
    assert.equal(short.pointer, "none");
    assert.deepEqual(overlaps(short, 1000), []);
    console.log(
      "ok - a short title is whole, and leaves the bar a drag handle",
    );

    // Keep awake takes the width of its wording, the same on and off.
    await measured(window, 1000, "t", undefined, "0");
    const offBox = await window.webContents.executeJavaScript(MEASURE_AWAKE);
    await measured(window, 1000, "t", undefined, "1");
    const onBox = await window.webContents.executeJavaScript(MEASURE_AWAKE);
    assert.equal(offBox.pressed, "false");
    assert.equal(onBox.pressed, "true");
    assert.equal(offBox.text, "Awake off");
    assert.equal(onBox.text, "Awake on");
    assert.equal(
      onBox.button,
      offBox.button,
      "the Keep awake button changes width between on and off",
    );
    assert.equal(onBox.label, offBox.label);
    // The label is as wide as the longer wording's ink, not a fixed room.
    assert.ok(
      offBox.label - offBox.ink <= 1,
      `the Keep awake label is ${offBox.label}px for ${offBox.ink}px of text`,
    );
    assert.equal(offBox.height, offBox.siblingHeight);
    console.log(
      `ok - Keep awake is ${offBox.button}px, the same on and off, as wide as its wording`,
    );

    const before = await measured(window, 1000, COMMAND, BEFORE);
    assert.ok(
      overlaps(before, 1000).length > 0,
      "the measurement did not find the name as it was before under a control",
    );
    console.log("ok - the name as it was before is found under a control");
  } catch (error) {
    failed = true;
    console.error(error);
  } finally {
    app.exit(failed ? 1 : 0);
  }
}

app.commandLine.appendSwitch("force-device-scale-factor", "2");
void app.whenReady().then(main);
