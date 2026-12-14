/**
 * The Editor alone in a document, for `editor-under-electron.mjs`: mounted
 * as the window's document mounts it in an Editor region (`mountEditor`),
 * on the test preload's stand-in for its half of the bridge, wearing the
 * palette the test sends as the window's document does (`installPalette`).
 */

import type { ShellBridge } from "../../src/ipc/contract";
import { mountEditor } from "../../src/editor/page/mount";
import {
  installRootFailureHandler,
  subscribeToUnhandled,
} from "../../src/shell/failure";
import { pageBridge } from "../../src/shell/bridge";
import { installPalette } from "../../src/shell/appearance";
import { ignoreMonacoCancellations } from "../../src/editor/monaco/load";
import { wearEditorTheme } from "../../src/editor/monaco/theme";
import "../../src/shell/styles/tokens.css";
// The window's document wears these too: the one picker's look.
import "../../src/shell/styles/macos.css";

const window_ =
  pageBridge<Pick<ShellBridge, "raiseFailure" | "editor" | "onEditorTheme">>(
    "window",
  );
// As the window's document's entry does (`shell/main.tsx`).
ignoreMonacoCancellations(window);
installRootFailureHandler();
installPalette(document);
subscribeToUnhandled((error) => {
  if (error.reported !== true) window_.raiseFailure(error);
});
// The Editor's theme, worn by the document as the window's is (`ShellDocument`).
window_.onEditorTheme((wire) => {
  wearEditorTheme(wire, document);
});
const root = document.getElementById("root");
if (root === null) throw new Error("the Editor's test page has no #root");
void mountEditor(root, window_.editor(1), {
  instance: 1,
  mayFocus: () => true,
});
