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
    note: [...sheet.querySelectorAll(".picker-note")].map((n) => n.textContent),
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
