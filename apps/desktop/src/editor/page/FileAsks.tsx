/**
 * What stands about a window's file, with its answers (`docs/editor.md`
 * "Feedback"), drawn as every notice is (`PageNoticeItems`).
 *
 * It never takes the keys, not even when pressed: the text under it is being
 * worked on, and its answers are command lines too (`:e!`, `:w!`).
 */

import { OverWindows } from "./OverWindows";
import { PageNoticeItems } from "../../shell/pageNotices/PageNoticesHere";
import type { EditorController } from "./controller";
import { unsavedKey } from "./files";

export function FileAsks({
  controller,
}: {
  readonly controller: EditorController;
}) {
  return (
    <OverWindows controller={controller}>
      {(m) => {
        const compared = controller.diskDiff.over(m) !== undefined;
        // Compared with the disk, the file's answers are the comparison's
        // own; a close typed there still asks.
        const asks = controller.files
          .asks(m.bufferId)
          .filter((one) => !compared || one.key === unsavedKey(m.bufferId));
        if (asks.length === 0) return null;
        return (
          <section
            className="devhub-editor-file-asks"
            aria-label="ファイルについて"
            onMouseDown={(event) => {
              event.preventDefault();
            }}
          >
            <PageNoticeItems notices={asks} />
          </section>
        );
      }}
    </OverWindows>
  );
}
