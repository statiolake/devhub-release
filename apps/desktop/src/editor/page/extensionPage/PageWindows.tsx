/**
 * The Editor's `page` windows drawn (XT6): each window of the current tab
 * page that shows a `page` buffer has its extension's page over its
 * Monaco, in the window's own element (a portal), so the window is placed,
 * split, resized and closed as any other. A press in it makes it the
 * current window; its keys come through the page's listener (`main.tsx`).
 */

import { useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { bufferOf } from "../../session/model";
import type { EditorController } from "../controller";
import type { FileTree } from "../fileTree/tree";
import { ExtensionPageView } from "./Page";

export function PageWindows({
  controller,
  tree,
}: {
  readonly controller: EditorController;
  readonly tree: FileTree;
}) {
  // The controller's and the tree's changes: which windows, which has the keys.
  useSyncExternalStore(
    (listener) => controller.subscribe(listener),
    () => controller.chrome(),
  );
  useSyncExternalStore(
    (listener) => tree.subscribe(listener),
    () => tree.focused,
  );
  const current = controller.currentPage();
  const session = controller.session;
  return (
    <>
      {[...controller.mountedWindows().values()].flatMap((m) => {
        const page = controller.pages.pageOf(m.buffer);
        const entry = bufferOf(session, m.buffer);
        if (page === undefined || entry.page === undefined) return [];
        return [
          createPortal(
            <div
              onPointerDown={() => {
                controller.goToWindowOf(m.window);
              }}
            >
              <ExtensionPageView
                page={page}
                title={entry.page.title}
                keys={page === current && !tree.focused}
              />
            </div>,
            m.host,
            `page-${String(m.window)}`,
          ),
        ];
      })}
    </>
  );
}
