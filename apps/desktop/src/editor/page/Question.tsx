/**
 * A command's question (`ChangeContext.ask`, `:s///c`), in the message row
 * while it waits (decision 9): the question in the UI font, the quoted
 * buffer text in the editor's, and each answer as a key and what it does,
 * as VS Code shows a keybinding. The keys go to the engine, not to this.
 */

import type { Question as Asked } from "../core/context";
import type { Rect } from "../session/layout";
import { box } from "./CommandLine";

/** How a key is written on its chip (`<C-e>` as `Ctrl+E`, `<Esc>` as `Esc`). */
export function keyLabel(key: string): string {
  const m = /^<(?:([CMDS])-)?(.+)>$/u.exec(key);
  if (!m) return key;
  const mod = { C: "Ctrl+", M: "Alt+", D: "Cmd+", S: "Shift+" }[m[1] ?? ""];
  const name = m[2].length === 1 ? m[2].toUpperCase() : m[2];
  return `${mod ?? ""}${name}`;
}

export function Question({
  rect,
  question,
}: {
  readonly rect: Rect;
  readonly question: Asked;
}) {
  return (
    <div
      className="devhub-editor-question"
      role="status"
      aria-live="polite"
      style={box(rect)}
    >
      <span className="devhub-editor-question-text">{question.text}</span>
      {question.quoted === undefined ? null : (
        <span className="devhub-editor-question-quoted">{question.quoted}</span>
      )}
      <span className="devhub-editor-question-answers">
        {question.answers
          .filter((a) => a.hidden !== true)
          .map((a) => (
            <span key={a.key} className="devhub-editor-question-answer">
              <kbd>{keyLabel(a.key)}</kbd>
              {a.label}
            </span>
          ))}
      </span>
    </div>
  );
}
