/**
 * What stands about a window's file (`BufferFiles.syncFileNotices`), over
 * its text for as long as it holds: that the file changed on disk under
 * unsaved changes, that it is gone, that it could not be written, that a
 * close would lose its unsaved changes, each with
 * its answers. Drawn as every notice is (`PageNoticeItems`), but where the
 * file is and with no clock: a choice only the person can make waits for
 * them. Put away (×) it stays in the status bar, whose word brings it back.
 *
 * It never takes the keys, not even when pressed: the text under it is
 * being worked on, and its answers are command lines too (`:e!`, `:w!`).
 */

import { useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { PageNoticeItems } from "../../shell/pageNotices/PageNoticesHere";
import type { EditorController } from "./controller";
import { unsavedKey } from "./files";

export function FileAsks({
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
        const compared =
          controller.diskDiff.over(m.window, m.buffer) !== undefined;
        // Compared with the disk, the file's answers are the comparison's
        // own; a close typed there still asks.
        const asks = controller.files
          .asks(m.buffer)
          .filter((one) => !compared || one.key === unsavedKey(m.buffer));
        if (asks.length === 0) return null;
        return createPortal(
          <section
            className="devhub-editor-file-asks"
            aria-label="ファイルについて"
            onMouseDown={(event) => {
              event.preventDefault();
            }}
          >
            <PageNoticeItems notices={asks} />
          </section>,
          m.host,
          `file-asks-${String(m.window)}`,
        );
      })}
    </>
  );
}
