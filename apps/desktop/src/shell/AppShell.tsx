/**
 * The shell region of the window's document (`window/ShellDocument.tsx`):
 * the window's ground, in the flow under every other region.
 *
 * The title bar over both columns when `appearance.title_bar` says `shown`,
 * the two states in which no region is laid over the content — starting, and
 * nothing selected — and the seam between the two halves of a split. The
 * Sidebar, the Agents, the right areas and the Editors are regions of their
 * own, positioned over this one from the window's arrangement.
 *
 * What goes wrong here is handed to main and drawn with the notices. A
 * failure that stopped the document from starting at all is DevHub failing
 * to start: main shows it and exits (`ProjectionBridge.failedToStart`).
 */

import { useCallback } from "react";
import { ShellPageProvider, useShellPage } from "./ShellPageContext";
import { TitleBar } from "./components/shell/TitleBar";
import { SurfaceViewport } from "./components/shell/SurfaceViewport";
import { Waiting } from "./components/shell/SurfaceState";

export function AppShell() {
  return (
    <ShellPageProvider>
      <Workbench />
    </ShellPageProvider>
  );
}

function Workbench() {
  const { state, appearance, dispatch } = useShellPage();
  const onDispatch = useCallback(
    (intent: Parameters<typeof dispatch>[0]) => {
      void dispatch(intent);
    },
    [dispatch],
  );

  if (state.status === "loading") {
    return (
      <main className="app-shell app-shell-state">
        <section
          className="surface"
          aria-label="表示領域"
          aria-busy="true"
          aria-live="polite"
        >
          <Waiting label="DevHub を起動中…" />
        </section>
      </main>
    );
  }

  return (
    <main
      className="app-shell"
      data-readiness={state.snapshot.readiness}
      data-sidebar-density={appearance?.sidebarDensity ?? "compact"}
      data-title-bar={appearance?.titleBar ?? "shown"}
    >
      {/* Nothing here says "over here". An unread Agent is announced by the
          window itself — a Dock badge, and a critical bounce while DevHub is
          not in front. See `main/shell/windowAttention.ts`. */}
      {/* Written once, for both chromes, the way `SidebarHeader` is: which of
          the two windows this page is in is answered in the stylesheet and
          nowhere else, so nothing here has to ask. With `hidden` the bar is
          not drawn and the Sidebar keeps the lights' band itself. */}
      <TitleBar
        sidebarCollapsed={state.snapshot.sidebar.collapsed}
        canGoBack={state.snapshot.history?.canGoBack ?? false}
        canGoForward={state.snapshot.history?.canGoForward ?? false}
        sideShown={state.snapshot.sideShown === true}
        keepAwake={state.snapshot.keepAwake === true}
        unreadNotifications={state.snapshot.unreadNotifications ?? 0}
        sideAvailable={
          state.snapshot.selection.context.kind === "agent" &&
          state.snapshot.selection.presentation !== "beside"
        }
        onDispatch={onDispatch}
      />
      {/* And the same band in the other chrome, where there is no bar to be
          it. The Sidebar's region starts below it, so nothing covers it.
          See `styles/shell.css`. */}
      <div className="window-drag-strip" aria-hidden="true" />
      {/* No Sidebar here either, and no Agent's pane: both are regions of
          their own, laid over this one. What is left of the content area is
          the two states in which no region is laid over it, and the seam of
          a split. */}
      <div className="app-shell-content">
        <SurfaceViewport snapshot={state.snapshot} />
      </div>
    </main>
  );
}
