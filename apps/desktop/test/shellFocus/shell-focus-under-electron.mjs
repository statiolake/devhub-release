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

import { sendKey, sendMouse, sendPress } from "../harness/input.mjs";
import { runMain } from "../harness/suite.mjs";
import { until } from "../../src/model/waiting.testKit.ts";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { channelsOf } from "../harness/channels.mjs";

const require = createRequire(import.meta.url);
const { ipcMain } = require("electron");

const OUT = new URL("../../out/test-shell-focus/", import.meta.url);
const PRELOAD = fileURLToPath(new URL("preload.cjs", import.meta.url));

const BASE = {
  titleBar: "hidden",
  sidebar: { width: 248, collapsed: false },
};
const ON_AGENT = { ...BASE, surface: { kind: "agent" }, keyboard: "agents" };
const IN_SIDEBAR = { ...BASE, surface: { kind: "agent" }, keyboard: "sidebar" };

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
  await sendPress(contents, { x: 60, y: 200 });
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
  await sendPress(contents, { x: 60, y: 15 });
  // Once the press has arrived, time for a hand-back if there were one.
  await until(
    "the press reached the document",
    async () => (await contents.executeJavaScript("released")) === 2,
  );
  await sleep(300);
  assert.equal(await holder(shell), "sidebar");
  console.log("ok - a press while the Sidebar was asked for keeps it there");

  // What a press on something dragged by comes to: the browser's own click,
  // when it comes and whether it does, for the mouse and for a finger.
  const heardOf = async (press) => {
    await contents.executeJavaScript("heard.length = 0");
    await press();
    // Time for a click that comes late.
    await sleep(400);
    return contents.executeJavaScript("[...heard]");
  };
  const at = { x: 1000, y: 330 };
  const mouse = (by, escape) => async () => {
    sendMouse(contents, "mouseMove", at);
    sendMouse(contents, "mouseDown", at);
    for (const part of [0.5, 1])
      sendMouse(
        contents,
        "mouseMove",
        { x: at.x + by * part, y: at.y },
        { modifiers: ["leftButtonDown"] },
      );
    await sleep(50);
    if (escape) sendKey(contents, "Escape");
    await sleep(50);
    sendMouse(contents, "mouseUp", { x: at.x + by, y: at.y });
  };
  contents.debugger.attach();
  const touch = (type, x) =>
    contents.debugger.sendCommand("Input.dispatchTouchEvent", {
      type,
      touchPoints: type === "touchEnd" ? [] : [{ x, y: at.y }],
    });
  const finger = (by) => async () => {
    await touch("touchStart", at.x);
    if (by > 0) {
      for (const part of [0.5, 1]) await touch("touchMove", at.x + by * part);
      // It stands still before it lets go: let go in motion it is a flick,
      // and Chromium takes a tap in the half second after one for the
      // finger that stops it, and brings no click.
      await sleep(100);
      await touch("touchMove", at.x + by);
    }
    await touch("touchEnd");
  };
  assert.deepEqual(
    {
      "a press": await heardOf(mouse(0)),
      "a press that drifts": await heardOf(mouse(2)),
      "a short drag": await heardOf(mouse(6)),
      "a drag": await heardOf(mouse(60)),
      "a drag given up": await heardOf(mouse(60, true)),
      "a press after it": await heardOf(mouse(0)),
      "a tap": await heardOf(finger(0)),
      "a finger's short drag": await heardOf(finger(6)),
      "a finger's drag": await heardOf(finger(60)),
      "a tap after it": await heardOf(finger(0)),
    },
    {
      "a press": ["click"],
      "a press that drifts": ["click"],
      "a short drag": ["let-go"],
      "a drag": ["let-go"],
      "a drag given up": ["given-up"],
      "a press after it": ["click"],
      "a tap": ["click"],
      "a finger's short drag": ["let-go"],
      "a finger's drag": ["let-go"],
      "a tap after it": ["click"],
    },
  );
  contents.debugger.detach();
  console.log(
    "ok - the click a drag ends in presses nothing, by the mouse and by a finger",
  );
}

runMain(main);
