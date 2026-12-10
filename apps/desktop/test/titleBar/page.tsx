/**
 * The title bar as the layout test draws it: the real `TitleBar` and the real
 * stylesheets, with the window's title taken from the query (`?title=…`) and
 * the bar's controls all enabled and the Keep awake switch on (off with
 * `?awake=0`), so every
 * control the bar can hold is there.
 */

import { createRoot } from "react-dom/client";
import type { ShellPageBridge } from "../../src/ipc/contract";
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
const snapshot = {
  schemaVersion: 1,
  revision: 1,
  readiness: "ready",
  workspaces: [],
};

window.devhub = {
  getSnapshot: async () => snapshot,
  getAppearance: async () => ({ sequence: 1, titleBar: "shown" }),
  getAgentProfiles: async () => ({ sequence: 1, profiles: [] }),
  replay: async () => ({ cursor: 0, events: [], snapshot }),
  dispatch: async () => ({ kind: "updated", snapshot }),
  onSnapshot: () => () => undefined,
  onTheme: () => () => undefined,
  onAppearance: () => () => undefined,
  getWindowTitle: async () => title,
  onWindowTitle: () => () => undefined,
  onAgentProfiles: () => () => undefined,
  onWorkspacePicker: () => () => undefined,
  getRepositoryStatus: async () => ({ sequence: 0, workspaces: [] }),
  onRepositoryStatus: () => () => undefined,
} as unknown as ShellPageBridge;

createRoot(document.getElementById("root")!).render(
  <div className="app-shell" data-title-bar="shown">
    <ShellPageProvider>
      <TitleBar
        sidebarCollapsed={false}
        canGoBack={true}
        canGoForward={true}
        sideShown={true}
        sideAvailable={true}
        keepAwake={awake}
        unreadNotifications={3}
        onDispatch={() => undefined}
        onBellArea={() => undefined}
      />
    </ShellPageProvider>
  </div>,
);
// The title arrives asynchronously, over the bridge.
const wait = () =>
  document.querySelector(".title-bar-name")?.textContent === title
    ? (document.body.dataset["ready"] = "1")
    : setTimeout(wait, 20);
wait();
