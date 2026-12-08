/**
 * Where the keyboard is after a press in the Sidebar, with real
 * WebContentsViews and real focus (statiolake/project-items#160).
 *
 * The window is DevHub's own `ShellWindow`, built as it ships; its pages are
 * stand-ins (a Sidebar with a row and empty space under it, an Agents page
 * with a text box), because what is under test is which view holds the keys,
 * which is main's.
 *
 * A press on a view gives that view the keyboard before its page has seen the
 * press — Chromium's platform view does it, which a synthetic press does not
 * reach, so the test does that half by hand (`focus()` on the Sidebar's
 * contents) and then sends the press and release as input events, which is
 * what main hears. Before the fix only a row's own click asked for the keys
 * back; a press beside a row left them in the Sidebar.
 */

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { app } = require("electron");

const OUT = new URL("../../out/test-shell-focus/main/shell/", import.meta.url);

const SIDEBAR_PAGE = `<!doctype html><meta charset="utf-8">
<body style="margin:0;height:100vh">
<button id="row" style="display:block;width:100%;height:30px">widget</button>
<div id="empty" style="height:400px"></div>
</body>`;
const AGENTS_PAGE = `<!doctype html><meta charset="utf-8">
<body style="margin:0"><textarea id="composer" autofocus></textarea></body>`;

const BASE = {
  titleBar: "hidden",
  density: "compact",
  sidebar: { width: 248, collapsed: false },
};
const ON_AGENT = { ...BASE, surface: { kind: "agent" }, keyboard: "agents" };
const IN_SIDEBAR = { ...BASE, surface: { kind: "agent" }, keyboard: "sidebar" };

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what, check, timeout = 5000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    if (await check()) return;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await sleep(25);
  }
}

const load = (contents, html) =>
  contents.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);

/** A press and a release at (x, y) in `contents`, as main hears them. */
function press(contents, x, y) {
  const at = { x, y, button: "left", clickCount: 1 };
  contents.sendInputEvent({ type: "mouseDown", ...at });
  contents.sendInputEvent({ type: "mouseUp", ...at });
}

/** Which of the two views holds the keyboard, as each page sees it. */
async function holder(shell) {
  const sidebar = shell.sidebar.contents();
  const agents = shell.agents.contents();
  const [inSidebar, inAgents] = await Promise.all([
    sidebar.executeJavaScript("document.hasFocus()"),
    agents.executeJavaScript("document.hasFocus()"),
  ]);
  if (inSidebar && !inAgents) return "sidebar";
  if (inAgents && !inSidebar) return "agents";
  return `sidebar ${String(inSidebar)}, agents ${String(inAgents)}`;
}

async function main() {
  const { ShellWindow } = await import(new URL("shellWindow.js", OUT).href);
  const shell = new ShellWindow(
    mkdtempSync(join(tmpdir(), "devhub-shell-focus-")),
    "data:text/html,",
    undefined,
    "hidden",
  );
  let failed = false;
  try {
    await Promise.all([
      load(shell.sidebar.contents(), SIDEBAR_PAGE),
      load(shell.agents.contents(), AGENTS_PAGE),
    ]);
    shell.window.setSize(1200, 700);
    shell.window.show();
    shell.window.focus();
    await until("the window is in front", () => shell.window.isFocused());
    // Inputs reach a page once it has drawn.
    await sleep(300);

    shell.setLayoutState(ON_AGENT);
    await until(
      "the Agent has the keys",
      async () => (await holder(shell)) === "agents",
    );
    console.log("ok - the Agent on screen has the keyboard");

    // A press on the empty column under the rows.
    const sidebar = shell.sidebar.contents();
    sidebar.focus();
    await until(
      "the press put the keys in the Sidebar",
      async () => (await holder(shell)) === "sidebar",
    );
    press(sidebar, 60, 200);
    await until(
      "the keys back on the Agent once the press is released",
      async () => (await holder(shell)) === "agents",
    ).catch(async (error) => {
      throw new Error(`${error.message}: ${await holder(shell)}`);
    });
    console.log(
      "ok - a press beside the rows hands the keyboard back to the Agent",
    );

    // The Sidebar asked for (`focus_sidebar`): a press there keeps it.
    shell.setLayoutState(IN_SIDEBAR);
    await until(
      "the Sidebar has the keys",
      async () => (await holder(shell)) === "sidebar",
    );
    press(sidebar, 60, 15);
    await sleep(300);
    assert.equal(await holder(shell), "sidebar");
    console.log("ok - a press while the Sidebar was asked for keeps it there");
  } catch (error) {
    failed = true;
    console.error(error);
  } finally {
    app.exit(failed ? 1 : 0);
  }
}

void app.whenReady().then(main);
