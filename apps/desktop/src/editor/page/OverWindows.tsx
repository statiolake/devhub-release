/**
 * Something drawn over each window's element (its editor under it): the
 * file tree, a preview, the trace, what stands in the place of a text not
 * read, the asks about a file. Each window drawn is asked for with
 * `children`, again at every change of the controller's (which windows,
 * which buffers, a file read); what it reads of the controller it reads
 * there. Nothing (`null`): the window is its editor's alone.
 */

import { type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { EditorController } from "./controller";
import type { Mounted } from "./editorWindows";
import type { PageId } from "../../model/ids";
import { useChrome } from "./useChrome";

/**
 * What is drawn in the place of a window's text and answers the pointer: a
 * press on it goes to the window, as one on its text does.
 */
export function InWindow({
  controller,
  windowId: window,
  className,
  children,
}: {
  readonly controller: EditorController;
  readonly windowId: PageId;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return (
    <div
      className={className}
      onPointerDown={() => {
        controller.goToWindowOf(window);
      }}
    >
      {children}
    </div>
  );
}

export function OverWindows({
  controller,
  children,
}: {
  readonly controller: EditorController;
  readonly children: (m: Mounted) => ReactNode;
}) {
  useChrome(controller);
  return [...controller.windows.mounted.values()].map((m) =>
    createPortal(children(m), m.host, String(m.windowId)),
  );
}
