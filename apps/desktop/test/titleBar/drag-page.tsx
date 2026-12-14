/**
 * The window's drag band as `drag-band-under-electron.mjs` measures it: the
 * real `TitleBar` and drag strip in the shell region, then the real `Region`s
 * at the layout's own rectangles (`sidebarRect`, `surfaceRect`), in the
 * document's order — the shell region first, every other region after it —
 * and the real stylesheets. Each region holds a long list in a scroll
 * container, as the Sidebar's tree and a transcript do, so scrolling it lays
 * rows (clipped by the region) over the band above it.
 *
 * `?chrome=shown|hidden` is the title bar mode, `?title=` the window's name
 * (a short one when absent).
 */

import { createRoot } from "react-dom/client";
import type { ShellPageBridge } from "../../src/ipc/contract";
import {
  chromeVariables,
  sidebarRect,
  surfaceRect,
  type LayoutState,
} from "../../src/model/windowLayout";
import { ShellPageProvider } from "../../src/shell/ShellPageContext";
import { TitleBar } from "../../src/shell/components/shell/TitleBar";
import { Region } from "../../src/shell/window/Region";
import "../../src/shell/styles/tokens.css";
import "../../src/shell/styles/windowBackground.css";
import "../../src/shell/styles/shell.css";
import "../../src/shell/styles/macos.css";
import "../../src/shell/window/document.css";

const chrome =
  new URLSearchParams(location.search).get("chrome") === "hidden"
    ? "hidden"
    : "shown";
for (const [name, value] of chromeVariables())
  document.documentElement.style.setProperty(name, value);

const snapshot = {
  schemaVersion: 1,
  revision: 1,
  readiness: "ready",
  workspaces: [],
};
window.devhub = {
  getSnapshot: async () => snapshot,
  getAppearance: async () => ({ sequence: 1, titleBar: chrome }),
  getAgentProfiles: async () => ({ sequence: 1, profiles: [] }),
  replay: async () => ({ cursor: 0, events: [], snapshot }),
  dispatch: async () => ({ kind: "updated", snapshot }),
  onSnapshot: () => () => undefined,
  onTheme: () => () => undefined,
  onAppearance: () => () => undefined,
  getWindowTitle: async () =>
    new URLSearchParams(location.search).get("title") ??
    "index.ts — devhub — DevHub",
  onWindowTitle: () => () => undefined,
  onAgentProfiles: () => () => undefined,
  onWorkspacePicker: () => () => undefined,
  getRepositoryStatus: async () => ({ sequence: 0, workspaces: [] }),
  onRepositoryStatus: () => () => undefined,
  raiseFailure: () => undefined,
} as unknown as ShellPageBridge;

const state: LayoutState = {
  titleBar: chrome,
  density: "compact",
  sidebar: { width: 248, collapsed: false },
  surface: { kind: "none" },
  keyboard: "editor",
};

/** A list taller than any window, scrolled by the test (`.drag-list`). */
function List() {
  return (
    <div className="drag-list" style={{ height: "100%", overflow: "auto" }}>
      {Array.from({ length: 400 }, (_, i) => (
        <div key={i} style={{ height: "22px" }}>
          row {i}
        </div>
      ))}
    </div>
  );
}

function Page() {
  const size = { width: window.innerWidth, height: window.innerHeight };
  return (
    <>
      <div className="region-shell">
        <main className="app-shell" data-title-bar={chrome}>
          <ShellPageProvider>
            <TitleBar
              sidebarCollapsed={false}
              canGoBack={true}
              canGoForward={true}
              sideShown={true}
              sideAvailable={true}
              keepAwake={false}
              unreadNotifications={0}
              onDispatch={() => undefined}
            />
          </ShellPageProvider>
          <div className="window-drag-strip" aria-hidden="true" />
        </main>
      </div>
      <Region
        child={{
          identity: { kind: "sidebar" },
          rect: sidebarRect(size, state),
          visible: true,
        }}
      >
        <List />
      </Region>
      <Region
        child={{
          identity: { kind: "agents" },
          rect: surfaceRect(size, state),
          visible: true,
        }}
        zoom={1}
      >
        <List />
      </Region>
    </>
  );
}

const root = createRoot(document.getElementById("root")!);
const render = () => {
  root.render(<Page />);
};
render();
// The layout follows the window, as the document's does.
window.addEventListener("resize", render);
const wait = () =>
  document.querySelectorAll(".drag-list").length === 2 &&
  document.querySelector(".title-bar-name")?.textContent !== ""
    ? (document.body.dataset["ready"] = "1")
    : setTimeout(wait, 20);
wait();
