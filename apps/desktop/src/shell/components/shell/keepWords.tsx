import type { ReactNode } from "react";

/**
 * A key as the settings write it (`<D-t>`), or an option of a command
 * (`--root`, `-u`). A path's or a name's own hyphen begins neither.
 */
const WORD = /((?:<[^\s<>]+>)+|(?<![\w/.~:-])--?[A-Za-z][\w-]*)/u;

/**
 * `text` with each key and option in it kept on one line (`.mac-word`): a
 * browser breaks a line after a hyphen, and half a key is no key.
 */
export function keepWords(text: string): ReactNode {
  const parts = text.split(WORD);
  if (parts.length === 1) return text;
  return parts.map((part, index) =>
    index % 2 === 1 ? (
      <span key={index} className="mac-word">
        {part}
      </span>
    ) : (
      part
    ),
  );
}
