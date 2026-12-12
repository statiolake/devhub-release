/**
 * The command line — `Cmd+Q :` (`docs/keybindings.md` "The command line").
 *
 * One line of the Editor's own component (`editor/page/lineEditor.ts`), the
 * same the Editor's `:` is: Monaco and the Vim engine, in insert mode, the
 * lines run before above it. **Nothing here is written down**: the entries
 * arrive from main (`model/commandLineEntries.ts`), and completion is what
 * the interpreter says the table offers at the caret (`complete`). The
 * sheet closes with the line as its response; main reads and runs it
 * through the path its key takes, and a line it refuses comes back with
 * why under it (`note`).
 */

import { useEffect, useRef, useState } from "react";
import type { CommandLineEntryWire } from "../../ipc/contract";
import { complete } from "../../model/commandLine";
import { commandLineTable } from "../../model/commandLineEntries";
import { LineEditor } from "../../editor/page/lineEditor";
import { documentCommands } from "../window/documentCommands";

export interface CommandLineSheetProps {
  readonly entries: readonly CommandLineEntryWire[];
  readonly history: readonly string[];
  readonly start: string;
  readonly note: string | undefined;
  /** The line to run, or nothing when it was closed without running. */
  readonly onDismiss: (line?: string) => void;
}

export function CommandLineSheet({
  entries,
  history,
  start,
  note,
  onDismiss,
}: CommandLineSheetProps) {
  const root = useRef<HTMLDivElement>(null);
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  /** A completion that failed, said under the line until the next. */
  const [failure, setFailure] = useState<string | undefined>();
  // A sheet is one modal (`PickerApp` keys it by its id) and its request
  // is fixed: main opens another to change it. The document drawing the
  // modals again (any modal opened or closed, a notice) hands the same
  // request in new arrays; the line made for the sheet stays, with what
  // was typed in it.
  const request = useRef({ entries, history, start });

  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const made = request.current;
    const table = commandLineTable(made.entries);
    const line = new LineEditor({
      root: element,
      history: made.history,
      start: made.start,
      // The line's commands take no typed values a set lists: nothing to look up.
      complete: (text, caret) => complete(table, text, caret, () => []),
      submit: (text) => {
        dismiss.current(text);
      },
      cancel: () => {
        dismiss.current();
      },
      say: setFailure,
      commands: documentCommands,
      optionIsMeta: () => false,
    });
    // The keyboard placed on the modal layer lands in the line (`window/keyboard.ts`).
    element.querySelector("textarea")?.setAttribute("data-focus-home", "");
    return () => {
      line.dispose();
    };
  }, []);

  return (
    <div
      className="mac-scrim mac"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) dismiss.current();
      }}
    >
      <section
        className="mac-sheet picker command-line-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="コマンドライン"
      >
        <div className="picker-search command-line-field">
          <span className="command-line-colon" aria-hidden="true">
            :
          </span>
          <div ref={root} className="command-line-editor" />
        </div>
        {note === undefined && failure === undefined ? null : (
          <footer className="picker-footer">
            {[note, failure].map((text) =>
              text === undefined ? null : (
                <div
                  key={text}
                  className="picker-note mac-caption"
                  role="alert"
                >
                  {text}
                </div>
              ),
            )}
          </footer>
        )}
      </section>
    </div>
  );
}
