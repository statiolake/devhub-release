/** JSON with comments and trailing commas, as VS Code writes it. */
import { blankText } from "./blankText.js";

/**
 * A string, a comment, or a comma nothing follows. The comments looked past
 * after a comma are whole ones: none ends inside itself at a `]`, and none
 * goes on over the end of another.
 */
const PIECE =
  /"(?:[^"\\]|\\.)*"|\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|,(?=(?:\s|\/\/[^\n]*(?:\n|$)|\/\*(?:[^*]|\*(?!\/))*\*\/)*[}\]])/gu;

/**
 * `text` as plain JSON: `//` and `/* *\/` comments and trailing commas are
 * blanks, so what an error says of a place is true of the file; a string is
 * as it was.
 */
export function plainJson(text: string): string {
  return text.replace(PIECE, (piece) =>
    piece.startsWith('"') ? piece : blankText(piece),
  );
}
