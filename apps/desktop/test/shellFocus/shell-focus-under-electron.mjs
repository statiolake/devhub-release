/**
 * Where the keyboard is after a press in the Sidebar, in a real window with
 * real focus.
 *
 * The window is DevHub's own `ShellWindow`, built as it ships; its document
 * is a stand-in (a Sidebar with a row and empty space under it, an Agent with
 * a composer) running the document's real keyboard rules
 * (`shell/window/keyboard.ts`, `test/shellFocus/page.ts`), because what is
 * under test is where the keys go: main's placement, and the document's
 * following of it.
 *
 * The presses are input events sent to the window's contents, which is what
 * a person's press is to Chromium. Before the fix only a row's own click
 * asked for the keys back; a press beside a row left them in the Sidebar.
 */

import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { channelsOf } from "../harness/channels.mjs";

const require = createRequire(import.meta.url);
const { app, ipcMain } = require("electron");

const OUT = new URL("../../out/test-shell-focus/", import.meta.url);
const PRELOAD = fileURLToPath(new URL("preload.cjs", import.meta.url));

const BASE = {
  titleBar: "hidden",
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

/** A press and a release at (x, y) in `contents`, as main hears them. */
function press(contents, x, y) {
  const at = { x, y, button: "left", clickCount: 1 };
  contents.sendInputEvent({ type: "mouseDown", ...at });
  contents.sendInputEvent({ type: "mouseUp", ...at });
}

/** Which region holds the keyboard, as the document sees it. */
const holder = (shell) =>
  shell.window.webContents.executeJavaScript(`(() => {
    const a = document.activeElement;
    if (a?.id === "composer") return "agents";
    if (a?.closest("[data-region-key]")?.dataset.regionKey === "sidebar")
      return "sidebar";
    return a?.id || a?.tagName || "nothing";
  })()`);

async function main() {
  const { ShellWindow } = await import(
    new URL("main/shell/shellWindow.js", OUT).href
  );
  const { PageState } = await import(new URL("main/pageStates.js", OUT).href);
  const { DOCUMENT_BATCH_CHANNEL, WINDOW_CALLS } = await import(
    new URL("ipc/window.js", OUT).href
  );
  // The stand-in preload crosses on the document's own channels.
  ipcMain.on("focus-test:channels", (event) => {
    event.returnValue = {
      documentBatch: DOCUMENT_BATCH_CHANNEL,
      ...channelsOf(WINDOW_CALLS),
    };
  });
  const shell = new ShellWindow(
    PRELOAD,
    pathToFileURL(fileURLToPath(new URL("page.html", OUT))).href,
    undefined,
    "hidden",
  );
  // What main answers the document of its keyboard (`windowCalls.ts`).
  const placement = new PageState(
    WINDOW_CALLS.onPlaceKeyboard.channel,
    () => shell.keyboardAsked(),
    false,
    (_channel, error) => {
      throw error;
    },
  );
  ipcMain.on(WINDOW_CALLS.onPlaceKeyboard.channel, (event) => {
    placement.listen(event.sender, undefined);
  });
  ipcMain.on(WINDOW_CALLS.contentFocused.channel, (_event, focus) => {
    shell.regionFocused(focus);
  });
  let failed = false;
  try {
    const loaded = new Promise((resolve) =>
      shell.window.webContents.once("did-finish-load", resolve),
    );
    shell.openPage();
    await loaded;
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
    const contents = shell.window.webContents;
    await contents.executeJavaScript(`window.held = []; window.released = 0;
      document.addEventListener("focusin", (event) => {
        held.push(event.target.closest("[data-region-key]")?.dataset.regionKey);
      }, true);
      document.addEventListener("mouseup", () => { released += 1; }, true); 0`);
    press(contents, 60, 200);
    // The Agent held the keys before the press too, so the keys on the
    // Agent say nothing until the press has arrived: the input events and
    // this script reach the document by separate ways, and a check made
    // before the press was handled passed on the state before it.
    await until(
      "the press reached the document",
      async () => (await contents.executeJavaScript("released")) === 1,
    );
    await until(
      "the keys back on the Agent once the press is released",
      async () => (await holder(shell)) === "agents",
    ).catch(async (error) => {
      throw new Error(`${error.message}: ${await holder(shell)}`);
    });
    // The press itself did put the keys in the Sidebar, as Chromium does.
    assert.deepEqual(await contents.executeJavaScript("held"), [
      "sidebar",
      "agents",
    ]);
    console.log(
      "ok - a press beside the rows hands the keyboard back to the Agent",
    );

    // The Sidebar asked for (`focus_sidebar`): a press there keeps it.
    shell.setLayoutState(IN_SIDEBAR);
    await until(
      "the Sidebar has the keys",
      async () => (await holder(shell)) === "sidebar",
    );
    press(contents, 60, 15);
    // Once the press has arrived, time for a hand-back if there were one.
    await until(
      "the press reached the document",
      async () => (await contents.executeJavaScript("released")) === 2,
    );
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
