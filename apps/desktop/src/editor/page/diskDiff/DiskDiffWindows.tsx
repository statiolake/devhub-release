/**
 * The comparison with the disk drawn (`diskDiff.ts`), over the text of its
 * window. It opens at its first change.
 */

import {
  lazy,
  Suspense,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { monaco } from "../../monaco/load";
import type { EditorController } from "../controller";
import { bufferName, bufferOf } from "../../session/model";

const PageView = lazy(() =>
  import("../extensionPage/Page").then((page) => ({
    default: page.ExtensionPageView,
  })),
);

export function DiskDiffWindows({
  controller,
}: {
  readonly controller: EditorController;
}) {
  useSyncExternalStore(
    (listener) => controller.subscribe(listener),
    () => controller.chrome.now(),
  );
  return (
    <>
      {[...controller.windows.mounted.values()].map((m) => {
        const page = controller.diskDiff.over(m.window, m.buffer);
        if (page === undefined) return null;
        return createPortal(
          <OnceCompared
            key={page.id}
            then={() => {
              controller.diskDiff.begin();
            }}
          >
            <div
              onPointerDown={() => {
                controller.goToWindowOf(m.window);
              }}
            >
              <Suspense fallback={null}>
                <PageView
                  page={page}
                  title={`${bufferName(controller.session, bufferOf(controller.session, m.buffer))} のディスクとの差分`}
                  keys={controller.session.current === m.window}
                />
              </Suspense>
            </div>
          </OnceCompared>,
          m.host,
          `disk-diff-${String(m.window)}`,
        );
      })}
    </>
  );
}

/** `then`, once the diff made in it has compared its texts. */
function OnceCompared({
  then,
  children,
}: {
  readonly then: () => void;
  readonly children: ReactNode;
}) {
  const host = useRef<HTMLDivElement | null>(null);
  const compared = useRef(then);
  compared.current = then;
  useLayoutEffect(() => {
    const made = monaco.editor.onDidCreateDiffEditor((editor) => {
      if (host.current?.contains(editor.getContainerDomNode()) !== true) return;
      made.dispose();
      const first = editor.onDidUpdateDiff(() => {
        // The view is made empty, and compares that too.
        const changes = (
          editor as monaco.editor.IStandaloneDiffEditor
        ).getLineChanges();
        if (changes === null || changes.length === 0) return;
        first.dispose();
        compared.current();
      });
    });
    return () => {
      made.dispose();
    };
  }, []);
  return <div ref={host}>{children}</div>;
}
