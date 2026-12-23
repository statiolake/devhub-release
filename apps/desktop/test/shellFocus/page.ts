/**
 * The stand-in document for `shell-focus-under-electron.mjs`: a Sidebar
 * with a row and empty space under it, and an Agent with a composer, each a
 * region of the window's real keyboard rules (`shell/window/keyboard.ts`).
 */

import {
  installPageKeyboard,
  registerRegion,
} from "../../src/shell/window/keyboard";
import type {
  ContentFocusWire,
  KeyboardCheckWire,
  KeyboardPlacementWire,
} from "../../src/ipc/window";

/** The stand-in bridge's members (`preload.cjs`). */
interface StandInBridge {
  onPlaceKeyboard(
    listener: (placement: KeyboardPlacementWire) => void,
  ): () => void;
  contentFocused(focus: ContentFocusWire): void;
  keyboardLanded(sequence: number): void;
  keyboardChecked(check: KeyboardCheckWire): void;
}

function region(left: number, width: number): HTMLDivElement {
  const element = document.createElement("div");
  element.style.cssText = `position:absolute;top:0;bottom:0;left:${String(left)}px;width:${String(width)}px`;
  document.body.append(element);
  return element;
}

const sidebar = region(0, 248);
sidebar.innerHTML = `<button id="row" style="display:block;width:100%;height:30px">widget</button><div id="empty" style="height:400px"></div>`;
const agents = region(248, 600);
agents.innerHTML = `<textarea id="composer" data-focus-home></textarea>`;

registerRegion({ kind: "sidebar" }, sidebar);
registerRegion({ kind: "agents" }, agents);
installPageKeyboard({
  ...(window.devhub as StandInBridge),
  // No browser page in this document.
  onBrowserPageFocus: () => () => undefined,
  documentTookKeys: () => undefined,
});
