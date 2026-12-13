// One binding table and one command line (`docs/keybindings.md`): DevHub
// from this checkout on the harness profile (`test/harness/app.mjs`), keys
// typed as a person types them (X input through `xdotool`, which goes where
// the window and Chromium have put the focus).
//
// - `<D-q>:` opens the command line: the Editor's component in insert mode,
//   its keys its own; a name that is no command comes back with why under
//   it; `<C-c>` closes it; `<Tab>` puts a name from the table in the line,
//   and one `<CR>` runs the command through the path its key takes (Settings opens);
//   `<D-q>:` pressed in the Settings window brings the line to the front
//   with the keys.
// - The Editor's `:` and `<D-q>:` are one command line: the same component
//   (`editor/page/CommandLine.tsx`) and the same completion menu (Monaco's
//   suggest widget inside it), drawn in the same fonts and colours, whose
//   completion behaves the same: typing never selects, `<C-n>` opens the
//   menu with nothing selected, `<Tab>` selects and puts the item in the
//   line, `<C-e>` puts back what was typed, `<CR>` runs the line as it
//   reads. Both name DevHub's commands and the Editor's; with no Editor
//   (the sheet) an Editor's command is refused with why under the line.
// - A `global` binding to the person's own command (`user:` in
//   `commands.ts`) runs it with its `args`, the same from the Editor and
//   from the Sidebar; a binding to a command `commands.ts` does not have is
//   said.
//
//   scripts/with-xvfb.sh node test/app/command-line.mjs   (after the build)
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { startApp } from "../harness/app.mjs";
import { makeProfile } from "../harness/profile.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const root = mkdtempSync(join(tmpdir(), "dh-line-"));
const paths = makeProfile(root);
const port = 9400 + Math.floor(Math.random() * 400);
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

/** What the window's document answers, or `undefined` before it is there. */
async function inDocument(expression) {
  const document = (await targets()).find(
    (t) => t.type === "page" && t.url.includes("index.html"),
  );
  if (document === undefined) return undefined;
  return evaluate(document.webSocketDebuggerUrl, expression).catch(
    () => undefined,
  );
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

/** The command line's sheet as the person sees it, or null when none is up. */
const SHEET = `(() => {
  const sheet = document.querySelector(".command-line-sheet");
  if (sheet === null) return null;
  const lines = [...sheet.querySelectorAll(".view-line")].map((l) => l.textContent.replace(/\\u00a0/g, " "));
  return {
    focused: document.activeElement?.closest(".command-line-sheet") !== null,
    lines,
    note: [...sheet.querySelectorAll(".devhub-editor-cmdline-note")].map((n) => n.textContent),
    suggest: [...document.querySelectorAll(".suggest-widget.visible .monaco-list-row")].map((r) => r.getAttribute("aria-label") ?? r.textContent),
  };
})()`;
const sheet = () => inDocument(SHEET);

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
const open = async () => {
  key("super+q");
  key("colon");
  return until("the command line", async () => {
    const now = await sheet();
    return now?.focused === true ? now : undefined;
  });
};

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

  await test("<D-q>: opens the command line, its keys its own", async () => {
    const opened = await open();
    assert.equal(opened.note.length, 0);
    type("frob");
    await until("frob typed", async () =>
      (await sheet())?.lines.includes("frob"),
    );
  });

  await test("a name that is no command comes back with why under it", async () => {
    key("Return");
    const again = await until("the line again", async () => {
      const now = await sheet();
      return now?.note.length ? now : undefined;
    });
    assert.deepEqual(again.note, ["frob is no command"]);
    assert.ok(again.lines.includes("frob"), JSON.stringify(again.lines));
    assert.equal(again.focused, true);
  });

  await test("<C-c> closes it, running nothing", async () => {
    key("ctrl+c");
    await until("no sheet", async () => (await sheet()) === null);
  });

  await test("<Tab> puts a name from the table in the line; one <CR> runs it as its key does", async () => {
    await open();
    type("open_settin");
    key("Tab");
    const offered = await until("the menu", async () => {
      const now = await sheet();
      return now?.suggest.length ? now : undefined;
    });
    assert.ok(
      offered.suggest.some((row) => row.includes("open_settings")),
      JSON.stringify(offered.suggest),
    );
    // The item <Tab> selected is in the line: one <CR> runs it.
    await until("the name completed", async () =>
      (await sheet())?.lines.includes("open_settings"),
    );
    key("Return");
    await until("no sheet", async () => (await sheet()) === null);
    await until("the Settings window, with the keys", () =>
      inSettings("document.hasFocus()"),
    );
  });

  await test("<D-q>: in the Settings window: the line comes to the front with the keys", async () => {
    await open();
    type("frob");
    await until("frob typed in the line", async () =>
      (await sheet())?.lines.includes("frob"),
    );
    key("ctrl+c");
    await until("no sheet", async () => (await sheet()) === null);
    // Settings closed, for the cases after this one.
    await inSettings("setTimeout(() => window.close(), 0), true");
    await until("the Settings window closed", async () =>
      (await targets()).every(
        (t) => !(t.type === "page" && t.url.includes("settings")),
      ),
    );
  });

  await test("a global binding runs the person's command with its args, from the Editor and from the Sidebar", async () => {
    // A file opened: the Editor shown, and the keys in it.
    app.cli(["src/core/core0.ts"], paths.workspaceA);
    await until("the Editor showing the file, with the keys", () =>
      inDocument(
        `document.hasFocus() && [...document.querySelectorAll(".region[data-region='editor']:not([data-hidden]) .view-lines")].some((el) => el.getBoundingClientRect().width > 0) && document.activeElement?.closest("[data-region='editor']") != null`,
      ),
    );
    const before = await notified("hello from a key");
    key("ctrl+F7");
    await until(
      "the command's notice",
      async () => (await notified("hello from a key")) > before,
    );
    // The keyboard on the Sidebar, by name: the same key, the same command.
    await open();
    type("focus_sidebar");
    key("Return");
    await until("the Sidebar's keyboard", () =>
      inDocument(
        `document.activeElement?.closest("[data-region='sidebar']") != null`,
      ),
    );
    const second = await notified("hello from a key");
    key("ctrl+F7");
    await until(
      "the command's notice again",
      async () => (await notified("hello from a key")) > second,
    );
  });

  await test("a binding to a command commands.ts does not have is said", async () => {
    key("ctrl+F8");
    await until("the refusal said", async () => (await notified("nope")) > 0);
  });

  /** The command line as the person sees it, wherever it is: null when none is up. */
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
      return { fontFamily: s.fontFamily, fontSize: s.fontSize, color: s.color, background: s.backgroundColor };
    };
    return {
      inSheet: root.closest(".command-line-sheet") !== null,
      component: root.className + " > " + [...root.querySelectorAll(":scope > .devhub-editor-cmdline-field > *")].map((n) => n.className.split(" ").filter((c) => c.startsWith("devhub-")).join(".")).join(" + "),
      focused: field.contains(document.activeElement),
      text: (current?.textContent ?? "").replace(/\\u00a0/g, " "),
      menu: rows.map((r) => r.getAttribute("aria-label")),
      selected: rows.filter((r) => r.classList.contains("focused")).map((r) => r.getAttribute("aria-label")),
      menus: document.querySelectorAll(".suggest-widget.visible").length,
      look: {
        line: look(current),
        root: look(root),
        row: look(widget?.querySelector(".monaco-list-row .main")),
        widget: look(widget),
      },
      note: [...root.querySelectorAll(".devhub-editor-cmdline-note")].map((n) => n.textContent),
    };
  })()`;
  const line = () => inDocument(LINE);
  const lineSays = (what, check) =>
    until(what, async () => {
      const now = await line();
      return now !== null && now !== undefined && check(now) ? now : undefined;
    });

  /**
   * The settled completion behaviour, on the line that is up, and what it
   * showed at each step (to compare the two entry points by).
   */
  async function completes(inSheet) {
    const seen = [];
    const on = (what, check) =>
      lineSays(what, (now) => now.inSheet === inSheet && check(now)).then(
        (now) => {
          seen.push({ ...now, inSheet: undefined });
          return now;
        },
      );
    await on("the line open, with the keys", (now) => now.focused);
    type("open_settin");
    await on(
      "typed",
      (now) => now.text === "open_settin" && now.menu.length === 0,
    );
    // <C-n> opens the menu: nothing selected, nothing put in the line
    key("ctrl+n");
    let now = await on("the menu, nothing selected", (n) => n.menu.length > 0);
    assert.deepEqual(now.selected, [], JSON.stringify(now));
    assert.equal(now.text, "open_settin");
    assert.ok(
      now.menu.some((row) => row.startsWith("open_settings")),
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
    await until("no line", async () => (await line()) === null);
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

  await test("the Editor's : and <D-q>: are one command line, one completion menu, completing alike", async () => {
    app.cli(["src/core/core0.ts"], paths.workspaceA);
    await until("the Editor with the keys", () =>
      inDocument(
        `document.hasFocus() && document.activeElement?.closest("[data-region='editor']") != null`,
      ),
    );
    key("Escape");
    type(":");
    const inEditor = await completes(false);
    // The Editor again has the keys after Settings closed: <D-q>: is the sheet.
    await until("the window, with the keys", () =>
      inDocument("document.hasFocus()"),
    );
    key("super+q");
    key("colon");
    const inSheet = await completes(true);
    // The same component, the same menu, the same steps, the same look.
    assert.equal(inEditor.length, inSheet.length);
    for (let i = 0; i < inEditor.length; i++) {
      const [a, b] = [inEditor[i], inSheet[i]];
      assert.equal(a.component, b.component);
      assert.equal(a.text, b.text);
      assert.deepEqual(a.menu, b.menu);
      assert.deepEqual(a.selected, b.selected);
      assert.deepEqual(
        a.look.line,
        b.look.line,
        `step ${String(i)}: the line's font`,
      );
      assert.deepEqual(
        a.look.row,
        b.look.row,
        `step ${String(i)}: the menu's font`,
      );
      assert.deepEqual(
        a.look.widget,
        b.look.widget,
        `step ${String(i)}: the menu`,
      );
      assert.deepEqual(
        a.look.root,
        b.look.root,
        `step ${String(i)}: the field`,
      );
    }
    // The menu was drawn, and in the Editor's look (the UI font on its rows).
    const shown = inEditor.find((one) => one.look.row !== null);
    assert.ok(shown !== undefined);
    assert.notEqual(shown.look.row.fontFamily, shown.look.line.fontFamily);
  });

  await test("both name the Editor's commands: the Editor runs them, the sheet refuses them with why", async () => {
    app.cli(["src/core/core0.ts"], paths.workspaceA);
    await until("the Editor with the keys", () =>
      inDocument(
        `document.hasFocus() && document.activeElement?.closest("[data-region='editor']") != null`,
      ),
    );
    key("Escape");
    type(":");
    await lineSays("the Editor's line", (now) => !now.inSheet && now.focused);
    type("setl");
    key("Tab");
    const offered = await lineSays("the Editor's command offered", (now) =>
      now.menu.some((row) => row.startsWith("setlanguage")),
    );
    assert.ok(offered.menu.length > 0);
    key("ctrl+c");
    await until("no line", async () => (await line()) === null);
    key("super+q");
    key("colon");
    await lineSays("the sheet's line", (now) => now.inSheet && now.focused);
    type("setl");
    key("Tab");
    await lineSays("the Editor's command named in the sheet too", (now) =>
      now.menu.some((row) => row.startsWith("setlanguage")),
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
    await until("no line", async () => (await line()) === null);
  });

  await test("a DevHub command's --help says the same in both: the Editor's output buffer, under the sheet's line", async () => {
    app.cli(["src/core/core0.ts"], paths.workspaceA);
    await until("the Editor with the keys", () =>
      inDocument(
        `document.hasFocus() && document.activeElement?.closest("[data-region='editor']") != null`,
      ),
    );
    const windows = () => inDocument("window.devhubEditorProbe.windows()");
    const before = await windows();
    key("Escape");
    type(":");
    await lineSays("the Editor's line", (now) => !now.inSheet && now.focused);
    type("open_settings --help");
    key("Return");
    let seen;
    const output = await until("the usage in an output window", async () => {
      const now = await windows();
      const up = await line();
      seen = { windows: now, line: up };
      return now.length === before.length + 1 &&
        up === null &&
        now.some((one) => !one.current && one.value?.includes("open_settings"))
        ? now
        : undefined;
    }).catch(async (error) => {
      // What showed instead: the windows (their names), the line, a notice,
      // another window (the command run).
      const shown = {
        windows: seen?.windows.map((one) => one.status?.name),
        line: seen?.line,
        notices: await texts(".toast-summary, .toast"),
        pages: (await targets())
          .filter((t) => t.type === "page")
          .map((t) => t.url),
      };
      throw new Error(`${String(error)}: ${JSON.stringify(shown)}`);
    });
    // The focus stays where the line was typed; nothing ran.
    const current = output.find((one) => one.current);
    assert.equal(
      current?.value,
      before.find((one) => one.current)?.value,
      "the window the line was typed in keeps the focus",
    );
    assert.ok(
      (await targets()).every(
        (t) => !(t.type === "page" && t.url.includes("settings")),
      ),
      "--help runs nothing",
    );
    const usage = output.find((one) => !one.current)?.value;
    key("super+q");
    key("colon");
    await lineSays("the sheet's line", (now) => now.inSheet && now.focused);
    type("open_settings --help");
    key("Return");
    const said = await lineSays(
      "the usage under the line",
      (now) => now.inSheet && now.note.length > 0,
    );
    assert.deepEqual(said.note, [usage]);
    key("ctrl+c");
    await until("no line", async () => (await line()) === null);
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
