/**
 * Every chord there is, on one sheet.
 *
 * `Cmd+Q ?`. **Nothing here is written down.** The rows arrive from main, built
 * from the command registry (`model/commands.ts`) and from the table actually
 * in effect — so a person who rebound a key reads their own keyboard rather
 * than DevHub's shipped one, and a command added later appears without anybody
 * remembering to add it. A hand-written help sheet is a second table to keep in
 * step with the first, and it is always the one that is out of date.
 *
 * Not a picker, and that is the exception rather than a lapse: a picker is for
 * choosing, and there is nothing here to choose. It is a reference you read and
 * close.
 */

import { createPortal } from "react-dom";
import { useFloatHost } from "../components/shell/floatHost";
import { useInitialFocus } from "./initialFocus";
import type { ChordHelpRowWire } from "../../ipc/contract";
import { displayKeys } from "../../model/keyNotation";
import { useKeysOffPanes } from "../window/keysOffPanes";

export interface ChordHelpProps {
  readonly rows: readonly ChordHelpRowWire[];
  readonly onDismiss: () => void;
}

export function ChordHelp({ rows, onDismiss }: ChordHelpProps) {
  const host = useFloatHost();
  useKeysOffPanes();
  // The sheet takes the keyboard so that Escape reaches it. Nothing else on
  // this layer is focusable while it stands, so there is nowhere for a key to
  // go that is not here.
  const sheet = useInitialFocus<HTMLDivElement>();

  return createPortal(
    <div
      className="picker-layer mac"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onDismiss();
      }}
    >
      <div
        ref={sheet}
        className="picker chord-help"
        role="dialog"
        aria-modal="true"
        aria-label="キーボードショートカット"
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === "Escape" || event.key === "Enter") {
            event.preventDefault();
            onDismiss();
          }
        }}
      >
        <h1 className="chord-help-title">キーボードショートカット</h1>
        <p className="chord-help-note">
          DevHub のコマンドはすべて 2 打鍵: プレフィックスの後に 1
          キー。何にも対応しないキーはコードをキャンセルし、どこにも届きません。
        </p>
        <ul className="chord-help-rows">
          {rows.map((row) => (
            <li key={row.commandId} className="chord-help-row">
              <span className="chord-help-keys">
                {row.chords.map((chord) => (
                  <kbd key={chord}>{displayKeys(chord)}</kbd>
                ))}
              </span>
              <span className="chord-help-label">
                {row.label}
                {row.needs ? (
                  <span className="chord-help-needs"> {row.needs}</span>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
        <div className="picker-footer chord-help-footer">
          <button type="button" className="mac-button" onClick={onDismiss}>
            完了
          </button>
        </div>
      </div>
    </div>,
    host,
  );
}
