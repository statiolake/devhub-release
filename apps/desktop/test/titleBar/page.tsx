/**
 * The title bar as the layout test draws it: the real `TitleBar` and the real
 * stylesheets, with the window's title taken from the query (`?title=…`) and
 * the bar's controls all enabled and the Keep awake switch on (off with
 * `?awake=0`), so every
 * control the bar can hold is there.
 */

import { createRoot } from "react-dom/client";
import type { ShellPageBridge } from "../../src/ipc/contract";
import type { ChordKeysWire } from "../../src/ipc/window";
import { ShellPageProvider } from "../../src/shell/ShellPageContext";
import { TitleBar } from "../../src/shell/components/shell/TitleBar";
import "../../src/shell/styles/tokens.css";
import "../../src/shell/styles/windowBackground.css";
import "../../src/shell/styles/shell.css";
import "../../src/shell/styles/macos.css";

const query = new URLSearchParams(location.search);
const title = query.get("title") ?? "";
// `?awake=0` draws the Keep awake switch off; it is on by default.
const awake = query.get("awake") !== "0";
// `?keys=⌘Q` is a sequence that waits for its next key.
const typed = query.get("keys");
const keys: ChordKeysWire | undefined =
  typed === null ? undefined : { keys: typed, digits: [] };
const snapshot = {
  schemaVersion: 1,
  revision: 1,
  readiness: "ready",
  workspaces: [],
};

/** A state (`src/ipc/calls.ts`) that stays as it is. */
const standing =
  <T,>(value: T) =>
  (listener: (value: T) => void) => {
    queueMicrotask(() => listener(value));
    return () => undefined;
  };

window.devhub = {
  dispatch: async () => ({ kind: "updated", snapshot }),
  onSnapshot: standing(snapshot),
  onTheme: () => () => undefined,
  onAppearance: standing({ titleBar: "shown" }),
  onWindowTitle: standing(title),
  onChordKeys: standing(keys),
  onAgentProfiles: standing({ profiles: [] }),
  onWorkspacePicker: () => () => undefined,
  onRepositoryStatus: standing({ workspaces: [] }),
} as unknown as ShellPageBridge;

createRoot(document.getElementById("root")!).render(
  <div className="app-shell" data-title-bar="shown">
    <ShellPageProvider>
      <TitleBar
        sidebarCollapsed={false}
        canGoBack={true}
        canGoForward={true}
        keepAwake={awake}
        unreadNotifications={3}
      />
    </ShellPageProvider>
  </div>,
);
// The title and the keys arrive asynchronously, over the bridge.
const wait = () =>
  document.querySelector(".title-bar-name")?.textContent === title &&
  (keys === undefined || document.querySelector(".chord-keys") !== null)
    ? (document.body.dataset["ready"] = "1")
    : setTimeout(wait, 20);
wait();
