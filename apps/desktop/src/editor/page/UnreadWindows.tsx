/**
 * A window whose file is not there to show: still being read, asked about
 * first (a very large one), or not opened (`docs/design-language.md`, "The
 * wait"). Its buffer's model is an empty stand-in then (`bufferFiles.ts`),
 * and an empty editor, a line 1 and a caret would say the file is empty. So
 * the window's element is covered by its own ground from the frame the
 * window is there; the path line above it stands.
 *
 * The keys stay the window's, whatever the cover says: what is typed at a
 * file being read waits for it or, apart from the text, runs at once
 * (`heldTyping.ts`), so it can be left; and a file not
 * opened is read again by its button, which takes no keyboard, or by `:e`.
 */

import { useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { baseName } from "../../model/pathNames";
import { Failure, Waiting } from "../../shell/components/shell/SurfaceState";
import {
  bufferName,
  bufferOf,
  type BufferNumber,
  type WindowId,
} from "../session/model";
import type { EditorController } from "./controller";

export function UnreadWindows({
  controller,
}: {
  readonly controller: EditorController;
}) {
  // The controller's changes: which windows, which buffer, a file read.
  useSyncExternalStore(
    (listener) => controller.subscribe(listener),
    () => controller.chrome.now(),
  );
  return (
    <>
      {[...controller.windows.mounted.values()].map((m) =>
        createPortal(
          <Unread
            controller={controller}
            window={m.window}
            buffer={m.buffer}
          />,
          m.host,
          // Another file is another wait.
          `unread-${String(m.window)}-${String(m.buffer)}`,
        ),
      )}
    </>
  );
}

/** What stands in the place of `buffer`'s text; nothing once its text is there. */
export function Unread({
  controller,
  window,
  buffer,
}: {
  readonly controller: EditorController;
  /** The window that says it, whose keys a press on the button gives back. */
  readonly window: WindowId;
  readonly buffer: BufferNumber;
}) {
  const unopened = controller.unopened(buffer);
  if (unopened === undefined && !controller.beingRead(buffer)) return null;
  const { session } = controller;
  const again = unopened?.again;
  return (
    <div className="devhub-editor-unread">
      {unopened !== undefined ? (
        <Failure
          summary={unopened.summary}
          detail={unopened.detail}
          actions={
            again && {
              quiet: {
                label: again.label,
                run: () => {
                  again.run();
                  controller.goToWindowOf(window);
                },
              },
            }
          }
        />
      ) : // The question says what it is about, and nothing is read until it
      // is answered.
      controller.askedToRead(buffer) ? null : (
        <Waiting
          label={`${baseName(bufferName(session, bufferOf(session, buffer)))} を読み込み中…`}
        />
      )}
    </div>
  );
}
