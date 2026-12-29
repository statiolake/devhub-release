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
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isShellDocument } from "../harness/app.mjs";
import { cdp, key, newRun, type, until, windowOf } from "../harness/drive.mjs";
import {
  EDITOR_HAS_KEYS,
  DOCUMENT_DRAWN,
  laidOut,
} from "../harness/onScreen.mjs";

let failures = 0;
const run = await newRun("dh-pickers-", {
  // What was on the screen when it failed.
  seen: () => shot(`failed-${String((failures += 1))}`),
});
const { paths, port } = run;
const { check } = run;
const { targets, inDocument } = windowOf(port);
const shots = process.env.PICKER_SHOTS;
const app = await run.start({
  size: [1200, 800],
});

/** The Editor's files picker in normal mode: `<D-e>` on the Mac, `<C-S-e>` off it (`core/actions/pickers.ts`). */
const FILES_KEY = process.platform === "darwin" ? "super+e" : "ctrl+shift+e";

async function shot(name) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  const target = (await targets()).find(isShellDocument);
  const session = await cdp(target.webSocketDebuggerUrl);
  const { data } = await session.send("Page.captureScreenshot", {
    format: "png",
  });
  session.close();
  writeFileSync(join(shots, `${name}.png`), Buffer.from(data, "base64"));
}

/**
 * The picker that is up, as the person sees it: what it is made of, where
 * it is drawn, its field, its rows and the selection, and its look.
 */
const PICKER = `(() => {
  // the one drawn (a chooser kept mounted while hidden is not "up")
  const sheet = ${laidOut("section.picker")}[0] ?? null;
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
const pickerSays = (what, says) => {
  let last;
  return until(
    what,
    async () => {
      const now = await picker();
      last = now ?? (await inDocument(DESCRIBE));
      return now !== null && now !== undefined && says(now) ? now : undefined;
    },
    30_000,
    async () => `last seen: ${JSON.stringify(last)}`,
  );
};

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
      // the source has answered: no wait in the field's band
      !now.search.some((part) => part.includes("mac-wait")),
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
  await until("the window's document", () => inDocument(DOCUMENT_DRAWN));
  // Two Workspaces on the Sidebar, and the Editor with a file of one: Go
  // to has both to list, the files picker the sample tree.
  app.cli([paths.workspaceB], paths.workspaceB);
  app.cli([paths.workspaceA], paths.workspaceA);
  app.cli(["src/core/core0.ts"], paths.workspaceA);
  await until("the Editor with the keys", () => inDocument(EDITOR_HAS_KEYS));

  let goTo;
  let files;
  await check("Go to (<D-q>g): the one picker, its keys", async () => {
    key("super+q");
    key("g");
    goTo = await answers("goto", false);
  });

  await check(
    "the Editor's files (<D-e>): the one picker, its keys",
    async () => {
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
    },
  );

  await check(
    "one component, one look: the same bands, field, rows, fonts and colours",
    () => {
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
      // (`docs/design-language.md`, "States, once"): its label keeps the ink,
      // and its marks the accent every row's marks are in.
      assert.equal(a.look.selectedMark.color, a.look.mark.color);
      assert.equal(a.look.selectedLabel.color, a.look.row.color);
    },
  );
} catch (error) {
  await run.threw(error);
} finally {
  run.end();
}
