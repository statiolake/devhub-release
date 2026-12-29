/**
 * The keys and the mouse as the OS gives them to a page, from a suite that is
 * the main process (`webContents.sendInputEvent`; a page's main frame hears
 * it, a frame of another process does not).
 */

import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

/** One mouse event at `at`, in the page's pixels. */
export function sendMouse(
  contents,
  type,
  at,
  { button = "left", clickCount = 1, modifiers = [] } = {},
) {
  contents.sendInputEvent({
    type,
    x: Math.round(at.x),
    y: Math.round(at.y),
    button,
    clickCount,
    modifiers,
  });
}

/**
 * A press and its release at `at`, `held` ms between them. With `moved`, the
 * pointer comes there first, that many ms before.
 */
export async function sendPress(
  contents,
  at,
  { held = 0, moved, ...how } = {},
) {
  if (moved !== undefined) {
    sendMouse(contents, "mouseMove", at);
    await sleep(moved);
  }
  sendMouse(contents, "mouseDown", at, how);
  if (held > 0) await sleep(held);
  sendMouse(contents, "mouseUp", at, how);
}

/** One key: its press, the character it types where it types one, its release. */
export function sendKey(contents, keyCode, modifiers = []) {
  contents.sendInputEvent({ type: "keyDown", keyCode, modifiers });
  if ([...keyCode].length === 1 && !modifiers.some((m) => m !== "shift"))
    contents.sendInputEvent({ type: "char", keyCode, modifiers });
  contents.sendInputEvent({ type: "keyUp", keyCode, modifiers });
}

/** The keys held with the one that types `character`, on a US keyboard. */
export const heldFor = (character) =>
  /[A-Z:?"]/u.test(character) ? ["shift"] : [];

/** The person's own pointer at `at`, in the pixels of `window`'s page, through X: back once the X server has it there. */
export function pointAt(window, at) {
  const content = window.getContentBounds();
  execFileSync("xdotool", [
    "mousemove",
    "--sync",
    String(content.x + at.x),
    String(content.y + at.y),
  ]);
}

/** The person's own button where their pointer is, through X: a `click`, or its `mousedown` or `mouseup`. */
export const button = (does) => {
  execFileSync("xdotool", [does, "1"]);
};
