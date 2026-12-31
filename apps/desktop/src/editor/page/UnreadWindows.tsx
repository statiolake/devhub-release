/**
 * A window whose file is not there to show: still being read, asked about first
 * (a very large one), or not opened (`docs/design-language.md`, "The wait").
 * Its buffer's model is an empty stand-in then (`bufferFiles.ts`), so the
 * window's element is covered by its own ground from the frame the window is
 * there; the path line above it stands.
 *
 * The keys stay the window's, whatever the cover says (`heldTyping.ts`), so it
 * can be left; and a file not opened is read again by its button, which takes
 * no keyboard, or by `:e`.
 */

import { OverWindows } from "./OverWindows";
import { readingWords } from "./files";
import { Waiting } from "../../shell/components/shell/SurfaceState";
import { bufferName, bufferOf } from "../session/model";
import type { EditorController } from "./controller";
import { Unopened } from "./Unopened";
import type { ShownBuffer } from "./editorWindows";

export function UnreadWindows({
  controller,
}: {
  readonly controller: EditorController;
}) {
  return (
    <OverWindows controller={controller}>
      {(m) => (
        <Unread
          // Another file is another wait.
          key={m.bufferId}
          controller={controller}
          windowId={m.windowId}
          bufferId={m.bufferId}
        />
      )}
    </OverWindows>
  );
}

export function Unread({
  controller,
  windowId: window,
  bufferId: buffer,
}: ShownBuffer & { readonly controller: EditorController }) {
  const unopened = controller.unopened(buffer);
  if (unopened === undefined && !controller.beingRead(buffer)) return null;
  const { session } = controller;
  return (
    <div className="devhub-editor-unread">
      {unopened !== undefined ? (
        <Unopened
          file={unopened}
          then={() => {
            controller.goToWindowOf(window);
          }}
        />
      ) : controller.askedToRead(buffer) ? null : (
        <Waiting
          label={readingWords(bufferName(session, bufferOf(session, buffer)))}
        />
      )}
    </div>
  );
}
