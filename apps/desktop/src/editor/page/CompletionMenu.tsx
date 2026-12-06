/**
 * The command line's completion menu (`core/cmdlineComplete.ts`), in the
 * look of VS Code's suggest widget (`docs/editor.md`, "The master's decisions"): the UI
 * font, one row per match with a glyph for its kind, the typed part of the
 * name highlighted, a dim detail at the right, the selected row filled
 * with the accent. It opens below the command input at the word being
 * completed. The keys stay the line's (`<Tab>` / `<S-Tab>`); the pointer
 * picks with a press that does not take the focus from the line.
 */

import { useEffect, useRef, type ReactNode } from "react";
import type { Candidate, CompletionKind, Menu } from "../core/cmdlineComplete";
import { FileGlyph, FolderGlyph } from "./fileTree/icons";

const glyph = {
  width: 16,
  height: 16,
  viewBox: "0 0 16 16",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1,
  strokeLinejoin: "round" as const,
  strokeLinecap: "round" as const,
  "aria-hidden": true,
};

function KindGlyph({ kind }: { readonly kind: CompletionKind }): ReactNode {
  switch (kind) {
    case "directory":
      return <FolderGlyph open={false} />;
    case "file":
      return <FileGlyph />;
    case "command":
      // a prompt: chevron and cursor line
      return (
        <svg {...glyph}>
          <path d="m3.5 4.5 4 3.5-4 3.5M8.5 12h4" />
        </svg>
      );
    case "extension":
      // a puzzle piece's two lobes
      return (
        <svg {...glyph}>
          <path d="M3 6h3a1.5 1.5 0 1 1 3 0h4v7H3z" />
        </svg>
      );
    case "option":
      // two sliders
      return (
        <svg {...glyph}>
          <path d="M2 5h12M2 11h12" />
          <circle cx="10" cy="5" r="1.5" />
          <circle cx="6" cy="11" r="1.5" />
        </svg>
      );
    case "buffer":
      // two sheets
      return (
        <svg {...glyph}>
          <path d="M5.5 2.5h6v9h-6z" />
          <path d="M3.5 5v8.5h6" />
        </svg>
      );
  }
}

function Label({ candidate }: { readonly candidate: Candidate }): ReactNode {
  const { label, match } = candidate;
  if (match === undefined) return label;
  return (
    <>
      {label.slice(0, match[0])}
      <span className="devhub-editor-suggest-match">
        {label.slice(match[0], match[1])}
      </span>
      {label.slice(match[1])}
    </>
  );
}

/** The id of row `index`, for `aria-activedescendant` on the line's input. */
export const completionRowId = (index: number): string =>
  `devhub-editor-suggest-${index}`;
export const COMPLETION_LIST_ID = "devhub-editor-suggest";

export function CompletionMenu({
  menu,
  left,
  top,
  onPick,
}: {
  readonly menu: Menu;
  /** Where the menu's left edge and top edge are, in the page. */
  readonly left: number;
  readonly top: number;
  readonly onPick: (index: number) => void;
}) {
  const selected = useRef<HTMLDivElement>(null);
  useEffect(() => {
    selected.current?.scrollIntoView?.({ block: "nearest" });
  }, [menu.selected]);
  return (
    <div
      id={COMPLETION_LIST_ID}
      className="devhub-editor-suggest"
      role="listbox"
      aria-label="Completions"
      style={{ left, top }}
      // a press must not take the focus from the line
      onMouseDown={(event) => {
        event.preventDefault();
      }}
    >
      {menu.candidates.map((candidate, index) => (
        <div
          key={candidate.text}
          id={completionRowId(index)}
          ref={index === menu.selected ? selected : undefined}
          className="devhub-editor-suggest-row"
          role="option"
          aria-selected={index === menu.selected}
          onClick={() => {
            onPick(index);
          }}
        >
          <span className="devhub-editor-suggest-icon">
            <KindGlyph kind={candidate.kind} />
          </span>
          <span className="devhub-editor-suggest-label">
            <Label candidate={candidate} />
          </span>
          {candidate.detail === undefined ? null : (
            <span className="devhub-editor-suggest-detail">
              {candidate.detail}
            </span>
          )}
        </div>
      ))}
    </div>
  );
}
