/**
 * The window's drag band for `drag-band-under-electron.mjs`: the real title
 * bar, drag strip and `Region`s, in the document's order (the shell region
 * first), each region with a long list to scroll.
 *
 * `?chrome=shown|hidden` is the title bar mode, `?title=` the window's name.
 */

import { readyWhen } from "./ready";
import { createRoot } from "react-dom/client";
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
import { titleBarBridge } from "./bridge";

const chrome =
  new URLSearchParams(location.search).get("chrome") === "hidden"
    ? "hidden"
    : "shown";
for (const [name, value] of chromeVariables())
  document.documentElement.style.setProperty(name, value);

window.devhub = titleBarBridge({
  title:
    new URLSearchParams(location.search).get("title") ??
    "index.ts — devhub — DevHub",
  titleBar: chrome,
});

const state: LayoutState = {
  titleBar: chrome,
  sidebar: { width: 248, collapsed: false },
  surface: { kind: "none" },
  keyboard: "editor",
};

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
              keepAwake={false}
              unreadNotifications={0}
            />
          </ShellPageProvider>
          <div className="window-drag-strip" aria-hidden="true" />
        </main>
      </div>
      <Region
        child={{
          identity: { kind: "sidebar" },
          rect: sidebarRect({ windowSize: size, state }),
          visible: true,
        }}
      >
        <List />
      </Region>
      <Region
        child={{
          identity: { kind: "agents" },
          rect: surfaceRect({ windowSize: size, state }),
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
window.addEventListener("resize", render);
readyWhen(
  () =>
    document.querySelectorAll(".drag-list").length === 2 &&
    document.querySelector(".title-bar-name")?.textContent !== "",
);
