/**
 * The Editor's glyphs, for the file tree and the pickers: a neutral set in
 * the line of VS Code's codicons (its Minimal file icon theme), one ink, 16 px on a 16 px grid. No colour per file
 * type: the name says what a file is.
 */

import {
  LineSign,
  FILE_SIGN,
  FOLDER_SIGN,
  CHEVRON_SIGN,
} from "../../shell/components/signs";

const size = { width: 16, height: 16, strokeWidth: 1 };

export function Chevron({ open }: { readonly open: boolean }) {
  return (
    <LineSign {...size} strokeWidth={1.2}>
      {open ? CHEVRON_SIGN.down : CHEVRON_SIGN.right}
    </LineSign>
  );
}

export function FolderGlyph({ open }: { readonly open: boolean }) {
  return open ? (
    <LineSign {...size}>
      <path d="M1.5 12.5v-9h4l1.5 1.5h5.5v2" />
      <path d="M1.5 12.5 3.5 7.5h11l-2 5z" />
    </LineSign>
  ) : (
    <LineSign {...size}>{FOLDER_SIGN}</LineSign>
  );
}

export function FileGlyph() {
  return <LineSign {...size}>{FILE_SIGN}</LineSign>;
}

/** A symbol: a cube, in the line of the codicon for a symbol. */
export function SymbolGlyph() {
  return (
    <LineSign {...size}>
      <path d="M8 1.5 13.5 4.5v7L8 14.5l-5.5-3v-7z" />
      <path d="M2.5 4.5 8 7.5l5.5-3M8 7.5v7" />
    </LineSign>
  );
}
