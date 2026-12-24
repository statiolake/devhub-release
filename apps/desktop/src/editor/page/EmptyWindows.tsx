/**
 * A window on an unnamed buffer with nothing in it: the keys that bring a
 * file there stand in its middle until something is typed. They are only
 * read: the caret, the keys and the pointer are the text's.
 */

import { OverWindows } from "./OverWindows";
import { useSyncExternalStore } from "react";
import { KeyHints } from "../../shell/components/shell/KeyHints";
import { bufferOf, isModified } from "../session/model";
import { pickFiles, pickGrep } from "../core/actions/pickers";
import type { EditorController } from "./controller";
import { onPersonBindings, personGeneration } from "./personKeymap";

export function EmptyWindows({
  controller,
}: {
  readonly controller: EditorController;
}) {
  useSyncExternalStore(onPersonBindings, personGeneration);
  return (
    <OverWindows controller={controller}>
      {(m) => {
        const buffer = bufferOf(controller.session, m.buffer);
        if (
          buffer.kind !== "untitled" ||
          isModified(buffer) ||
          m.editor.getModel()?.getValueLength() !== 0
        )
          return null;
        const hints = [pickFiles, pickGrep].map((action) => ({
          name: action.title,
          keys: controller.keysOf("action", action.id)[0],
        }));
        return (
          <div className="devhub-editor-hints">
            <KeyHints
              hints={[...hints, { name: "名前でファイルを開く", keys: ":e" }]}
            />
          </div>
        );
      }}
    </OverWindows>
  );
}
