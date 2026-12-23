/**
 * The shell region of the window's document (`window/ShellDocument.tsx`):
 * the window's ground, in the flow under every other region.
 *
 * The title bar over both columns when `appearance.title_bar` says `shown`,
 * the two states in which no region is laid over the content — starting, and
 * nothing selected — and the seam between the two halves of a split. The
 * Sidebar, the Agents, the page hosts and the Editors are regions of their
 * own, positioned over this one from the window's arrangement.
 *
 * What goes wrong here is handed to main and drawn with the notices.
 */

import { ChordKeys } from "./ChordKeys";
import { useLayoutEffect } from "react";
import { ShellPageProvider } from "./ShellPageContext";
import { TitleBar } from "./components/shell/TitleBar";
import { SurfaceViewport } from "./components/shell/SurfaceViewport";
import { useModel } from "./model/documentModel";
import { APPEARANCE } from "../model/configTables/appearance";

export function AppShell() {
  return (
    <ShellPageProvider>
      <Workbench />
    </ShellPageProvider>
  );
}

function Workbench() {
  // What the workbench draws, and nothing else of the Model: a snapshot in
  // which none of it moved draws nothing here.
  const view = useModel(
    ["snapshot", "appearance"],
    ({ snapshot, appearance }) =>
      snapshot === undefined
        ? undefined
        : {
            readiness: snapshot.readiness,
            sidebarCollapsed: snapshot.sidebar.collapsed,
            canGoBack: snapshot.history?.canGoBack ?? false,
            canGoForward: snapshot.history?.canGoForward ?? false,
            keepAwake: snapshot.keepAwake === true,
            unreadNotifications: snapshot.unreadNotifications ?? 0,
            titleBar: appearance?.titleBar ?? APPEARANCE.keys.title_bar.default,
          },
  );

  // `index.html` says that DevHub is starting until the snapshot is drawn.
  const started = view !== undefined;
  useLayoutEffect(() => {
    if (started) document.getElementById("starting")?.remove();
  }, [started]);

  if (view === undefined) {
    // The ground alone, under those words (`styles/start.css`).
    return <main className="app-shell" aria-busy="true" />;
  }

  return (
    <main
      className="app-shell"
      data-readiness={view.readiness}
      data-title-bar={view.titleBar}
    >
      {/* Nothing here says "over here". An unread Agent is announced by the
          window itself — a Dock badge, and a critical bounce while DevHub is
          not in front. See `main/shell/windowAttention.ts`. */}
      {/* Written once, for both chromes: which of
          the two windows this page is in is answered in the stylesheet and
          nowhere else, so nothing here has to ask. With `hidden` the bar is
          not drawn and the Sidebar keeps the lights' band itself. */}
      <TitleBar
        sidebarCollapsed={view.sidebarCollapsed}
        canGoBack={view.canGoBack}
        canGoForward={view.canGoForward}
        keepAwake={view.keepAwake}
        unreadNotifications={view.unreadNotifications}
      />
      {/* And the same band in the other chrome, where there is no bar to be
          it. The Sidebar's region starts below it, so nothing covers it.
          See `styles/layout.css`. */}
      <div className="window-drag-strip">
        {view.titleBar === "hidden" ? <ChordKeys /> : null}
      </div>
      {/* No Sidebar here either, and no Agent's pane: both are regions of
          their own, laid over this one. What is left of the content area is
          the two states in which no region is laid over it, and the seam of
          a split. */}
      <div className="app-shell-content">
        <SurfaceViewport />
      </div>
    </main>
  );
}
