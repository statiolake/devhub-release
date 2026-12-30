/**
 * The shell region of the window's document (`window/ShellDocument.tsx`): the
 * window's ground, in the flow under every other region.
 */

import { titleBarShown } from "./appearance";
import { ChordKeys } from "./ChordKeys";
import { useLayoutEffect } from "react";
import { ShellPageProvider } from "./ShellPageContext";
import { TitleBar } from "./components/shell/TitleBar";
import { SurfaceViewport } from "./components/shell/SurfaceViewport";
import { useModel } from "./model/documentModel";

export function AppShell() {
  return (
    <ShellPageProvider>
      <Workbench />
    </ShellPageProvider>
  );
}

function Workbench() {
  const view = useModel(["snapshot", "appearance"], ({ snapshot, ...rest }) =>
    snapshot === undefined
      ? undefined
      : {
          readiness: snapshot.readiness,
          sidebarCollapsed: snapshot.sidebar.collapsed,
          canGoBack: snapshot.history?.canGoBack ?? false,
          canGoForward: snapshot.history?.canGoForward ?? false,
          keepAwake: snapshot.keepAwake === true,
          unreadNotifications: snapshot.unreadNotifications ?? 0,
          titleBar: titleBarShown(rest),
        },
  );

  // `index.html` shows DevHub starting until the snapshot is drawn.
  const started = view !== undefined;
  useLayoutEffect(() => {
    if (started) document.getElementById("starting")?.remove();
  }, [started]);

  if (view === undefined) {
    return <main className="app-shell" aria-busy="true" />;
  }

  return (
    <main
      className="app-shell"
      data-readiness={view.readiness}
      data-title-bar={view.titleBar}
    >
      {/* The stylesheet alone answers which chrome is up: with `hidden` the bar is not drawn. */}
      <TitleBar
        sidebarCollapsed={view.sidebarCollapsed}
        canGoBack={view.canGoBack}
        canGoForward={view.canGoForward}
        keepAwake={view.keepAwake}
        unreadNotifications={view.unreadNotifications}
      />
      {/* What the window is dragged by where it has no bar (`styles/layout.css`). */}
      <div className="window-drag-strip">
        {view.titleBar === "hidden" ? <ChordKeys /> : null}
      </div>
      <div className="app-shell-content">
        <SurfaceViewport />
      </div>
    </main>
  );
}
