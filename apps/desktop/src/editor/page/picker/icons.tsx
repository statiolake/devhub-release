/**
 * The picker's glyphs: a file and a search match, neutral, one ink, 16 px
 * on a 16 px grid, in the line of VS Code's codicons (the file tree's
 * set). No colour per file type: the name says what a file is.
 */

const svg = {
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

export function FileGlyph() {
  return (
    <svg {...svg}>
      <path d="M3.5 1.5h6l3 3v10h-9z" />
      <path d="M9.5 1.5v3h3" />
    </svg>
  );
}

/** The query field's glyph: a magnifier. */
export function SearchGlyph() {
  return (
    <svg {...svg}>
      <circle cx="7" cy="7" r="4.5" />
      <path d="m10.5 10.5 4 4" />
    </svg>
  );
}

/** A symbol: a cube, in the line of the codicon for a symbol. */
export function SymbolGlyph() {
  return (
    <svg {...svg}>
      <path d="M8 1.5 13.5 4.5v7L8 14.5l-5.5-3v-7z" />
      <path d="M2.5 4.5 8 7.5l5.5-3M8 7.5v7" />
    </svg>
  );
}
