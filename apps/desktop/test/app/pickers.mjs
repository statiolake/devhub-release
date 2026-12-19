// One picker (`docs/native-picker.md`, "One list"): DevHub from this
// checkout on the harness profile (`test/harness/app.mjs`), keys typed as a
// person types them (X input through `xdotool`).
//
// The window's "Go to" (`<D-q>g`, `TabPicker`) and the Editor's files
// picker (`<D-e>`) are one component (`shell/components/shell/Picker.tsx`):
// the same bands and rows, drawn in the same fonts and colours, ranked by
// the same pipeline, answering the same keys — Ctrl-N / Ctrl-P move, Up from
// the top wraps to the last row, Ctrl-W deletes the word before the caret,
// Escape closes. Only where it is drawn differs: a sheet over the window,
// a panel over the Editor's windows.
//
//   scripts/with-xvfb.sh node test/app/pickers.mjs   (after the build)
//   PICKER_SHOTS=dir  also saves a screenshot of each picker there
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startApp } from "../harness/app.mjs";
import { makeProfile } from "../harness/profile.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const root = mkdtempSync(join(tmpdir(), "dh-pickers-"));
const paths = makeProfile(root);
const port = 9400 + Math.floor(Math.random() * 400);
const shots = process.env.PICKER_SHOTS;
const app = await startApp(paths, {
  port,
  logPath: join(root, "app.log"),
  size: [1200, 800],
});

const xdotool = (...args) =>
  execFileSync("xdotool", args, { env: process.env }).toString();
const type = (text) => xdotool("type", "--delay", "40", text);
const key = (...keys) => xdotool("key", "--delay", "60", ...keys);
/** The Editor's files picker in normal mode: `<D-e>` on the Mac, `<C-S-e>` off it (`core/actions/pickers.ts`). */
const FILES_KEY = process.platform === "darwin" ? "super+e" : "ctrl+shift+e";

/** One CDP call on a target. */
async function cdp(url, method, params) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  try {
    const answer = new Promise((resolve, reject) => {
      ws.onclose = () => {
        reject(new Error("the page closed"));
      };
      setTimeout(() => {
        reject(new Error("no answer in 10 s"));
      }, 10_000).unref();
      ws.onmessage = (event) => {
        const m = JSON.parse(event.data);
        if (m.id !== 1) return;
        if (m.error) reject(new Error(JSON.stringify(m.error)));
        else resolve(m.result);
      };
    });
    ws.send(JSON.stringify({ id: 1, method, params }));
    return await answer;
  } finally {
    ws.close();
  }
}

const targets = async () =>
  (await fetch(`http://127.0.0.1:${String(port)}/json/list`)).json();
const documentTarget = async () =>
  (await targets()).find(
    (t) => t.type === "page" && t.url.includes("index.html"),
  );

async function inDocument(expression) {
  const target = await documentTarget();
  if (target === undefined) return undefined;
  const result = await cdp(target.webSocketDebuggerUrl, "Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  }).catch(() => undefined);
  if (result === undefined || result.exceptionDetails) return undefined;
  return result.result.value;
}

async function shot(name) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  const target = await documentTarget();
  const { data } = await cdp(
    target.webSocketDebuggerUrl,
    "Page.captureScreenshot",
    { format: "png" },
  );
  writeFileSync(join(shots, `${name}.png`), Buffer.from(data, "base64"));
}

let lastSeen;
async function until(what, check, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  lastSeen = undefined;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline)
      throw new Error(
        `timed out: ${what}; last seen: ${JSON.stringify(lastSeen)}`,
      );
    await sleep(250);
  }
}

/**
 * The picker that is up, as the person sees it: what it is made of, where
 * it is drawn, its field, its rows and the selection, and its look.
 */
const PICKER = `(() => {
  // the one drawn (a chooser kept mounted while hidden is not "up")
  const sheet = [...document.querySelectorAll("section.picker")].find((n) => n.getClientRects().length > 0) ?? null;
  if (sheet === null) return null;
  const field = sheet.querySelector(".picker-search input");
  const rows = [...sheet.querySelectorAll("[role=option]")];
  const selected = rows.find((r) => r.getAttribute("aria-selected") === "true") ?? null;
  const look = (n) => {
    if (n === null || n === undefined) return null;
    const s = getComputedStyle(n);
    return { fontFamily: s.fontFamily, fontSize: s.fontSize, fontWeight: s.fontWeight, color: s.color, background: s.backgroundColor };
  };
  const classes = (n) => n === null || n === undefined ? null : n.tagName.toLowerCase() + "." + [...n.classList].sort().join(".");
  return {
    // The Editor's is drawn in its slot of the float layer (\`mount.tsx\`).
    inEditor: sheet.closest(".devhub-editor-chrome") !== null,
    bands: [...sheet.children].map((c) => [...c.classList].find((k) => k.startsWith("picker-")) ?? c.tagName.toLowerCase()),
    search: [...sheet.querySelector(".picker-search").children].map(classes),
    // A row's name, and what holds it: the glyph and the second line are what the row has to say.
    row: (() => {
      const label = rows[0]?.querySelector(".picker-label");
      if (label === null || label === undefined) return null;
      const chain = [];
      for (let n = label; n !== rows[0].parentElement; n = n.parentElement) chain.unshift(classes(n));
      return chain.join(" > ");
    })(),
    focused: document.activeElement === field,
    query: field?.value ?? null,
    rows: rows.map((r) => r.dataset.id),
    selected: rows.indexOf(selected),
    look: {
      title: look(sheet.querySelector(".picker-title")),
      field: look(field),
      row: look(rows.find((r) => r !== selected)?.querySelector(".picker-label")),
      selected: look(selected),
      selectedLabel: look(selected?.querySelector(".picker-label")),
      mark: look(rows.find((r) => r !== selected)?.querySelector(".picker-mark")),
      selectedMark: look(selected?.querySelector(".picker-mark")),
      count: look(sheet.querySelector(".picker-count")),
    },
  };
})()`;
const picker = () => inDocument(PICKER);
/** What has the keys and what is open, when no picker is. */
const DESCRIBE = `({ active: document.activeElement?.outerHTML.slice(0, 200) ?? null, sheets: [...document.querySelectorAll(".mac-sheet")].map((n) => n.className + (n.getClientRects().length > 0 ? " (drawn)" : "")), pickers: document.querySelectorAll(".picker").length })`;
const pickerSays = (what, check) =>
  until(what, async () => {
    const now = await picker();
    lastSeen = now ?? (await inDocument(DESCRIBE));
    return now !== null && now !== undefined && check(now) ? now : undefined;
  });

const failures = [];
async function test(name, run) {
  try {
    await run();
    console.log(`ok - ${name}`);
  } catch (error) {
    failures.push(name);
    // what was on the screen when it failed
    await shot(`failed-${String(failures.length)}`).catch(() => undefined);
    console.log(`not ok - ${name}\n  ${String(error.stack ?? error)}`);
  }
}

/**
 * The keys, the same on any picker: what it showed at each step. `inEditor`
 * says which picker is meant.
 */
async function answers(name, inEditor) {
  const seen = {};
  const on = (what, check) =>
    pickerSays(what, (now) => now.inEditor === inEditor && check(now));
  seen.opened = await on("open, with the keys", (now) => now.focused);
  console.log(`# ${name} opened with rows ${JSON.stringify(seen.opened.rows)}`);
  type("a");
  await on("typed", (now) => now.query === "a");
  await sleep(500);
  await shot(name);
  seen.typed = await on(
    "typed: ranked, the first row selected",
    (now) =>
      now.query === "a" &&
      now.rows.length >= 2 &&
      now.selected === 0 &&
      now.look.mark !== null &&
      now.look.selectedMark !== null &&
      // the source has answered: no spinner in the field's band
      !now.search.some((part) => part.includes("mac-spinner")),
  );
  key("ctrl+n");
  await on("<C-n>: the next row", (now) => now.selected === 1);
  key("ctrl+p");
  await on("<C-p>: back", (now) => now.selected === 0);
  key("Up");
  await on(
    "Up from the top: the last row",
    (now) => now.selected === now.rows.length - 1,
  );
  type(" xx");
  await on("typed on", (now) => now.query === "a xx");
  key("ctrl+w");
  await on(
    "<C-w>: the word before the caret deleted",
    (now) => now.query === "a ",
  );
  key("Escape");
  await until("closed", async () => {
    const now = await picker();
    return now === null || now?.inEditor !== inEditor;
  });
  return seen;
}

try {
  await until("the window's document", () =>
    inDocument(`document.querySelector("[data-region]") !== null`),
  );
  // Two Workspaces on the Sidebar, and the Editor with a file of one: Go
  // to has both to list, the files picker the sample tree.
  app.cli([paths.workspaceB], paths.workspaceB);
  app.cli([paths.workspaceA], paths.workspaceA);
  app.cli(["src/core/core0.ts"], paths.workspaceA);
  await until("the Editor with the keys", () =>
    inDocument(
      `document.hasFocus() && [...document.querySelectorAll(".region[data-of='editor']:not([data-hidden]) .view-lines")].some((el) => el.getBoundingClientRect().width > 0) && document.activeElement?.closest("[data-of='editor']") != null`,
    ),
  );

  let goTo;
  let files;
  await test("Go to (<D-q>g): the one picker, its keys", async () => {
    key("super+q");
    key("g");
    goTo = await answers("goto", false);
  });

  await test("the Editor's files (<D-e>): the one picker, its keys", async () => {
    // whatever the test before left open goes first
    key("Escape");
    await until("the Editor with the keys again", () =>
      inDocument(
        `document.hasFocus() && document.activeElement?.closest("[data-of='editor']") != null`,
      ),
    );
    key("Escape");
    key(FILES_KEY);
    files = await answers("editor-files", true);
  });

  await test("one component, one look: the same bands, field, rows, fonts and colours", () => {
    assert.ok(goTo && files, "both pickers were seen");
    const [a, b] = [goTo.typed, files.typed];
    // Go to says what its other key does under its list; the bands above
    // are the same.
    assert.deepEqual(a.bands.slice(0, 3), b.bands.slice(0, 3));
    assert.deepEqual(a.bands.slice(0, 3), [
      "picker-header",
      "picker-search",
      "picker-body",
    ]);
    assert.deepEqual(a.search, b.search);
    assert.equal(a.row, b.row);
    for (const part of Object.keys(a.look)) {
      assert.deepEqual(a.look[part], b.look[part], `the ${part}'s look`);
    }
    // The selected row is a quiet wash of the accent under the ink
    // (`docs/design-language.md`, "Selection"): its label keeps the ink,
    // and its marks the accent every row's marks are in.
    assert.equal(a.look.selectedMark.color, a.look.mark.color);
    assert.equal(a.look.selectedLabel.color, a.look.row.color);
  });
} catch (error) {
  failures.push(String(error));
  console.log(`not ok - ${String(error.stack ?? error)}`);
} finally {
  app.stop();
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
