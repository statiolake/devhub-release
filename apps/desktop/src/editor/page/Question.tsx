/**
 * A command's question (`ChangeContext.ask`, `:s///c`) while it waits: the
 * one float (`.mac-float`) at the bottom right of the windows, in the UI
 * font, the quoted buffer text in the editor's, and each
 * answer as a keybinding label and what it does. The keys go to the
 * engine, not to this.
 */

import type { Question as Asked } from "../core/context";
import type { CSSProperties } from "react";
import type { LayoutRect as Rect } from "../../model/windowLayout";

/** A question's width at most, and its margin from the windows' edges. */
const QUESTION_WIDTH = 450;
const QUESTION_MARGIN = 10;

/** Where a question sits: the bottom right of `area`, its bottom edge `QUESTION_MARGIN` above the area's. */
function questionStyle(area: Rect): CSSProperties {
  const width = Math.max(
    0,
    Math.min(QUESTION_WIDTH, area.width - 2 * QUESTION_MARGIN),
  );
  return {
    left: area.x + area.width - QUESTION_MARGIN - width,
    top: area.y + area.height - QUESTION_MARGIN,
    width,
  };
}

/** How a key is written on its chip (`<C-e>` as `Ctrl+E`, `<Esc>` as `Esc`). */
export function keyLabel(key: string): string {
  const m = /^<(?:([CMDS])-)?(.+)>$/u.exec(key);
  if (!m) return key;
  const mod = { C: "Ctrl+", M: "Alt+", D: "Cmd+", S: "Shift+" }[m[1] ?? ""];
  const name = m[2].length === 1 ? m[2].toUpperCase() : m[2];
  return `${mod ?? ""}${name}`;
}

function QuestionGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" />
      <path
        d="M6.25 6.25a1.75 1.75 0 1 1 2.5 1.6c-.5.25-.75.6-.75 1.15v.25"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
      />
      <circle cx="8" cy="11.25" r=".75" fill="currentColor" />
    </svg>
  );
}

export function Question({
  area,
  question,
}: {
  readonly area: Rect;
  readonly question: Asked;
}) {
  return (
    <div
      className="mac-float devhub-editor-question"
      role="status"
      aria-live="polite"
      style={questionStyle(area)}
    >
      <span className="devhub-editor-question-icon">
        <QuestionGlyph />
      </span>
      <span className="devhub-editor-question-body">
        <span className="devhub-editor-question-text">{question.text}</span>
        {question.quoted === undefined ? null : (
          <span className="devhub-editor-question-quoted">
            {question.quoted}
          </span>
        )}
      </span>
      <span className="devhub-editor-question-answers">
        {question.answers
          .filter((a) => a.hidden !== true)
          .map((a) => (
            <span key={a.key} className="devhub-editor-question-answer">
              <kbd className="mac-keycap">{keyLabel(a.key)}</kbd>
              {a.label}
            </span>
          ))}
      </span>
    </div>
  );
}
