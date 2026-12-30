// One binding table and one command line (`docs/keybindings.md`), from outside:
// the keys are X input (`xdotool`), which goes where the window and Chromium
// have put the focus.
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  installDevhub,
  isSettingsWindow,
  terminalOrigin,
} from "../harness/app.mjs";
import {
  askTarget,
  atRest,
  key,
  newRun,
  type,
  until,
  windowOf,
  xdotool,
} from "../harness/drive.mjs";
import {
  EDITOR_HAS_KEYS,
  COMMAND_LINE,
  COMMAND_LINE_FIELD,
  LINE_TYPED,
  editorShows,
  DOCUMENT_DRAWN,
  EDITOR_QUESTION,
  FOCUSED_PANE,
  PLAIN_SPACES,
  SUGGESTIONS,
  PANES_SHOWN,
  WORKSPACE_SHOWN,
  laidOut,
} from "../harness/onScreen.mjs";
import { median } from "../../src/model/median.ts";

const run = await newRun();
const { paths, port } = run;
const { check } = run;
const { targets, inTarget, inDocument, drawn, paneAct } = windowOf(port);
// One binding to the person's own command, and one to a command the file does
// not register.
writeFileSync(
  join(dirname(paths.settings), "commands.ts"),
  `export function activate(ctx: any): void {
  ctx.commands.register("hello", (args: readonly string[]) => {
    ctx.ui.notify("info", \`hello \${args.join(" ")}\`);
  });
}
`,
);
appendFileSync(
  paths.settings,
  `
[[keybindings]]
keys = "<C-F7>"
in = ["global"]
command = "user:hello"
args = ["from", "a key"]

[[keybindings]]
keys = "<C-F8>"
in = ["global"]
command = "user:nope"
`,
);
const app = await run.start({
  size: [1200, 800],
});

/**
 * What DevHub says its panes are, for a wait that timed out on the Editor's
 * text: whether the window is there with the file, which the page's own
 * markup cannot say once the probe is the thing that is wrong.
 */
function panesAsDevHubSaysThem(cwd) {
  const told = spawnSync(
    app.cliPath,
    ["--tell", "pane", "list", "--workspace", cwd],
    {
      cwd,
      env: app.cliEnv,
      timeout: 10_000,
    },
  );
  return `pane list (exit ${String(told.status)}): ${String(told.stdout).trim()} ${String(told.stderr).trim()}`;
}

const untilWithPanes = (what, cwd, check) =>
  until(what, check, 30_000, async () => {
    const active = await inDocument(
      `(() => { const e = document.activeElement; return e === null ? "none" : e.tagName + "." + e.className + " in " + (e.closest(".region")?.dataset.region ?? "-") + "/" + (e.closest(".region")?.dataset.of ?? "-"); })()`,
    );
    return `the keys are in ${String(active)}; ${panesAsDevHubSaysThem(cwd)}`;
  });

/** Across the app's targets: a toast is in a window of its own. */
async function texts(selector) {
  const found = [];
  for (const target of await targets()) {
    if (target.type !== "page") continue;
    const got = await askTarget(
      target,
      `[...document.querySelectorAll(${JSON.stringify(selector)})].map((n) => n.textContent)`,
    ).catch(() => []);
    found.push(...(got ?? []));
  }
  return found;
}
const NOTICES = ".toast-summary, .toast";
const notified = async (needle) =>
  (await texts(NOTICES)).filter((t) => t.includes(needle)).length;

/**
 * Said again while it is up it is the same notice, so only one that is gone can
 * be seen to come again.
 */
async function putAway(needle) {
  key("super+q");
  key("shift+d");
  await until(
    `the notice of ${needle} put away`,
    async () => (await notified(needle)) === 0,
  );
}

/** `undefined` when the window is not open. */
async function inSettings(expression) {
  return inTarget(isSettingsWindow, expression);
}
async function closeSettings() {
  await inSettings("setTimeout(() => window.close(), 0), true");
  await until("the Settings window closed", async () =>
    (await targets()).every((t) => !isSettingsWindow(t)),
  );
}
/**
 * `row` is a menu row's `aria-label`: the command's name, then its title and
 * kind.
 */
const offers = (row, name) =>
  (row ?? "").split(", ")[0].split(" ").at(-1) === name;
/** Null when no line is up. What two entry points are compared by. */
const LINE = `(() => {
  const root = document.querySelector(${JSON.stringify(COMMAND_LINE)});
  if (root === null) return null;
  const field = root.querySelector(${JSON.stringify(COMMAND_LINE_FIELD)});
  const current = ${LINE_TYPED}(field);
  const widget = root.querySelector(${JSON.stringify(SUGGESTIONS)});
  const rows = widget === null ? [] : [...widget.querySelectorAll(".monaco-list-row")];
  const look = (n) => {
    if (n === null || n === undefined) return null;
    const s = getComputedStyle(n);
    return { fontFamily: s.fontFamily, fontSize: s.fontSize, color: s.color, background: s.backgroundColor, border: s.border, borderRadius: s.borderRadius, boxShadow: s.boxShadow, padding: s.padding };
  };
  const rect = (n) => {
    const r = n.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  };
  return {
    layer: root.parentElement?.className ?? null,
    lines: document.querySelectorAll(${JSON.stringify(COMMAND_LINE)}).length,
    component: root.className + " > " + [...root.querySelectorAll(":scope > .devhub-editor-cmdline-field > *")].map((n) => n.className.split(" ").filter((c) => c.startsWith("devhub-")).join(".")).join(" + "),
    rect: rect(root),
    fieldRect: rect(field),
    focused: field.contains(document.activeElement),
    inEditorRegion: root.closest("[data-region]") !== null,
    text: (current?.textContent ?? "")${PLAIN_SPACES},
    menu: rows.map((r) => r.getAttribute("aria-label")),
    selected: rows.filter((r) => r.classList.contains("focused")).map((r) => r.getAttribute("aria-label")),
    menus: document.querySelectorAll(${JSON.stringify(SUGGESTIONS)}).length,
    look: {
      line: look(current),
      root: look(root),
      field: look(root.querySelector(".devhub-editor-cmdline-field")),
      row: look(widget?.querySelector(".monaco-list-row .main")),
      widget: look(widget),
    },
    note: [...root.querySelectorAll(".devhub-editor-cmdline-note")].map((n) => n.textContent),
  };
})()`;
const line = () => inDocument(LINE);
const lineSays = (what, says) => {
  let last;
  return until(
    what,
    async () => {
      last = await line();
      return last !== null && last !== undefined && says(last)
        ? last
        : undefined;
    },
    30_000,
    async () =>
      `the line: ${JSON.stringify(last && { ...last, look: undefined })}`,
  );
};
const noLine = () => until("no line", async () => (await line()) === null);

const open = async () => {
  key("super+q");
  key("colon");
  return lineSays("the command line, with the keys", (now) => now.focused);
};

async function inEditor(file = "src/core/core0.ts") {
  app.cli([file], paths.workspaceA);
  await untilWithPanes("the Editor with the keys", paths.workspaceA, () =>
    inDocument(EDITOR_HAS_KEYS),
  );
  key("Escape");
}

const panes = () => inDocument(PANES_SHOWN);
const paneHasKeys = (id) =>
  inDocument(
    `document.activeElement?.closest(".pane-page")?.dataset.pane === ${JSON.stringify(id)}`,
  );

const writeRefused = async () => {
  type("write");
  key("Return");
  const refused = await lineSays(
    "refused with why",
    (now) => now.note.length > 0,
  );
  assert.deepEqual(refused.note, [
    "write はエディタのコマンドです: ここにエディタはありません",
  ]);
  return refused;
};

const terminalWithKeys = async () => {
  const first = (await panes()).find((one) => one.of === "terminal");
  assert.ok(first, "a terminal of the tab");
  await open();
  type(`pane focus ${first.id}`);
  key("Return");
  await until("the terminal with the keys", () => paneHasKeys(first.id)).catch(
    async (error) => {
      throw new Error(
        `${error.message}; wanted ${first.id}; the keys: ${await inDocument(
          `(() => { const a = document.activeElement; return (a?.tagName ?? "none") + "." + (a?.className ?? "") + " in pane " + (a?.closest(".pane-page")?.dataset.pane ?? "none") + "; line: " + (document.querySelector(${JSON.stringify(COMMAND_LINE)}) !== null) + "; notes: " + [...document.querySelectorAll(".devhub-editor-cmdline-note, .toast")].map((n) => n.textContent).join(" | "); })()`,
        )}; panes: ${JSON.stringify(await panes())}`,
      );
    },
  );
  return first;
};

/** `first`: the terminal that had the keys. */
const tabOfOneTerminal = async () => {
  const first = await terminalWithKeys();
  key("super+q");
  key("C");
  const alone = await until("a tab of one terminal", async () => {
    const now = await panes();
    return now?.length === 1 && now[0].of === "terminal" && now[0].focused
      ? now[0]
      : undefined;
  });
  return { first, alone };
};

async function onSidebar() {
  await open();
  type("focus_sidebar");
  key("Return");
  await until("the Sidebar's keyboard", () =>
    inDocument(
      `document.activeElement?.closest("[data-region='sidebar']") != null`,
    ),
  );
}

try {
  await until("the window's document", () => inDocument(DOCUMENT_DRAWN));

  /**
   * In ms from each key, on the one clock both sides read. The line is made at
   * the end of the task that puts it in the document. Its frame is no measure
   * of the opening: a key that comes before that frame is taken first, and the
   * frame waits for that key's work too. The frame is in the key's time, which
   * ends with it on the screen.
   */
  async function timedOpen() {
    await inDocument(`(() => {
      const now = () => performance.timeOrigin + performance.now();
      window.__lineSeen = { made: undefined, typed: undefined };
      if (window.__lineWatch) return true;
      window.__lineWatch = true;
      const line = () => document.querySelector(${JSON.stringify(COMMAND_LINE)})?.querySelector(${JSON.stringify(COMMAND_LINE_FIELD)});
      new MutationObserver(() => {
        const seen = window.__lineSeen;
        if (seen.made === undefined && line()?.querySelector(".view-lines"))
          seen.made = now();
      }).observe(document, { childList: true, subtree: true });
      const frame = () => {
        const seen = window.__lineSeen;
        const field = line();
        if (seen.typed === undefined && field) {
          if (${LINE_TYPED}(field)?.textContent.includes("x")) seen.typed = now();
        }
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
      return true;
    })()`);
    key("super+q");
    const opened = Date.now();
    key("colon");
    const typed = Date.now();
    xdotool("key", "x");
    const seen = await until(
      "the x typed after <D-q>: in the line",
      async () => {
        const now = await inDocument("window.__lineSeen");
        return now?.typed !== undefined ? now : undefined;
      },
      5_000,
    );
    key("ctrl+c");
    await noLine();
    return {
      made: seen.made - opened,
      typed: seen.typed - typed,
    };
  }

  await check(
    "the first <D-q>: after start is as immediate as every later one: made, and the key after it typed in it",
    async () => {
      // Until the tab's terminal has drawn, main and the document are still
      // starting, and a key typed then waits behind that work on its way to the
      // document, as no later key does: that wait is the start's, not the first
      // line's.
      app.cli([paths.workspaceA], paths.workspaceA);
      app.newTab(paths.workspaceA);
      await until("the tab's terminal drawn, the start over", () =>
        inDocument(
          `performance.getEntriesByName("devhub:terminal:first-paint").length > 0`,
        ),
      );
      // Nothing is drawn by Monaco yet.
      const first = await timedOpen();
      const later = [];
      for (let i = 0; i < 5; i++) later.push(await timedOpen());
      // The bound is the run's own later opens, measured on the same machine
      // in the same minute, so a busy machine slows both: twice their median,
      // and a frame (17 ms) for where in a frame each key fell.
      const said = JSON.stringify({ first, later });
      assert.ok(
        first.made <= 2 * median(later.map((one) => one.made)) + 17,
        `the first line made as soon as the later ones: ${said}`,
      );
      assert.ok(
        first.typed <= 2 * median(later.map((one) => one.typed)) + 17,
        `the key after the first <D-q>: shown as soon as after the later ones: ${said}`,
      );
    },
  );

  await check("<D-q>: opens the command line, its keys its own", async () => {
    const opened = await open();
    assert.equal(opened.note.length, 0);
    type("frob");
    await lineSays("frob typed", (now) => now.text === "frob");
  });

  await check(
    "a name that is no command comes back with why under it",
    async () => {
      key("Return");
      const again = await lineSays(
        "the line again",
        (now) => now.note.length > 0,
      );
      assert.deepEqual(again.note, ["frob というコマンドはありません"]);
      assert.equal(again.text, "frob");
      assert.equal(again.focused, true);
    },
  );

  await check("<C-c> closes it, running nothing", async () => {
    key("ctrl+c");
    await noLine();
  });

  await check("a Japanese title is found by a word inside it", async () => {
    await open();
    // As an input method commits it: `type` has the keys of ASCII only.
    await inDocument(`document.execCommand("insertText", false, "取り込")`);
    await lineSays("the word typed", (now) => now.text === "取り込");
    key("ctrl+x");
    key("ctrl+o");
    await lineSays("the command it is in the title of", (now) =>
      now.menu.some((row) => offers(row, "import_from_browser")),
    );
    key("ctrl+e");
    await lineSays("the menu closed", (now) => now.menu.length === 0);
    key("ctrl+c");
    await noLine();
  });

  await check(
    "<Tab> puts a name from the table in the line; <CR> takes it and the next <CR> runs it as its key does",
    async () => {
      await open();
      type("open_settin");
      key("Tab");
      const offered = await lineSays("the menu", (now) => now.menu.length > 0);
      assert.ok(
        offered.menu.some((row) => offers(row, "open_settings")),
        JSON.stringify(offered.menu),
      );
      await lineSays(
        "the name completed",
        (now) => now.text === "open_settings",
      );
      key("Return");
      await lineSays(
        "the candidate taken, the menu closed",
        (now) => now.text === "open_settings" && now.menu.length === 0,
      );
      key("Return");
      await noLine();
      await until("the Settings window, with the keys", () =>
        inSettings("document.hasFocus()"),
      );
    },
  );

  await check(
    "<D-q>: in the Settings window: the line comes to the front with the keys",
    async () => {
      await open();
      type("frob");
      await lineSays("frob typed in the line", (now) => now.text === "frob");
      key("ctrl+c");
      await noLine();
      await closeSettings();
    },
  );

  await check(
    "a global binding runs the person's command with its args, from the Editor and from the Sidebar",
    async () => {
      await inEditor();
      const before = await notified("hello from a key");
      key("ctrl+F7");
      await until(
        "the command's notice",
        async () => (await notified("hello from a key")) > before,
      );
      await onSidebar();
      await putAway("hello from a key");
      key("ctrl+F7");
      await until(
        "the command's notice again",
        async () => (await notified("hello from a key")) > 0,
      );
    },
  );

  await check(
    "a binding to a command commands.ts does not have is said",
    async () => {
      key("ctrl+F8");
      await until(
        "the refusal said",
        async () => (await notified("nope")) > 0,
      ).catch(async (error) => {
        throw new Error(
          `${error.message}; the notices: ${JSON.stringify(await texts(".toast"))}`,
        );
      });
    },
  );

  /**
   * Answers what the line that is up showed at each step, to compare two entry
   * points by.
   */
  async function completes() {
    const seen = [];
    const on = (what, check) =>
      lineSays(what, check).then((now) => {
        seen.push(now);
        return now;
      });
    await on("the line open, with the keys", (now) => now.focused);
    type("open_settin");
    await on(
      "typed",
      (now) => now.text === "open_settin" && now.menu.length === 0,
    );
    // With no menu, <C-n> is the history's next row.
    key("ctrl+x");
    key("ctrl+o");
    let now = await on("the menu, nothing selected", (n) => n.menu.length > 0);
    assert.deepEqual(now.selected, [], JSON.stringify(now));
    assert.equal(now.text, "open_settin");
    assert.ok(
      now.menu.some((row) => offers(row, "open_settings")),
      JSON.stringify(now.menu),
    );
    key("ctrl+e");
    await on(
      "the menu closed, the typed text",
      (n) => n.menu.length === 0 && n.text === "open_settin",
    );
    key("Tab");
    now = await on(
      "an item selected, in the line",
      (n) => n.selected.length === 1 && n.text === "open_settings",
    );
    assert.equal(now.menus, 1);
    key("ctrl+e");
    await on(
      "what was typed, back",
      (n) => n.text === "open_settin" && n.menu.length === 0,
    );
    type("gs");
    now = await on("typed to the end", (n) => n.text === "open_settings");
    assert.deepEqual(now.selected, []);
    key("Return");
    await noLine();
    await until("the Settings window, with the keys", () =>
      inSettings("document.hasFocus()"),
    );
    await closeSettings();
    return seen;
  }

  function same(a, b, what) {
    assert.equal(a.length, b.length, `${what}: as many steps`);
    for (let i = 0; i < a.length; i++) {
      const [x, y] = [a[i], b[i]];
      const step = `${what}, step ${String(i)}`;
      assert.equal(x.lines, 1, `${step}: one line`);
      assert.equal(y.lines, 1, `${step}: one line`);
      assert.equal(x.layer, y.layer, `${step}: the layer`);
      assert.equal(
        x.inEditorRegion,
        y.inEditorRegion,
        `${step}: no region holds it`,
      );
      assert.equal(x.component, y.component, `${step}: the markup`);
      assert.deepEqual(x.rect, y.rect, `${step}: the box`);
      assert.deepEqual(x.fieldRect, y.fieldRect, `${step}: the field's box`);
      assert.equal(x.text, y.text, `${step}: the line`);
      assert.deepEqual(x.menu, y.menu, `${step}: the menu`);
      assert.deepEqual(x.selected, y.selected, `${step}: the selection`);
      for (const part of ["line", "root", "field", "row", "widget"])
        assert.deepEqual(
          x.look[part],
          y.look[part],
          `${step}: the ${part}'s look`,
        );
    }
  }

  await check(
    "in the Editor, : and <D-q>: are one key: the same line, in the same place, the same look and menu",
    async () => {
      await inEditor();
      type(":");
      const colon = await completes();
      await inEditor();
      await open();
      const prefixed = await completes();
      same(colon, prefixed, ": and <D-q>: in the Editor");
      // The menu was drawn, and in the code's font (`docs/design-language.md`,
      // "Completion menu").
      const shown = colon.find((one) => one.look.row !== null);
      assert.ok(shown !== undefined);
      assert.equal(shown.look.row.fontFamily, shown.look.line.fontFamily);
      await onSidebar();
      await open();
      const outside = await completes();
      same(colon, outside, ": in the Editor and <D-q>: on the Sidebar");
    },
  );

  await check(
    "<D-q>:w<CR> in the Editor writes the buffer, as :w<CR> does",
    async () => {
      const file = join(paths.workspaceA, "src", "core", "core1.ts");
      await inEditor("src/core/core1.ts");
      type("ggOwritten by the prefix");
      key("Escape");
      await open();
      type("w");
      key("Return");
      await until("the file written", () =>
        readFileSync(file, "utf8").startsWith("written by the prefix\n"),
      );
      await noLine();
      type("ggOwritten by the colon");
      key("Escape");
      type(":w");
      key("Return");
      await until("the file written again", () =>
        readFileSync(file, "utf8").startsWith("written by the colon\n"),
      );
    },
  );

  await check(
    "the line runs in the page with the keys: an Editor window's Editor, else none",
    async () => {
      const file = join(paths.workspaceA, "src", "core", "core2.ts");
      // The keys leave the Sidebar with the file's open, and go on with the
      // tree's focus.
      await onSidebar();
      await inEditor("src/core/core2.ts");
      const workspace = await until("the Workspace on screen", () =>
        inDocument(`${WORKSPACE_SHOWN}.then((one) => one?.id)`),
      );
      const act = (words) => paneAct(workspace, words);
      const paneOf = (of) =>
        inDocument(
          `[...document.querySelectorAll(".region[data-region='page']:not([data-hidden]) .pane-page[data-of='${of}']")].map((one) => one.dataset.pane)`,
        );
      const focusedIs = (of) =>
        until(`the ${of} with the keys`, () =>
          inDocument(`${FOCUSED_PANE}?.dataset.of === "${of}"`),
        );
      // Beside what the tab showed, never in its place.
      await focusedIs("editor");
      const window = await inDocument(`${FOCUSED_PANE}?.dataset.pane`);
      const windows = (await paneOf("editor")).length;
      // The terminal gone to at the end.
      await act(["split", "right", "--focus"]);
      await focusedIs("terminal");
      const first = await inDocument(`${FOCUSED_PANE}?.dataset.pane`);
      assert.ok(first, "the terminal beside the window");
      await until("the terminal with the keys", () =>
        inDocument(
          `document.activeElement?.closest(".pane-page[data-of='terminal']") != null`,
        ),
      );
      await open();
      await writeRefused();
      key("ctrl+c");
      await noLine();
      const before = await notified("hello from a terminal");
      await open();
      type("user:hello from a terminal");
      key("Return");
      await until(
        "the command's notice",
        async () => (await notified("hello from a terminal")) > before,
      );
      await noLine();
      assert.ok(window, "the Editor window's place");
      await act(["focus", window]);
      await focusedIs("editor");
      await until("the window's frame with the keys", () =>
        inDocument(EDITOR_HAS_KEYS),
      );
      type("ggOwritten after the terminal");
      key("Escape");
      await open();
      type("w");
      key("Return");
      await until("the window's buffer written", () =>
        readFileSync(file, "utf8").startsWith("written after the terminal\n"),
      );
      await noLine();
      await open();
      type("vs");
      key("Return");
      await until(
        "a window more",
        async () => (await paneOf("editor"))?.length === windows + 1,
      );
      await noLine();
      await open();
      type("close");
      key("Return");
      await until(
        "the windows as they were",
        async () => (await paneOf("editor"))?.length === windows,
      );
      await onSidebar();
      await open();
      type(`pane focus ${first}`);
      key("Return");
      await until("the first terminal's mark", () =>
        inDocument(`${FOCUSED_PANE}?.dataset.pane === "${first}"`),
      );
      await until("the first terminal with the keys", () => paneHasKeys(first));
    },
  );

  await check(
    "<D-q>V, S and C open the same as the pane with the keys: from an Editor window a window on its buffer, from a terminal a terminal in its folder",
    async () => {
      /** The panes once nothing of them moves: panes that make room glide there. */
      const panesAtRest = (what, is) => atRest(what, panes, is);
      /** The one more pane it opened, with the mark. */
      const opens = async (stroke, what) => {
        const before = await panesAtRest(`the panes at rest before ${what}`);
        const from = before.find((one) => one.focused);
        assert.ok(from, `a pane with the keys before ${what}`);
        key("super+q");
        key(stroke);
        const after = await panesAtRest(what, (now) => {
          const made = now.filter(
            (one) => !before.some((old) => old.id === one.id),
          );
          return made.length === 1 && made[0].focused;
        });
        const made = after.find(
          (one) => !before.some((old) => old.id === one.id),
        );
        return { before, from, after, made };
      };
      const closes = async (what) => {
        const count = (await panes()).length;
        key("super+q");
        key("x");
        await until(what, async () => (await panes())?.length === count - 1);
      };
      const origin = async (id) => (await panes()).find((one) => one.id === id);

      await inEditor("src/core/core3.ts");
      const text = () =>
        inDocument(
          `document.activeElement?.closest(".region")?.querySelector(".view-lines")?.textContent ?? ""`,
        );
      const buffer = await until("the window's text", text);
      /**
       * The window with the keys draws the buffer `id`'s window draws: the
       * same lines from the top, as many as each has room for (a line wraps
       * at its window's width, so a narrower window draws fewer).
       */
      const sameAs = async (id) => {
        const [mine, theirs] = await inDocument(
          `[document.activeElement?.closest(".pane-page"), document.querySelector(".pane-page[data-pane='${id}']")].map((one) => one?.querySelector(".view-lines")?.textContent ?? "")`,
        );
        const length = Math.min(mine.length, theirs.length);
        return length > 0 && mine.slice(0, length) === theirs.slice(0, length);
      };
      // Both answers of the one rule for a split (`docs/design-language.md`)
      // are met here: this window's row has room for one more, and then for
      // none.
      const LEAST = 240;
      // A pane's cells round its share: within a cell or two of the line
      // either answer is the rule's.
      const NEAR = 24;
      /** "right" or "under", as the rule says for the row it was asked in. */
      const placedByRule = (split) => {
        const row = split.before.filter(
          (one) =>
            one.top === split.from.top && one.bottom === split.from.bottom,
        );
        const share =
          row.reduce((sum, one) => sum + one.right - one.left, 0) /
          (row.length + 1);
        const from = split.after.find((one) => one.id === split.from.id);
        const where = JSON.stringify([split.before, split.after]);
        if (split.made.left >= from.right - 2 && split.made.top === from.top) {
          assert.ok(
            share >= LEAST - NEAR,
            `to the right though each would be ${String(share)} wide: ${where}`,
          );
          return "right";
        }
        assert.ok(
          split.made.top >= from.bottom - 2 && split.made.left === from.left,
          `neither right of the pane nor under it: ${where}`,
        );
        assert.ok(
          share < LEAST + NEAR,
          `stacked though each would be ${String(share)} wide: ${where}`,
        );
        return "under";
      };
      const roomy = await opens("V", "a window to the right");
      assert.equal(roomy.made.of, "editor");
      assert.equal(
        placedByRule(roomy),
        "right",
        "a row with room for one more takes it",
      );
      await until("the window to the right on the same buffer", () =>
        sameAs(roomy.from.id),
      );
      const narrow = await opens("V", "a window under");
      assert.equal(narrow.made.of, "editor");
      assert.equal(
        placedByRule(narrow),
        "under",
        "a window in a row with no room for one more is stacked under",
      );
      await until("the new window with the keys, on the same buffer", () =>
        sameAs(narrow.from.id),
      );
      const below = await opens("S", "a window below");
      assert.equal(below.made.of, "editor");
      const above = await origin(below.from.id);
      assert.ok(
        below.made.top >= above.bottom - 2 && below.made.left === above.left,
        `below the window: ${JSON.stringify([above, below.made])}`,
      );
      await until("the window below on the same buffer", () =>
        sameAs(below.from.id),
      );
      const tab = await opens("C", "an Editor window in a new tab");
      assert.equal(tab.made.of, "editor");
      assert.deepEqual(
        tab.after.map((one) => one.id),
        [tab.made.id],
      );
      await until("an empty buffer", async () => (await text()) !== buffer);
      key("super+q");
      key("X");
      await until("the first tab again", async () => {
        const now = await panes();
        return (
          now?.length === tab.before.length &&
          tab.before.every((old) => now.some((one) => one.id === old.id))
        );
      });
      await closes("the window below closed");
      await closes("the window under closed");
      await closes("the window to the right closed");

      const folder = join(paths.workspaceA, "src");
      const said = join(paths.root, "same-folder");
      const first = await terminalWithKeys();
      type(`cd ${folder}`);
      key("Return");
      const pwd = async (name, what) => {
        const file = `${said}-${name}`;
        type(`pwd > ${file}`);
        key("Return");
        return until(what, () =>
          existsSync(file) ? readFileSync(file, "utf8").trim() : undefined,
        );
      };
      assert.equal(await pwd("origin", "the terminal's folder"), folder);
      const beside = await opens("V", "a terminal to the right");
      assert.equal(beside.made.of, "terminal");
      // This tab is crowded: either answer.
      placedByRule(beside);
      await until("the new terminal with the keys", () =>
        paneHasKeys(beside.made.id),
      );
      assert.equal(await pwd("right", "the new terminal's folder"), folder);
      const under = await opens("S", "a terminal below");
      assert.equal(under.made.of, "terminal");
      assert.ok(
        under.made.top >= (await origin(beside.made.id)).bottom - 2,
        "below the terminal",
      );
      const tabbed = await opens("C", "a terminal in a new tab");
      assert.equal(tabbed.made.of, "terminal");
      assert.deepEqual(
        tabbed.after.map((one) => one.id),
        [tabbed.made.id],
      );
      await until("the tab's terminal with the keys", () =>
        paneHasKeys(tabbed.made.id),
      );
      assert.equal(await pwd("tab", "the tab's terminal's folder"), folder);
      const wide = await opens("V", "a terminal to the right of the tab's");
      assert.equal(wide.made.of, "terminal");
      assert.equal(
        placedByRule(wide),
        "right",
        "a terminal alone in its tab splits to the right",
      );
      key("super+q");
      key("X");
      await until("the first tab again", async () =>
        (await panes())?.some((one) => one.id === first.id),
      );
      await closes("the terminal below closed");
      await closes("the terminal to the right closed");
    },
  );

  await check(
    "<D-q>v asks what opens to the right in the one picker: a row for each thing that can be made, an Agent of each profile among them, listed to the CLI, which picks none of them from outside the person's terminal",
    async () => {
      /** It says it is a terminal of DevHub's, and is in none. */
      const tell = (...words) =>
        execFileSync(app.cliPath, ["--tell", "pane", ...words], {
          cwd: paths.workspaceA,
          env: { ...app.cliEnv, ...terminalOrigin() },
          timeout: 30_000,
        }).toString();
      const terminals = () =>
        inDocument(
          `document.querySelectorAll(".region[data-region='page']:not([data-hidden]) .pane-page[data-of='terminal']").length`,
        );
      await inEditor();
      const before = await terminals();
      key("super+q");
      key("v");
      const asked = await until("the question", () => {
        const said = tell("asks");
        return /pane answer (q\d+) (\S+)/u.exec(said) ?? undefined;
      });
      const rows = asked[2].split("|");
      // The profile's Agent is a row of its own: no second question.
      assert.ok(rows.includes("new:terminal"), asked[2]);
      assert.ok(rows.includes("new:agent:fake"), asked[2]);
      assert.ok(rows.includes("new:editor"), asked[2]);
      assert.ok(!rows.includes("new:agent"), asked[2]);
      assert.throws(
        () => tell("answer", asked[1], "new:terminal"),
        /DevHub のウインドウに出ている質問で行ってください/u,
        "an answer from no terminal of the person's is refused",
      );
      type("New Terminal");
      key("Return");
      await until(
        "a terminal more, to the right",
        async () => (await terminals()) === before + 1,
      );
      assert.doesNotMatch(tell("asks"), /pane answer/u);
      key("super+q");
      key("x");
      await until(
        "the terminal closed",
        async () => (await terminals()) === before,
      );
    },
  );

  await check(
    "the file tree is made as any page, from the new-page picker: left of a terminal alone in its tab; a file chosen opens in a new pane right of it",
    async () => {
      const root = await until("the Workspace's folder", () =>
        inDocument(`${WORKSPACE_SHOWN}.then((one) => one?.root)`),
      );
      const name = "tree-chosen.txt";
      writeFileSync(join(root, name), "chosen in the tree\n");
      const { first, alone } = await tabOfOneTerminal();
      await open();
      type("pane split left --choose --focus");
      key("Return");
      await until("the new-page picker's file tree row", () =>
        inDocument(
          `${laidOut(".picker-label")}.some((one) => one.textContent === "ファイルツリー")`,
        ),
      );
      type("File Tree");
      key("Return");
      // The panes glide to their places: the tree is at the left edge once the
      // terminal has stopped where it goes.
      let before;
      const shown = await until(
        "the tree at the left edge, at rest",
        async () => {
          const now = await panes();
          const tree = now?.find((one) => one.tree);
          if (now?.length !== 2 || !tree?.focused) return undefined;
          const places = JSON.stringify(
            now.map((one) => [one.left, one.right]),
          );
          const still = places === before;
          before = places;
          return still ? { now, tree } : undefined;
        },
      );
      const terminal = shown.now.find((one) => one.id === alone.id);
      assert.ok(terminal, "the terminal is still in the tab");
      assert.ok(
        shown.tree.right <= terminal.left + 2 &&
          Math.abs(shown.tree.height - terminal.height) <= 2,
        `left of the terminal, full height: ${JSON.stringify(shown.now)}`,
      );
      await until("the file listed", () =>
        inDocument(
          `[...document.querySelectorAll(".devhub-editor-tree-label")].some((one) => one.textContent === "${name}")`,
        ),
      );
      type("/");
      type(name);
      key("Return");
      // The filter leaves the folders and this file: the last row is it.
      await until("the filter kept, the tree with the keys", () =>
        inDocument(
          `!document.activeElement?.matches("input") && [...document.querySelectorAll(".devhub-editor-tree-label")].at(-1)?.textContent === "${name}"`,
        ),
      );
      type("G");
      key("Return");
      const opened = await until("the file in a pane of its own", async () => {
        const now = await panes();
        const window = now?.find((one) => one.of === "editor" && !one.tree);
        return now?.length === 3 && window?.focused
          ? { now, window }
          : undefined;
      });
      assert.ok(
        opened.window.left >= opened.now.find((one) => one.tree).right - 2,
        `right of the tree: ${JSON.stringify(opened.now)}`,
      );
      await untilWithPanes("the file's text", root, () =>
        inDocument(editorShows("chosen in the tree")),
      );
      key("super+q");
      key("X");
      await until("the first tab again", async () =>
        (await panes())?.some((one) => one.id === first.id),
      );
    },
  );

  await check(
    "devhub <file> typed in a terminal opens it over that terminal and waits; :q shows the terminal again and the command exits; EDITOR=devhub writes a commit message",
    async () => {
      const root = await until("the Workspace's folder", () =>
        inDocument(`${WORKSPACE_SHOWN}.then((one) => one?.root)`),
      );
      const name = "over-terminal.txt";
      const exit = join(root, "over-terminal.exit");
      writeFileSync(join(root, name), "opened over the terminal\n");
      rmSync(exit, { force: true });
      const { first, alone } = await tabOfOneTerminal();
      const overTerminal = (what) =>
        untilWithPanes(what, root, async () => {
          const now = await panes();
          return now?.length === 1 && now[0].of === "editor" && now[0].focused
            ? now[0]
            : undefined;
        });
      const terminalBack = (what) =>
        until(what, async () => {
          const now = await panes();
          return (
            now?.length === 1 &&
            now[0].id === alone.id &&
            now[0].focused === true
          );
        });
      // The harness has no `devhub` on the terminal's PATH: without it the
      // shell says 127 and nothing opens. The tab's terminal opened in the
      // folder of the one before it, wherever that one went.
      const bin = join(paths.root, "bin");
      installDevhub(bin, app.userData);
      type(`export PATH=${bin}:$PATH; cd ${root}`);
      key("Return");
      // What gives a permission is taken only from the terminal the person
      // typed it in.
      const access = join(root, "over-terminal.access");
      rmSync(access, { force: true });
      type(
        `devhub --tell pane access self --run on; echo $? > over-terminal.access`,
      );
      key("Return");
      await until("the terminal's grant turned on from it", () =>
        existsSync(access)
          ? readFileSync(access, "utf8").trim() === "0"
          : false,
      );
      assert.throws(
        () =>
          execFileSync(
            app.cliPath,
            [
              "--tell",
              "pane",
              "access",
              "--workspace",
              root,
              alone.id,
              "--run",
              "on",
            ],
            {
              cwd: paths.workspaceA,
              env: { ...app.cliEnv, ...terminalOrigin() },
              timeout: 30_000,
            },
          ),
        /ステータスバー右のターミナルの項目で行ってください/u,
      );
      type(`devhub ${name}; echo $? > over-terminal.exit`);
      key("Return");
      await overTerminal("the file over the terminal");
      await untilWithPanes("the file's text", root, () =>
        inDocument(editorShows("opened over the terminal")),
      );
      assert.equal(existsSync(exit), false, "the command waits for the window");
      type(":q");
      key("Return");
      await terminalBack("the terminal back in its place");
      await until("the command's exit status", () =>
        existsSync(exit) ? readFileSync(exit, "utf8").trim() === "0" : false,
      );
      const repo = join(root, "over-terminal-repo");
      rmSync(repo, { recursive: true, force: true });
      execFileSync("git", ["init", "--quiet", repo]);
      type(
        `EDITOR=devhub git -C over-terminal-repo -c user.name=t -c user.email=t@example.invalid commit --allow-empty --quiet`,
      );
      key("Return");
      await overTerminal("the commit message over the terminal");
      type("ifrom the window");
      key("Escape");
      type(":wq");
      key("Return");
      await terminalBack("the terminal back after the commit");
      await until("the commit with that message", () => {
        try {
          return (
            execFileSync("git", ["-C", repo, "log", "-1", "--format=%s"], {
              encoding: "utf8",
            }).trim() === "from the window"
          );
        } catch {
          return false;
        }
      });
      key("super+q");
      key("X");
      await until("the first tab again", async () =>
        (await panes())?.some((one) => one.id === first.id),
      );
    },
  );

  await check(
    "one history: a line typed after either key is recalled after the other, in the Editor and outside it",
    async () => {
      await inEditor();
      type(":");
      await lineSays("the line", (now) => now.focused);
      type("user:hello by colon");
      key("Return");
      await noLine();
      key("super+q");
      key("colon");
      await lineSays("the line", (now) => now.focused);
      key("Down");
      key("Tab");
      await lineSays(
        "the line typed after :, recalled",
        (now) => now.text === "user:hello by colon",
      );
      key("ctrl+c");
      await noLine();
      key("super+q");
      key("colon");
      await lineSays("the line", (now) => now.focused);
      type("user:hello by prefix");
      await lineSays(
        "the new line typed",
        (now) => now.text === "user:hello by prefix",
      );
      key("Return");
      await noLine();
      type(":");
      await lineSays("the line", (now) => now.focused);
      key("Down");
      key("Tab");
      await lineSays(
        "the line typed after <D-q>:, recalled",
        (now) => now.text === "user:hello by prefix",
      );
      key("ctrl+c");
      await noLine();
      await onSidebar();
      await open();
      key("Down");
      key("Tab");
      await lineSays(
        "the Editor's lines, recalled where there is no Editor",
        (now) => now.text === "focus_sidebar",
      );
      key("ctrl+u");
      await lineSays("the line empty again", (now) => now.text === "");
      key("Down");
      key("Down");
      key("Tab");
      await lineSays(
        "and the one before",
        (now) => now.text === "user:hello by prefix",
      );
      key("ctrl+c");
      await noLine();
    },
  );

  await check(
    "outside the Editor: the Editor's commands are named, and refused with why",
    async () => {
      await onSidebar();
      await open();
      type("setl");
      key("Tab");
      await lineSays("the Editor's command named", (now) =>
        now.menu.some((row) => offers(row, "setlanguage")),
      );
      key("ctrl+e");
      key("ctrl+u");
      const refused = await writeRefused();
      assert.equal(refused.text, "write");
      key("ctrl+c");
      await noLine();
    },
  );

  await check(
    "@: after a DevHub command runs it again, as it ran",
    async () => {
      await inEditor();
      const before = await notified("hello again");
      type(":");
      await lineSays("the line", (now) => now.focused);
      type("user:hello again");
      key("Return");
      await until(
        "the command's notice",
        async () => (await notified("hello again")) > before,
      );
      await noLine();
      await putAway("hello again");
      type("@:");
      await until(
        "the command's notice again, by @:",
        async () => (await notified("hello again")) > 0,
      );
    },
  );

  await check(
    "a DevHub command's --help: the Editor's output buffer by either key, an info notice where there is no Editor",
    async () => {
      await inEditor();
      const windows = () => inDocument("window.devhubEditorProbe.windows()");
      const usageBy = async (opening) => {
        const before = await windows();
        opening();
        await lineSays("the Editor's line", (now) => now.focused);
        type("open_settings --help");
        key("Return");
        let seen;
        const output = await until(
          "the usage in an output window",
          async () => {
            const now = await windows();
            const up = await line();
            seen = { windows: now, line: up };
            return now.length === before.length + 1 &&
              up === null &&
              now.some(
                (one) => !one.current && one.value?.includes("open_settings"),
              )
              ? now
              : undefined;
          },
        ).catch(async (error) => {
          const shown = {
            windows: seen?.windows.map((one) => one.status?.name),
            line: seen?.line,
            notices: await texts(NOTICES),
          };
          throw new Error(`${String(error)}: ${JSON.stringify(shown)}`);
        });
        assert.equal(
          output.find((one) => one.current)?.value,
          before.find((one) => one.current)?.value,
          "the window the line was typed in keeps the focus",
        );
        assert.ok(
          (await targets()).every((t) => !isSettingsWindow(t)),
          "--help runs nothing",
        );
        const usage = output.find(
          (one) => !one.current && one.value?.includes("open_settings"),
        )?.value;
        await open();
        type("pane close next");
        key("Return");
        await until(
          "one window",
          async () => (await windows()).length === before.length,
        );
        return usage;
      };
      const byColon = await usageBy(() => {
        type(":");
      });
      const byPrefix = await usageBy(() => {
        key("super+q");
        key("colon");
      });
      assert.equal(byPrefix, byColon);
      await onSidebar();
      await open();
      type("open_settings --help");
      key("Return");
      await until("the usage as a notice", async () =>
        (await texts(".toast-detail")).some((text) => text === byColon),
      ).catch(async (error) => {
        throw new Error(
          `${String(error)}: ${JSON.stringify({ usage: byColon, notices: await texts(".toast-detail") })}`,
        );
      });
      await noLine();
    },
  );

  /**
   * `under` happens to the Editor beneath the open line. In normal mode ` xox`
   * would move and delete. `buffers`: what the window's buffer holds after, by
   * its path in the workspace.
   */
  async function ownsTheKeys(ordering) {
    await leavingNoLine(() => keysOwned(ordering));
  }
  /**
   * `run`'s failure is the one thrown: the line left open is closed for the
   * next test.
   */
  async function leavingNoLine(run) {
    let failed;
    try {
      await run();
    } catch (error) {
      failed = error;
    }
    try {
      await closeLine();
    } catch (error) {
      if (failed === undefined) throw error;
      console.log(`  and then: ${String(error)}`);
    }
    if (failed !== undefined) throw failed;
  }
  async function closeLine() {
    if ((await line()) === null) return;
    key("ctrl+c");
    await noLine();
  }
  async function keysOwned({ file, under, settled, buffers }) {
    await inEditor(file);
    const probe = (call) => inDocument(`window.devhubEditorProbe.${call}`);
    type(":echo");
    await lineSays("the first keys in the line", (now) => now.text === "echo");
    await under();
    await settled();
    type(" xox");
    const said = await lineSays(
      "every key in the line",
      (now) => now.focused && now.text === "echo xox",
    );
    assert.equal(said.lines, 1);
    const path = await probe("bufferPath()");
    const want = Object.entries(buffers()).find(([p]) => path?.endsWith(p));
    assert.ok(want !== undefined, `a buffer expected: ${String(path)}`);
    assert.equal(await probe("value()"), want[1], `${want[0]}: as it was`);
    assert.equal(
      (await probe("buffer()")).modified,
      false,
      "nothing typed in the buffer",
    );
  }
  // A buffer's text, as its file's without the last line's end (`'eol'`).
  const asRead = (text) => text.replace(/\n$/u, "");
  const onDisk = (path) =>
    asRead(readFileSync(join(paths.workspaceA, path), "utf8"));
  const cursorLine = async () =>
    (await inDocument("window.devhubEditorProbe.cursors()"))?.cursors?.[0]?.[0];

  await check(
    "the line owns the keys: an open's position set under it",
    async () => {
      const file = "src/core/core2.ts";
      await ownsTheKeys({
        file,
        under: async () => {
          app.cli(["-g", `${file}:3`], paths.workspaceA);
        },
        settled: () =>
          until("the cursor on line 3", async () => (await cursorLine()) === 3),
        buffers: () => ({ [file]: onDisk(file) }),
      });
    },
  );

  await check(
    "the line owns the keys: its file read again under it",
    async () => {
      const file = "src/core/core3.ts";
      const again = `${onDisk(file)}\n// changed on disk`;
      await ownsTheKeys({
        file,
        under: async () => {
          writeFileSync(join(paths.workspaceA, file), `${again}\n`);
        },
        settled: () =>
          until(
            "the buffer read again",
            async () =>
              (await inDocument("window.devhubEditorProbe.value()")) === again,
          ),
        buffers: () => ({ [file]: again }),
      });
    },
  );

  await check(
    "the line owns the keys: another file opened in its window under it",
    async () => {
      const file = "src/core/core4.ts";
      const other = "src/util/util4.ts";
      await ownsTheKeys({
        file,
        under: async () => {
          app.cli([other], paths.workspaceA);
        },
        settled: () =>
          until(
            "the other file in the window",
            async () =>
              (
                await inDocument("window.devhubEditorProbe.bufferPath()")
              )?.endsWith(other) === true &&
              (await inDocument("window.devhubEditorProbe.value()")) ===
                onDisk(other),
          ),
        buffers: () => ({ [file]: onDisk(file), [other]: onDisk(other) }),
      });
    },
  );

  await check(
    "the line owns the keys: typed while its window's file is still being read",
    async () => {
      const file = "src/util/util5.ts";
      await leavingNoLine(async () => {
        await inEditor("src/core/core5.ts");
        await inDocument("window.devhubEditorProbe.holdReads(), true");
        try {
          app.cli([file], paths.workspaceA);
          await until(
            "the file being read in the window",
            async () =>
              (
                await inDocument("window.devhubEditorProbe.bufferPath()")
              )?.endsWith(file) === true,
          );
          type(":echo xox");
          await sleep(300);
        } finally {
          await inDocument("window.devhubEditorProbe.releaseReads(), true");
        }
        await lineSays(
          "every key held for the read in the line",
          (now) => now.focused && now.text === "echo xox",
        );
        assert.equal(
          await inDocument("window.devhubEditorProbe.value()"),
          onDisk(file),
        );
        assert.equal(
          (await inDocument("window.devhubEditorProbe.buffer()")).modified,
          false,
          "nothing typed in the buffer",
        );
      });
    },
  );

  await check(
    "a line no window can take again is closed, and what was typed in it is the history's newest line",
    async () => {
      const file = "src/core/core1.ts";
      await inEditor(file);
      await leavingNoLine(async () => {
        type(":echo kept");
        await lineSays("the line typed", (now) => now.text === "echo kept");
        // Under the line, its engine runs a line of its own that asks
        // (`:s///c`): the question has the keys, and no window can open the
        // line again.
        await inDocument(
          `window.devhubEditorProbe.runUnderLine(${JSON.stringify("%s/e/E/gc")}), true`,
        );
        await until("the notice saying the line is kept", async () =>
          (await texts(NOTICES)).some(
            (one) => one.includes("echo kept") && one.includes("<Up>"),
          ),
        );
        await noLine();
        const asking = () =>
          inDocument(
            `document.querySelector(${JSON.stringify(EDITOR_QUESTION)}) !== null`,
          );
        await until("the question asked", asking);
        key("q");
        await until("the question answered", async () => !(await asking()));
        assert.equal(
          await inDocument("window.devhubEditorProbe.value()"),
          onDisk(file),
        );
        type(":");
        await lineSays("the next line, with the keys", (now) => now.focused);
        key("Up");
        await lineSays(
          "the kept line back, the newest of the history",
          (now) => now.text === "echo kept",
        );
      });
    },
  );

  await check(
    "keys typed in a line opened before the Editor's theme is worn are the line's, in order, and the Editor drawn after takes none",
    async () => {
      const file = "src/core/core0.ts";
      await inEditor(file);
      const session = await drawn();
      try {
        await session.send("Page.enable");
        await session.send("Page.addScriptToEvaluateOnNewDocument", {
          source:
            "window.devhubHoldTheme = (wear) => { window.devhubWearTheme = wear; };",
        });
        await session.send("Page.reload");
        await until("the document again, its theme come and held", () =>
          inDocument(
            `document.hasFocus() && typeof window.devhubWearTheme === "function" && document.querySelector("[data-region]") !== null`,
          ),
        );
        assert.equal(
          await inDocument(
            `getComputedStyle(document.documentElement).getPropertyValue("--devhub-editor-font")`,
          ),
          "",
          "the theme is not worn",
        );
        key("super+q");
        key("colon");
        type("open_settin");
        await sleep(500);
        await inDocument("window.devhubWearTheme(), true");
        await lineSays(
          "every key typed before the theme, in the line in order",
          (now) => now.focused && now.text === "open_settin",
        );
        await until("the Editor drawn again", () =>
          inDocument(
            `window.devhubEditorProbe?.bufferPath()?.endsWith(${JSON.stringify(file)}) === true && window.devhubEditorProbe.value() === ${JSON.stringify(onDisk(file))}`,
          ),
        );
        type("gs");
        await lineSays(
          "the keys after the Editor is drawn, the line's too",
          (now) => now.focused && now.text === "open_settings",
        );
        assert.equal(
          (await inDocument("window.devhubEditorProbe.buffer()")).modified,
          false,
          "nothing typed in the buffer",
        );
      } finally {
        session.close();
        await closeLine();
      }
    },
  );
} catch (error) {
  await run.threw(error);
} finally {
  run.end();
}
