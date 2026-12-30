/**
 * The Sidebar: one region of the window's document.
 *
 * Nothing in it reads `window.innerWidth`, which is the document's: where a
 * region is, is `model/windowLayout.ts`, and the region's own box is its
 * element's.
 */

import { titleBarShown } from "../appearance";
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
 * Until there is a projection it draws nothing, not a spinner or an empty list:
 * a placeholder would look like content and then be replaced.
 */
function Column() {
  const snapshot = useModel(["snapshot"], (model) => model.snapshot);
  const titleBar = useModel(["appearance"], titleBarShown);
  if (snapshot === undefined) return null;
  return (
    // `app-shell` is what `tokens.css` hangs the two chromes' numbers off, and
    // `data-title-bar` which of them is up: how much this column keeps clear at
    // its top for the traffic lights, and how wide the rail is
    // (`windowLayout.ts` lays the region by the same).
    <div
      className="app-shell sidebar-page"
      data-readiness={snapshot.readiness}
      data-title-bar={titleBar}
    >
      <Sidebar snapshot={snapshot} />
    </div>
  );
}
