/**
 * The file tree's glyphs: a neutral set in the line of VS Code's codicons
 * (its Minimal file icon theme): a chevron twisty, a folder (open or
 * closed) and a file, one ink, 16 px on a 16 px grid. No colour per file
 * type: the name says what a file is.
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

export function Chevron({ open }: { readonly open: boolean }) {
  return (
    <svg {...svg} strokeWidth={1.2}>
      {open ? (
        <path d="M4.5 6.25 8 9.75l3.5-3.5" />
      ) : (
        <path d="M6.25 4.5 9.75 8l-3.5 3.5" />
      )}
    </svg>
  );
}

export function FolderGlyph({ open }: { readonly open: boolean }) {
  return open ? (
    <svg {...svg}>
      <path d="M1.5 12.5v-9h4l1.5 1.5h5.5v2" />
      <path d="M1.5 12.5 3.5 7.5h11l-2 5z" />
    </svg>
  ) : (
    <svg {...svg}>
      <path d="M1.5 3.5h4L7 5h7.5v7.5h-13z" />
    </svg>
  );
}

export function FileGlyph() {
  return (
    <svg {...svg}>
      <path d="M3.5 1.5h6l3 3v10h-9z" />
      <path d="M9.5 1.5v3h3" />
    </svg>
  );
}
