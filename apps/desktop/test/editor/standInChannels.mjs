/**
 * What the Editor page's stand-in preload (`preload.cjs`) crosses on, for the
 * mains that serve that page.
 */

import { channelsOf } from "../harness/channels.mjs";

export async function answerTheChannels(ipcMain, mainOut) {
  const load = (path) => import(new URL(path, mainOut).href);
  const { PROJECTION_CALLS } = await load("ipc/appShell.js");
  const { CONTEXT_MENU_CALLS } = await load("ipc/contextMenu.js");
  const { CLIPBOARD_CALLS } = await load("ipc/clipboard.js");
  const { PANE_CALLS } = await load("ipc/panes.js");
  const { SAID_CALLS } = await load("ipc/said.js");
  const { WINDOW_CALLS } = await load("ipc/window.js");
  const { EDITOR_CALLS, EDITORS_CALLS } = await load("ipc/editor.js");
  const { EDITOR_FILE_CALLS } = await load("ipc/editorFiles.js");
  const { EDITOR_GIT_CALLS } = await load("ipc/editorGit.js");
  const { EDITOR_HOST_CALLS, EXTENSION_HOST_PORT_CHANNEL } = await load(
    "ipc/extensionHostPages.js",
  );
  const { EXTENSION_HOST_PORT_MESSAGE } = await load("ipc/extensionHost.js");
  const { COMMAND_LINE_CALLS, COMMAND_RUN_CALLS } =
    await load("ipc/commandLine.js");
  ipcMain.on("editor-test:channels", (event) => {
    event.returnValue = {
      ...channelsOf(
        CLIPBOARD_CALLS,
        CONTEXT_MENU_CALLS,
        PROJECTION_CALLS,
        PANE_CALLS,
        SAID_CALLS,
        WINDOW_CALLS,
        EDITORS_CALLS,
        COMMAND_LINE_CALLS,
        COMMAND_RUN_CALLS,
        EDITOR_FILE_CALLS,
        EDITOR_GIT_CALLS,
        EDITOR_HOST_CALLS,
        // Last: an Editor's own `runBoundCommand`, not the document's.
        EDITOR_CALLS,
      ),
      extensionHostPort: EXTENSION_HOST_PORT_CHANNEL,
      extensionHostPortMessage: EXTENSION_HOST_PORT_MESSAGE,
    };
  });
}
