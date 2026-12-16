/**
 * The Sidebar, in a view of its own.
 *
 * # What this page is
 *
 * The leading column of the window and everything in it: the list of
 * Workspaces and their Agents, the Scratch row, the header strip, the row
 * menu, the drag-reorder, the rail, and the handle the column is resized by.
 * Nothing else. It is not "the App Shell minus the surface" — it is the
 * Sidebar, and the window's owner puts it where it goes.
 *
 * # Its contract with main
 *
 * - **reads**, from the document's Model (`model/documentModel.ts`): the
 *   snapshot (`workspaces` and their agents, `selection`,
 *   `sidebar.{collapsed,width}`, `readiness`), the appearance
 *   (`sidebarDensity`, `titleBar`), the repository status, the agent
 *   profiles, the usage limits, the board, and the command line.
 * - **is pushed**: `themeChanged`, and `menuCommand` — of which it answers `open_workspace_picker` and
 *   `focus_sidebar`. The other commands that used to arrive here belong
 *   to other pages now, or to main.
 * - **asks**: `dispatch`, `openModal`, `closeWorkspace`, `openLink`,
 *   `previewLayout` (the width under the pointer, while a drag lasts),
 *   `focusSurface` (Escape, which is a request to main because what should get
 *   the keys is usually a native view this document cannot focus).
 * - **draws no failure it raised.** What goes wrong here is handed to main and
 *   drawn on the `toasts` view, over whatever is on screen. See
 *   `main/shell/publishAudience.ts`.
 *
 *
 * # `window.innerWidth` is not the window
 *
 * This is one region of the window's document, and the window is the
 * document's, not this region's. Nothing here reads it: where a region is,
 * is `model/windowLayout.ts`, and the region's own box is its element's.
 * # Why the title bar is not here
 *
 * With `title_bar = shown` the bar spans the whole window above both columns,
 * so it is not this column's to draw; with `hidden` there is no bar at all and
 * this column carries the traffic lights itself, which is a rectangle the
 * *owner* reserves (`windowLayout.sidebarColumnWidth`) rather than anything
 * this column does. Either way the bar is the shell region's, which is also
 * where the window's drag region is declared, once.
 */

import { SidebarProvider } from "./SidebarContext";
import { useModel } from "../model/documentModel";
import { Sidebar } from "../components/sidebar/Sidebar";

export function SidebarApp() {
  return (
    <SidebarProvider>
      <Column />
    </SidebarProvider>
  );
}

/**
 * The column itself, once there is a projection to draw.
 *
 * Before there is one this region draws nothing at all — not a spinner, not
 * an empty list. A Sidebar with a placeholder in it is a Sidebar that appears
 * to have content and then replaces it; the shell region is what is behind
 * this one, and it is already the window's colour, so drawing nothing is
 * drawing the chrome.
 */
function Column() {
  const snapshot = useModel(["snapshot"], (model) => model.snapshot);
  const chrome = useModel(["appearance"], ({ appearance }) => ({
    density: appearance?.sidebarDensity ?? "compact",
    titleBar: appearance?.titleBar ?? "shown",
  }));
  if (snapshot === undefined) return null;
  return (
    // `app-shell` because that is the selector `tokens.css` hangs the two
    // chromes' numbers off; `sidebar-page` because this column is the whole of
    // its region rather than one pane in a row of them.
    //
    // The two attributes are the same two the shell region carries, and
    // they say the same things: which chrome is up decides the band this
    // column keeps clear at its top for the traffic lights, and the density
    // decides how wide the rail is. Both are also the owner's numbers — see
    // `windowLayout.ts` — which is what keeps the column the owner sized and
    // the column this region draws the same column.
    <div
      className="app-shell sidebar-page"
      data-readiness={snapshot.readiness}
      data-sidebar-density={chrome.density}
      data-title-bar={chrome.titleBar}
    >
      <Sidebar snapshot={snapshot} />
    </div>
  );
}
