// One binding table and one command line (`docs/keybindings.md`): DevHub
// from this checkout on the harness profile (`test/harness/app.mjs`), keys
// typed as a person types them (X input through `xdotool`, which goes where
// the window and Chromium have put the focus).
//
// - `<D-q>:` opens the command line: the Editor's component in insert mode,
//   its keys its own; a name that is no command comes back with why under
//   it; `<C-c>` closes it; `<Tab>` puts a name from the table in the line,
//   `<CR>` takes it and the next `<CR>` runs the command through the path
//   its key takes (Settings opens);
//   `<D-q>:` pressed in the Settings window brings the line to the front
//   with the keys.
// - There is one command line, and `:` and `<D-q>:` are two keys for it:
//   in the Editor they are one key — the same line (`CommandLine.tsx`) in
//   the same place (`lineLayer.ts`), the same markup, box and look, the
//   same menu completing alike (typing never selects, `<C-x><C-o>` opens the
//   menu with nothing selected, `<Tab>` selects and puts the item in the
//   line, `<C-e>` puts back what was typed, `<CR>` runs the line as it
//   reads), and the same effect: `<D-q>:w<CR>` writes the buffer. Outside
//   the Editor it is the same line in the same place, with no Editor to run
//   in: an Editor's command is refused with why under the line. One
//   history, whichever key and wherever; `@:` runs a DevHub line again as
//   it ran; a DevHub command's `--help` is the Editor's output buffer by
//   either key, and an info notice where there is no Editor.
// - A `global` binding to the person's own command (`user:` in
//   `commands.ts`) runs it with its `args`, the same from the Editor and
//   from the Sidebar; a binding to a command `commands.ts` does not have is
//   said.
// - The line owns the keys: an open's position set under it, its file read
//   again, another file opened in its window, its window's file still
//   being read (the probe's `holdReads`) — each key typed is in the line,
//   and the buffer is as it was. A line no window can take again is
//   closed with why, what was typed in it the newest of its history
//   (`<Up>`). Keys typed in a line opened before the Editor's theme is
//   worn (the document loaded again, its theme held back) are the line's,
//   in order, and the Editor drawn after takes none of them.
//
//   scripts/with-xvfb.sh node test/app/command-line.mjs   (after the build)
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  isShellDocument,
  startApp,
  installDevhub,
  terminalOrigin,
  freePort,
} from "../harness/app.mjs";
import { makeProfile } from "../harness/profile.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const root = mkdtempSync(join(tmpdir(), "dh-line-"));
const paths = makeProfile(root);
const port = await freePort();
// The person's own command, and two bindings in `global`: one to it, with
// its words, and one to a command the file does not register.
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
const app = await startApp(paths, {
  port,
  logPath: join(root, "app.log"),
  size: [1200, 800],
});

/** X input, as a person's keyboard gives it. */
const xdotool = (...args) =>
  execFileSync("xdotool", args, { env: process.env }).toString();
const type = (text) => xdotool("type", "--delay", "40", text);
const key = (...keys) => xdotool("key", "--delay", "60", ...keys);

/** One evaluation in a target's page. */
async function evaluate(url, expression) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  try {
    const answer = new Promise((resolve, reject) => {
      // A page that closes, or is too busy to answer, is no answer.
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
        else if (m.result.exceptionDetails)
          reject(new Error(JSON.stringify(m.result.exceptionDetails)));
        else resolve(m.result.result.value);
      };
    });
    ws.send(
      JSON.stringify({
        id: 1,
        method: "Runtime.evaluate",
        params: { expression, awaitPromise: true, returnByValue: true },
      }),
    );
    return await answer;
  } finally {
    ws.close();
  }
}

const targets = async () =>
  (await fetch(`http://127.0.0.1:${String(port)}/json/list`)).json();

/**
 * A CDP session on the window's document, kept open: what it registers
 * (a script run on each new document) lasts as long as it does.
 */
async function documentSession() {
  const document = (await targets()).find(isShellDocument);
  if (document === undefined) throw new Error("no window document");
  const ws = new WebSocket(document.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  let next = 0;
  const waiting = new Map();
  ws.onmessage = (event) => {
    const m = JSON.parse(event.data);
    const settle = waiting.get(m.id);
    if (settle === undefined) return;
    waiting.delete(m.id);
    if (m.error) settle.reject(new Error(JSON.stringify(m.error)));
    else settle.resolve(m.result);
  };
  return {
    send: (method, params = {}) =>
      new Promise((resolve, reject) => {
        next += 1;
        waiting.set(next, { resolve, reject });
        ws.send(JSON.stringify({ id: next, method, params }));
      }),
    close: () => {
      ws.close();
    },
  };
}

/** What the window's document answers, or `undefined` before it is there. */
async function inDocument(expression) {
  const document = (await targets()).find(isShellDocument);
  if (document === undefined) return undefined;
  return evaluate(document.webSocketDebuggerUrl, expression).catch(
    () => undefined,
  );
}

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

/** `until`, and at its timeout what DevHub says of the panes as well. */
async function untilWithPanes(what, cwd, check) {
  try {
    return await until(what, check);
  } catch (error) {
    const active = await inDocument(
      `(() => { const e = document.activeElement; return e === null ? "none" : e.tagName + "." + e.className + " in " + (e.closest(".region")?.dataset.region ?? "-") + "/" + (e.closest(".region")?.dataset.of ?? "-"); })()`,
    );
    throw new Error(
      `${error.message}; the keys are in ${String(active)}; ${panesAsDevHubSaysThem(cwd)}`,
    );
  }
}

async function until(what, check, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await sleep(250);
  }
}

/** Every page's text under `selector`, across the app's targets (a toast is in a window of its own). */
async function texts(selector) {
  const found = [];
  for (const target of await targets()) {
    if (target.type !== "page") continue;
    const got = await evaluate(
      target.webSocketDebuggerUrl,
      `[...document.querySelectorAll(${JSON.stringify(selector)})].map((n) => n.textContent)`,
    ).catch(() => []);
    found.push(...(got ?? []));
  }
  return found;
}
const notified = async (needle) =>
  (await texts(".toast-summary, .toast")).filter((t) => t.includes(needle))
    .length;

/**
 * The notice of `needle` put away by its chord: said again while it is up it
 * is the same notice, so only one that is gone can be seen to come again.
 */
async function putAway(needle) {
  key("super+q");
  key("shift+d");
  await until(
    `the notice of ${needle} put away`,
    async () => (await notified(needle)) === 0,
  );
}

/** `expression` in the Settings window, if it is open. */
async function inSettings(expression) {
  const settings = (await targets()).find(
    (t) => t.type === "page" && t.url.includes("settings"),
  );
  if (settings === undefined) return undefined;
  return evaluate(settings.webSocketDebuggerUrl, expression).catch(
    () => undefined,
  );
}
/**
 * Whether a menu row (its `aria-label`) offers the command `name`: a row
 * reads the command's name, then its title and kind, so the name is the
 * first part.
 */
const offers = (row, name) =>
  (row ?? "").split(", ")[0].split(" ").at(-1) === name;
/**
 * The command line as the person sees it, wherever it is: null when none is
 * up. What a test compares two entry points by: the layer it is in, its
 * markup, its box, its computed look, the line typed, the menu.
 */
const LINE = `(() => {
  const root = document.querySelector(".devhub-editor-cmdline");
  if (root === null) return null;
  const field = root.querySelector(".devhub-editor-cmdline-line");
  const box = field.getBoundingClientRect();
  // the line typed in: the one the field shows (the lines above are history)
  const current = [...root.querySelectorAll(".view-line")].find((l) => {
    const r = l.getBoundingClientRect();
    return r.top >= box.top - 1 && r.bottom <= box.bottom + 1;
  });
  const widget = root.querySelector(".suggest-widget.visible");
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
    lines: document.querySelectorAll(".devhub-editor-cmdline").length,
    component: root.className + " > " + [...root.querySelectorAll(":scope > .devhub-editor-cmdline-field > *")].map((n) => n.className.split(" ").filter((c) => c.startsWith("devhub-")).join(".")).join(" + "),
    rect: rect(root),
    fieldRect: rect(field),
    focused: field.contains(document.activeElement),
    inEditorRegion: root.closest("[data-region]") !== null,
    text: (current?.textContent ?? "").replace(/\\u00a0/g, " "),
    menu: rows.map((r) => r.getAttribute("aria-label")),
    selected: rows.filter((r) => r.classList.contains("focused")).map((r) => r.getAttribute("aria-label")),
    menus: document.querySelectorAll(".suggest-widget.visible").length,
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
const lineSays = async (what, check) => {
  let last;
  return until(what, async () => {
    const now = await line();
    last = now;
    return now !== null && now !== undefined && check(now) ? now : undefined;
  }).catch((error) => {
    const seen =
      last === null || last === undefined ? last : { ...last, look: undefined };
    throw new Error(`${String(error)}; the line: ${JSON.stringify(seen)}`);
  });
};
const noLine = () => until("no line", async () => (await line()) === null);

/** `<D-q>:`: the command line, with the keys. */
const open = async () => {
  key("super+q");
  key("colon");
  return lineSays("the command line, with the keys", (now) => now.focused);
};

/** A file in the Editor, the Editor with the keys, in normal mode. */
async function inEditor(file = "src/core/core0.ts") {
  app.cli([file], paths.workspaceA);
  await untilWithPanes("the Editor with the keys", paths.workspaceA, () =>
    inDocument(
      `document.hasFocus() && [...document.querySelectorAll(".region[data-of='editor']:not([data-hidden]) .view-lines")].some((el) => el.getBoundingClientRect().width > 0) && document.activeElement?.closest("[data-of='editor']") != null`,
    ),
  );
  key("Escape");
}

/** The keys on the Sidebar: no Editor has them. */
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

const failures = [];
async function test(name, run) {
  try {
    await run();
    console.log(`ok - ${name}`);
  } catch (error) {
    failures.push(name);
    console.log(`not ok - ${name}\n  ${String(error.stack ?? error)}`);
  }
}

try {
  await until("the window's document", () =>
    inDocument(`document.querySelector("[data-region]") !== null`),
  );

  /**
   * How soon a `<D-q>:` paints the line and shows the key typed right after
   * it (ms from each key, on the one clock both sides read). The page marks
   * each frame's first sight of the line and of the key.
   */
  async function timedOpen() {
    await inDocument(`(() => {
      const now = () => performance.timeOrigin + performance.now();
      window.__lineSeen = { drawn: undefined, painted: undefined, typed: undefined };
      if (window.__lineWatch) return true;
      window.__lineWatch = true;
      const frame = () => {
        const seen = window.__lineSeen;
        const root = document.querySelector(".devhub-editor-cmdline");
        const field = root?.querySelector(".devhub-editor-cmdline-line");
        // In the document (before its first paint): a wait before this is
        // the key's way to the document, one after it the drawing.
        if (seen.drawn === undefined && root) seen.drawn = now();
        if (seen.painted === undefined && field && field.querySelector(".view-lines")?.getBoundingClientRect().width > 0)
          seen.painted = now();
        if (seen.typed === undefined && field) {
          const box = field.getBoundingClientRect();
          const current = [...field.querySelectorAll(".view-line")].find((l) => {
            const r = l.getBoundingClientRect();
            return r.top >= box.top - 1 && r.bottom <= box.bottom + 1;
          });
          if (current?.textContent.includes("x")) seen.typed = now();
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
      paint: seen.painted - opened,
      typed: seen.typed - typed,
      drawn: seen.drawn - opened,
    };
  }

  await test("the first <D-q>: after start is as immediate as every later one: drawn, and the key after it typed in it", async () => {
    // After start: the tab's terminal has drawn (the document's
    // `terminal:first-paint` mark). Until then main and the document are
    // still starting, and a key typed then waits behind that work on its
    // way to the document, as no later key does: that wait is the start's,
    // not the first line's. A Workspace starts with nothing: it opened,
    // its terminal started as the person starts one.
    app.cli([paths.workspaceA], paths.workspaceA);
    app.cli(
      ["--tell", "pane", "tab", "new", "--workspace", paths.workspaceA],
      paths.workspaceA,
    );
    await until("the tab's terminal drawn, the start over", () =>
      inDocument(
        `performance.getEntriesByName("devhub:terminal:first-paint").length > 0`,
      ),
    );
    // The first open of the run, with nothing drawn by Monaco yet.
    const first = await timedOpen();
    const later = [];
    for (let i = 0; i < 5; i++) later.push(await timedOpen());
    const median = (pick) =>
      later.map(pick).sort((a, b) => a - b)[Math.floor(later.length / 2)];
    // The bound is the run's own later opens, measured on the same machine
    // in the same minute, so a busy machine slows both: twice their median,
    // and a frame (17 ms) for where in a frame each key fell.
    const said = JSON.stringify({ first, later });
    assert.ok(
      first.paint <= 2 * median((one) => one.paint) + 17,
      `the first line drawn as soon as the later ones: ${said}`,
    );
    assert.ok(
      first.typed <= 2 * median((one) => one.typed) + 17,
      `the key after the first <D-q>: shown as soon as after the later ones: ${said}`,
    );
  });

  await test("<D-q>: opens the command line, its keys its own", async () => {
    const opened = await open();
    assert.equal(opened.note.length, 0);
    type("frob");
    await lineSays("frob typed", (now) => now.text === "frob");
  });

  await test("a name that is no command comes back with why under it", async () => {
    key("Return");
    const again = await lineSays(
      "the line again",
      (now) => now.note.length > 0,
    );
    assert.deepEqual(again.note, ["frob というコマンドはありません"]);
    assert.equal(again.text, "frob");
    assert.equal(again.focused, true);
  });

  await test("<C-c> closes it, running nothing", async () => {
    key("ctrl+c");
    await noLine();
  });

  await test("a Japanese title is found by a word inside it", async () => {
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

  await test("<Tab> puts a name from the table in the line; <CR> takes it and the next <CR> runs it as its key does", async () => {
    await open();
    type("open_settin");
    key("Tab");
    const offered = await lineSays("the menu", (now) => now.menu.length > 0);
    assert.ok(
      offered.menu.some((row) => offers(row, "open_settings")),
      JSON.stringify(offered.menu),
    );
    // The item <Tab> selected is in the line. <CR> takes it: the menu
    // closes and nothing runs; the next <CR> runs the line.
    await lineSays("the name completed", (now) => now.text === "open_settings");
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
  });

  await test("<D-q>: in the Settings window: the line comes to the front with the keys", async () => {
    await open();
    type("frob");
    await lineSays("frob typed in the line", (now) => now.text === "frob");
    key("ctrl+c");
    await noLine();
    // Settings closed, for the cases after this one.
    await inSettings("setTimeout(() => window.close(), 0), true");
    await until("the Settings window closed", async () =>
      (await targets()).every(
        (t) => !(t.type === "page" && t.url.includes("settings")),
      ),
    );
  });

  await test("a global binding runs the person's command with its args, from the Editor and from the Sidebar", async () => {
    await inEditor();
    const before = await notified("hello from a key");
    key("ctrl+F7");
    await until(
      "the command's notice",
      async () => (await notified("hello from a key")) > before,
    );
    // The keyboard on the Sidebar, by name: the same key, the same command.
    await onSidebar();
    await putAway("hello from a key");
    key("ctrl+F7");
    await until(
      "the command's notice again",
      async () => (await notified("hello from a key")) > 0,
    );
  });

  await test("a binding to a command commands.ts does not have is said", async () => {
    key("ctrl+F8");
    await until(
      "the refusal said",
      async () => (await notified("nope")) > 0,
    ).catch(async (error) => {
      // What was said instead, for whoever reads the failure.
      throw new Error(
        `${error.message}; the notices: ${JSON.stringify(await texts(".toast"))}`,
      );
    });
  });

  /**
   * The settled completion behaviour, on the line that is up, and what it
   * showed at each step (to compare two entry points by).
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
    // <C-x><C-o> opens the menu: nothing selected, nothing put in the line
    // (<C-n> with no menu is the history's next row)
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
    // <Tab> selects: the item is in the line
    key("Tab");
    now = await on(
      "an item selected, in the line",
      (n) => n.selected.length === 1 && n.text === "open_settings",
    );
    assert.equal(now.menus, 1);
    // <C-e> puts back what was typed
    key("ctrl+e");
    await on(
      "what was typed, back",
      (n) => n.text === "open_settin" && n.menu.length === 0,
    );
    // typing never selects; <CR> runs the line as it reads
    type("gs");
    now = await on("typed to the end", (n) => n.text === "open_settings");
    assert.deepEqual(now.selected, []);
    key("Return");
    await noLine();
    await until("the Settings window, with the keys", () =>
      inSettings("document.hasFocus()"),
    );
    await inSettings("setTimeout(() => window.close(), 0), true");
    await until("the Settings window closed", async () =>
      (await targets()).every(
        (t) => !(t.type === "page" && t.url.includes("settings")),
      ),
    );
    return seen;
  }

  /** Two lines' steps: the same layer, markup, box, look, text and menu at each. */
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

  await test("in the Editor, : and <D-q>: are one key: the same line, in the same place, the same look and menu", async () => {
    await inEditor();
    type(":");
    const colon = await completes();
    await inEditor();
    key("super+q");
    key("colon");
    const prefixed = await completes();
    same(colon, prefixed, ": and <D-q>: in the Editor");
    // The menu was drawn, and in the Editor's look: its rows in the code's
    // font, the line's (`docs/design-language.md`, "Completion menu").
    const shown = colon.find((one) => one.look.row !== null);
    assert.ok(shown !== undefined);
    assert.equal(shown.look.row.fontFamily, shown.look.line.fontFamily);
    // Outside the Editor, the same line in the same place.
    await onSidebar();
    await open();
    const outside = await completes();
    same(colon, outside, ": in the Editor and <D-q>: on the Sidebar");
  });

  await test("<D-q>:w<CR> in the Editor writes the buffer, as :w<CR> does", async () => {
    const file = join(paths.workspaceA, "src", "core", "core1.ts");
    await inEditor("src/core/core1.ts");
    type("ggOwritten by the prefix");
    key("Escape");
    key("super+q");
    key("colon");
    await lineSays("the line, with the keys", (now) => now.focused);
    type("w");
    key("Return");
    await until("the file written", () =>
      readFileSync(file, "utf8").startsWith("written by the prefix\n"),
    );
    await noLine();
    // And :w the same: the Editor's command in the Editor, by either key.
    type("ggOwritten by the colon");
    key("Escape");
    type(":w");
    key("Return");
    await until("the file written again", () =>
      readFileSync(file, "utf8").startsWith("written by the colon\n"),
    );
  });

  await test("the line runs in the page with the keys: an Editor window's Editor, else none", async () => {
    const file = join(paths.workspaceA, "src", "core", "core2.ts");
    // From the Sidebar: the keys leave it with the file's open, and go
    // on with the tree's focus (they used to stay where the open put
    // them, the tree's mark on another pane).
    await onSidebar();
    await inEditor("src/core/core2.ts");
    // The Workspace on screen: the file opened in it.
    const workspace = await until("the Workspace on screen", () =>
      inDocument(
        `new Promise((heard) => window.devhub.onSnapshot(heard)).then((s) => s.selection.context.workspaceId)`,
      ),
    );
    const act = (words) =>
      inDocument(
        `window.devhub.paneAct(${JSON.stringify(workspace)}, ${JSON.stringify(words)}).then(() => true)`,
      );
    /** The place of `of` the tree on screen draws, by its id. */
    const paneOf = (of) =>
      inDocument(
        `[...document.querySelectorAll(".region[data-region='page']:not([data-hidden]) .pane-page[data-of='${of}']")].map((one) => one.dataset.pane)`,
      );
    const focusedIs = (of) =>
      until(`the ${of} with the keys`, () =>
        inDocument(
          `document.querySelector(".region[data-region='page']:not([data-hidden]) .pane-page[data-focused]")?.dataset.of === "${of}"`,
        ),
      );
    // The window the file opened in (beside what the tab showed, never in
    // its place): the one with the keys.
    await focusedIs("editor");
    const window = await inDocument(
      `document.querySelector(".region[data-region='page']:not([data-hidden]) .pane-page[data-focused]")?.dataset.pane`,
    );
    const windows = (await paneOf("editor")).length;
    // A terminal beside the window, with the keys: gone to at the end.
    await act(["split", "right", "--focus"]);
    await focusedIs("terminal");
    const first = await inDocument(
      `document.querySelector(".region[data-region='page']:not([data-hidden]) .pane-page[data-focused]")?.dataset.pane`,
    );
    assert.ok(first, "the terminal beside the window");
    await until("the terminal with the keys", () =>
      inDocument(
        `document.activeElement?.closest(".pane-page[data-of='terminal']") != null`,
      ),
    );
    // The Editor's command, refused with why: no Editor has the keys.
    await open();
    type("write");
    key("Return");
    const refused = await lineSays(
      "refused with why",
      (now) => now.note.length > 0,
    );
    assert.deepEqual(refused.note, [
      "write はエディタのコマンドです: ここにエディタはありません",
    ]);
    key("ctrl+c");
    await noLine();
    // A DevHub command runs.
    const before = await notified("hello from a terminal");
    await open();
    type("user:hello from a terminal");
    key("Return");
    await until(
      "the command's notice",
      async () => (await notified("hello from a terminal")) > before,
    );
    await noLine();
    // The window again, by the tree: its Editor's line, its buffer.
    assert.ok(window, "the Editor window's place");
    await act(["focus", window]);
    await focusedIs("editor");
    await until("the window's frame with the keys", () =>
      inDocument(
        `document.activeElement?.closest("[data-of='editor']") != null`,
      ),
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
    // And an Editor command that lays windows out: a window beside it.
    await open();
    type("vs");
    key("Return");
    await until(
      "a window more",
      async () => (await paneOf("editor"))?.length === windows + 1,
    );
    await noLine();
    // That window closed again, for what follows.
    await open();
    type("close");
    key("Return");
    await until(
      "the windows as they were",
      async () => (await paneOf("editor"))?.length === windows,
    );
    // A move in the tree typed on the Sidebar takes the keys along.
    await onSidebar();
    await open();
    type(`pane focus ${first}`);
    key("Return");
    await until("the first terminal's mark", () =>
      inDocument(
        `document.querySelector(".region[data-region='page']:not([data-hidden]) .pane-page[data-focused]")?.dataset.pane === "${first}"`,
      ),
    );
    await until("the first terminal with the keys", () =>
      inDocument(
        `document.activeElement?.closest(".pane-page")?.dataset.pane === "${first}"`,
      ),
    );
  });

  await test("<D-q>V, S and C open the same as the pane with the keys: from an Editor window a window on its buffer, from a terminal a terminal in its folder", async () => {
    /** The panes the tree on screen draws: id, kind, box, the mark. */
    const panes = () =>
      inDocument(
        `[...document.querySelectorAll(".region[data-region='page']:not([data-hidden]) .pane-page")].map((one) => { const box = one.getBoundingClientRect(); return { id: one.dataset.pane, of: one.dataset.of, focused: one.dataset.focused !== undefined, left: Math.round(box.left), top: Math.round(box.top), right: Math.round(box.right), bottom: Math.round(box.bottom) }; })`,
      );
    /** `check` of the panes once nothing of them moves: panes that make room glide there. */
    const atRest = (what, check) => {
      let last = "";
      return until(what, async () => {
        const now = await panes();
        const said = JSON.stringify(now);
        const still = said === last;
        last = said;
        return still && now !== undefined && check(now) ? now : undefined;
      });
    };
    /** `<D-q>` and a key: the one more pane it opened, with the mark. */
    const opens = async (stroke, what) => {
      const before = await atRest(
        `the panes at rest before ${what}`,
        () => true,
      );
      const from = before.find((one) => one.focused);
      assert.ok(from, `a pane with the keys before ${what}`);
      key("super+q");
      key(stroke);
      const after = await atRest(what, (now) => {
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
    /** `<D-q>x`: the pane with the keys closed. */
    const closes = async (what) => {
      const count = (await panes()).length;
      key("super+q");
      key("x");
      await until(what, async () => (await panes())?.length === count - 1);
    };
    const origin = async (id) => (await panes()).find((one) => one.id === id);

    // From an Editor window.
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
    // `V` follows the tree's one rule for a split (`docs/design-language.md`):
    // to the right, the row's panes sharing its width evenly, while each
    // keeps 240; stacked under the pane once one would not. Both are met
    // here: this window's row has room for one more, and then for none.
    const LEAST = 240;
    // A pane's cells round its share: within a cell or two of the line
    // either answer is the rule's.
    const NEAR = 24;
    /** Where `V` put the pane it made: "right" or "under", as the rule says for the row it was asked in. */
    const placedByRule = (split) => {
      const row = split.before.filter(
        (one) => one.top === split.from.top && one.bottom === split.from.bottom,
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
    // A tab of its own: nothing of the old tab is drawn; `:tabnew`'s empty buffer.
    const tab = await opens("C", "an Editor window in a new tab");
    assert.equal(tab.made.of, "editor");
    assert.deepEqual(
      tab.after.map((one) => one.id),
      [tab.made.id],
    );
    await until("an empty buffer", async () => (await text()) !== buffer);
    // `<D-q>X` closes the tab: the old one again, its panes as they were.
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

    // From a terminal, in a folder it went to.
    const folder = join(paths.workspaceA, "src");
    const said = join(paths.root, "same-folder");
    const first = (await panes()).find((one) => one.of === "terminal");
    assert.ok(first, "a terminal of the tab");
    await open();
    type(`pane focus ${first.id}`);
    key("Return");
    await until("the terminal with the keys", () =>
      inDocument(
        `document.activeElement?.closest(".pane-page")?.dataset.pane === "${first.id}"`,
      ),
    );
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
    // Right of it or under it, as its width says (this tab is crowded).
    placedByRule(beside);
    await until("the new terminal with the keys", () =>
      inDocument(
        `document.activeElement?.closest(".pane-page")?.dataset.pane === "${beside.made.id}"`,
      ),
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
      inDocument(
        `document.activeElement?.closest(".pane-page")?.dataset.pane === "${tabbed.made.id}"`,
      ),
    );
    assert.equal(await pwd("tab", "the tab's terminal's folder"), folder);
    // Alone in its tab the terminal has the room: to the right.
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
  });

  await test("<D-q>v asks what opens to the right in the one picker: a row for each thing that can be made, an Agent of each profile among them, listed to the CLI, which picks none of them from outside the person's terminal", async () => {
    /** `devhub --tell pane …`, saying it is a terminal of DevHub's: it is in none. */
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
    // A terminal, the profile's Agent as a row of its own (no second
    // question), an Editor window; then what a pane may show again.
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
  });

  await test("the file tree is made as any page, from the new-page picker: left of a terminal alone in its tab; a file chosen opens in a new pane right of it", async () => {
    const panes = () =>
      inDocument(
        `[...document.querySelectorAll(".region[data-region='page']:not([data-hidden]) .pane-page")].map((one) => { const box = one.getBoundingClientRect(); return { id: one.dataset.pane, of: one.dataset.of, focused: one.dataset.focused !== undefined, left: Math.round(box.left), right: Math.round(box.right), height: Math.round(box.height), tree: one.querySelector(".devhub-editor-tree") !== null }; })`,
      );
    // The Workspace on screen and a file of its folder.
    const root = await until("the Workspace's folder", () =>
      inDocument(
        `new Promise((heard) => window.devhub.onSnapshot(heard)).then((s) => s.workspaces.find((one) => one.id === s.selection.context.workspaceId)?.root)`,
      ),
    );
    const name = "tree-chosen.txt";
    writeFileSync(join(root, name), "chosen in the tree\n");
    // A tab of its own with a terminal alone.
    const first = (await panes()).find((one) => one.of === "terminal");
    assert.ok(first, "a terminal of the tab");
    await open();
    type(`pane focus ${first.id}`);
    key("Return");
    await until("the terminal with the keys", () =>
      inDocument(
        `document.activeElement?.closest(".pane-page")?.dataset.pane === "${first.id}"`,
      ),
    );
    key("super+q");
    key("C");
    const alone = await until("a tab of one terminal", async () => {
      const now = await panes();
      return now?.length === 1 && now[0].of === "terminal" && now[0].focused
        ? now[0]
        : undefined;
    });
    // The tree: left of the terminal, as tall, with the keys. It is a row
    // of the one new-page picker (`<D-q>v`'s, here split to the left).
    await open();
    type("pane split left --choose --focus");
    key("Return");
    await until("the new-page picker's file tree row", () =>
      inDocument(
        `[...document.querySelectorAll(".picker-label")].some((one) => one.getClientRects().length > 0 && one.textContent === "ファイルツリー")`,
      ),
    );
    type("File Tree");
    key("Return");
    // The panes glide to their places (`docs/pane-motion.md`): the tree is
    // at the left edge once the terminal has stopped where it goes.
    let before;
    const shown = await until(
      "the tree at the left edge, at rest",
      async () => {
        const now = await panes();
        const tree = now?.find((one) => one.tree);
        if (now?.length !== 2 || !tree?.focused) return undefined;
        const places = JSON.stringify(now.map((one) => [one.left, one.right]));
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
    // The file, by the tree's filter, opens in a new pane right of the tree.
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
      return now?.length === 3 && window?.focused ? { now, window } : undefined;
    });
    assert.ok(
      opened.window.left >= opened.now.find((one) => one.tree).right - 2,
      `right of the tree: ${JSON.stringify(opened.now)}`,
    );
    await untilWithPanes("the file's text", root, () =>
      inDocument(
        `[...document.querySelectorAll(".region:not([data-hidden]) .view-lines")].some((one) => one.textContent.replace(/\\u00a0/g, " ").includes("chosen in the tree"))`,
      ),
    );
    // The tab closed, for what follows.
    key("super+q");
    key("X");
    await until("the first tab again", async () =>
      (await panes())?.some((one) => one.id === first.id),
    );
  });

  await test("devhub <file> typed in a terminal opens it over that terminal and waits; :q shows the terminal again and the command exits; EDITOR=devhub writes a commit message", async () => {
    const panes = () =>
      inDocument(
        `[...document.querySelectorAll(".region[data-region='page']:not([data-hidden]) .pane-page")].map((one) => ({ id: one.dataset.pane, of: one.dataset.of, focused: one.dataset.focused !== undefined }))`,
      );
    const root = await until("the Workspace's folder", () =>
      inDocument(
        `new Promise((heard) => window.devhub.onSnapshot(heard)).then((s) => s.workspaces.find((one) => one.id === s.selection.context.workspaceId)?.root)`,
      ),
    );
    const name = "over-terminal.txt";
    const exit = join(root, "over-terminal.exit");
    writeFileSync(join(root, name), "opened over the terminal\n");
    rmSync(exit, { force: true });
    // A tab of its own with a terminal alone, the keys in it.
    const first = (await panes()).find((one) => one.of === "terminal");
    assert.ok(first, "a terminal of the tab");
    await open();
    type(`pane focus ${first.id}`);
    key("Return");
    await until("the terminal with the keys", () =>
      inDocument(
        `document.activeElement?.closest(".pane-page")?.dataset.pane === "${first.id}"`,
      ),
    ).catch(async (error) => {
      // Where the keys are instead, for whoever reads the failure.
      throw new Error(
        `${error.message}; wanted ${first.id}; the keys: ${await inDocument(
          `(() => { const a = document.activeElement; return (a?.tagName ?? "none") + "." + (a?.className ?? "") + " in pane " + (a?.closest(".pane-page")?.dataset.pane ?? "none") + "; line: " + (document.querySelector(".devhub-editor-cmdline") !== null) + "; notes: " + [...document.querySelectorAll(".devhub-editor-cmdline-note, .toast")].map((n) => n.textContent).join(" | "); })()`,
        )}; panes: ${JSON.stringify(await panes())}`,
      );
    });
    key("super+q");
    key("C");
    const alone = await until("a tab of one terminal", async () => {
      const now = await panes();
      return now?.length === 1 && now[0].of === "terminal" && now[0].focused
        ? now[0]
        : undefined;
    });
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
          now?.length === 1 && now[0].id === alone.id && now[0].focused === true
        );
      });
    // `devhub` on the terminal's PATH, as a person has it from "Install
    // 'devhub' command in PATH" (the harness has none: without it the shell
    // says 127 and nothing opens), and the terminal in the Workspace's
    // folder (the tab's terminal opened in the folder of the one before it,
    // wherever that one went).
    const bin = join(paths.root, "bin");
    installDevhub(bin, app.userData);
    type(`export PATH=${bin}:$PATH; cd ${root}`);
    key("Return");
    // What gives a permission is taken from the terminal the person typed it
    // in, and from nowhere else.
    const access = join(root, "over-terminal.access");
    rmSync(access, { force: true });
    type(
      `devhub --tell pane access self --run on; echo $? > over-terminal.access`,
    );
    key("Return");
    await until("the terminal's grant turned on from it", () =>
      existsSync(access) ? readFileSync(access, "utf8").trim() === "0" : false,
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
    // The file, typed in the terminal: an Editor window in the terminal's
    // place, the command still waiting.
    type(`devhub ${name}; echo $? > over-terminal.exit`);
    key("Return");
    await overTerminal("the file over the terminal");
    await untilWithPanes("the file's text", root, () =>
      inDocument(
        `[...document.querySelectorAll(".region:not([data-hidden]) .view-lines")].some((one) => one.textContent.replace(/\\u00a0/g, " ").includes("opened over the terminal"))`,
      ),
    );
    assert.equal(existsSync(exit), false, "the command waits for the window");
    // `:q`: the terminal again, with the keys, and the command over.
    type(":q");
    key("Return");
    await terminalBack("the terminal back in its place");
    await until("the command's exit status", () =>
      existsSync(exit) ? readFileSync(exit, "utf8").trim() === "0" : false,
    );
    // EDITOR=devhub: git waits on the window and takes what was written.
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
  });

  await test("one history: a line typed after either key is recalled after the other, in the Editor and outside it", async () => {
    await inEditor();
    type(":");
    await lineSays("the line", (now) => now.focused);
    type("user:hello by colon");
    key("Return");
    await noLine();
    key("super+q");
    key("colon");
    await lineSays("the line", (now) => now.focused);
    // The lines run before are the rows under the line, the newest
    // first: <Down> chooses the first and <Tab> puts it in the line.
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
  });

  await test("outside the Editor: the Editor's commands are named, and refused with why", async () => {
    await onSidebar();
    await open();
    type("setl");
    key("Tab");
    await lineSays("the Editor's command named", (now) =>
      now.menu.some((row) => offers(row, "setlanguage")),
    );
    key("ctrl+e");
    key("ctrl+u");
    type("write");
    key("Return");
    const refused = await lineSays(
      "refused with why",
      (now) => now.note.length > 0,
    );
    assert.deepEqual(refused.note, [
      "write はエディタのコマンドです: ここにエディタはありません",
    ]);
    assert.equal(refused.text, "write");
    key("ctrl+c");
    await noLine();
  });

  await test("@: after a DevHub command runs it again, as it ran", async () => {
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
  });

  await test("a DevHub command's --help: the Editor's output buffer by either key, an info notice where there is no Editor", async () => {
    await inEditor();
    const windows = () => inDocument("window.devhubEditorProbe.windows()");
    const usageBy = async (opening) => {
      const before = await windows();
      opening();
      await lineSays("the Editor's line", (now) => now.focused);
      type("open_settings --help");
      key("Return");
      let seen;
      const output = await until("the usage in an output window", async () => {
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
      }).catch(async (error) => {
        const shown = {
          windows: seen?.windows.map((one) => one.status?.name),
          line: seen?.line,
          notices: await texts(".toast-summary, .toast"),
        };
        throw new Error(`${String(error)}: ${JSON.stringify(shown)}`);
      });
      // The focus stays where the line was typed; nothing ran.
      assert.equal(
        output.find((one) => one.current)?.value,
        before.find((one) => one.current)?.value,
        "the window the line was typed in keeps the focus",
      );
      assert.ok(
        (await targets()).every(
          (t) => !(t.type === "page" && t.url.includes("settings")),
        ),
        "--help runs nothing",
      );
      const usage = output.find(
        (one) => !one.current && one.value?.includes("open_settings"),
      )?.value;
      // The output window closed again, for the next.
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
    // No Editor to show it in: the usage is an info notice, and the line
    // is closed (nothing is said under it).
    await until("the usage as a notice", async () =>
      (await texts(".toast-detail")).some((text) => text === byColon),
    ).catch(async (error) => {
      throw new Error(
        `${String(error)}: ${JSON.stringify({ usage: byColon, notices: await texts(".toast-detail") })}`,
      );
    });
    await noLine();
  });

  /**
   * The line owns the keys (`docs/keybindings.md` "It owns the keys"):
   * `:` and some keys, then `under` happens to the Editor beneath the line
   * (a position set, a reload, another file, a read finishing), then more
   * keys. Every key is the line's, and none is the buffer's: in normal mode
   * ` xox` would move and delete. `buffers`: what the window's buffer holds
   * after, by its path in the workspace.
   */
  async function ownsTheKeys(ordering) {
    await leavingNoLine(() => keysOwned(ordering));
  }
  /** `run`, and then no line left open for the next test: `run`'s failure first. */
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
  /** A line a failed test left open, closed for the next. */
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
    // The window's buffer, wherever the line was left with it.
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

  await test("the line owns the keys: an open's position set under it", async () => {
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
  });

  await test("the line owns the keys: its file read again under it", async () => {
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
  });

  await test("the line owns the keys: another file opened in its window under it", async () => {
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
  });

  await test("the line owns the keys: typed while its window's file is still being read", async () => {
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
  });

  await test("a line no window can take again is closed, and what was typed in it is the history's newest line", async () => {
    const file = "src/core/core1.ts";
    await inEditor(file);
    await leavingNoLine(async () => {
      type(":echo kept");
      await lineSays("the line typed", (now) => now.text === "echo kept");
      // Under the line, its engine runs a line of its own that asks
      // (`:s///c`): the question has the keys, no window can open the line
      // again (`keepLine`).
      await inDocument(
        `window.devhubEditorProbe.runUnderLine(${JSON.stringify("%s/e/E/gc")}), true`,
      );
      await until("the notice saying the line is kept", async () =>
        (await texts(".toast-summary, .toast")).some(
          (one) => one.includes("echo kept") && one.includes("<Up>"),
        ),
      );
      await noLine();
      // The question asked under it is answered: nothing replaced.
      const asking = () =>
        inDocument(
          `document.querySelector(".devhub-editor-question") !== null`,
        );
      await until("the question asked", asking);
      key("q");
      await until("the question answered", async () => !(await asking()));
      assert.equal(
        await inDocument("window.devhubEditorProbe.value()"),
        onDisk(file),
      );
      // The next line has it back, the newest of the history.
      type(":");
      await lineSays("the next line, with the keys", (now) => now.focused);
      // As the notice said: `<Up>` recalls the line typed before.
      key("Up");
      await lineSays(
        "the kept line back, the newest of the history",
        (now) => now.text === "echo kept",
      );
    });
  });

  // Last: the document is loaded again, its look held back.
  await test("keys typed in a line opened before the Editor's theme is worn are the line's, in order, and the Editor drawn after takes none", async () => {
    // A file in the Editor: the document loaded again draws it again, once
    // the theme is worn, while the line is open.
    const file = "src/core/core0.ts";
    await inEditor(file);
    const session = await documentSession();
    try {
      // A script on each new document holds the theme back, and the
      // document is loaded again.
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
