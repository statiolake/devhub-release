/**
 * A file's name on one line, cut in its middle where it is longer than its
 * place: how it begins and how it ends (`conversationTr….test.tsx`) are both
 * what tells it from the names beside it (`docs/design-language.md`, "A cut
 * keeps the end that tells things apart").
 */

import type { ReactNode } from "react";

/** How many characters before its extensions the end keeps. */
const KEPT = 4;

/**
 * `name` in the part that gives way and the end that stays: its extensions
 * and a few characters before them. One not much longer than that end is not
 * parted.
 */
export function splitName(name: string): {
  readonly start: string;
  readonly end: string;
} {
  const extensions = /(?:\.[^./\s]{1,10}){1,2}$/u.exec(name)?.[0] ?? "";
  const rest = [...name.slice(0, name.length - extensions.length)];
  if (rest.length <= KEPT * 2) return { start: "", end: name };
  return {
    start: rest.slice(0, -KEPT).join(""),
    end: rest.slice(-KEPT).join("") + extensions,
  };
}

export function CutName({
  name,
  draw = (text) => text,
}: {
  readonly name: string;
  /** How a part of it is drawn, `at` where it begins in it: a query's matches marked, say. */
  readonly draw?: (text: string, at: number) => ReactNode;
}) {
  const { start, end } = splitName(name);
  return (
    // The whole name once, for a reader: the parts are how it is drawn.
    <span className="cut-name" aria-label={name}>
      {start === "" ? null : (
        <span className="cut-name-start" aria-hidden="true">
          {draw(start, 0)}
        </span>
      )}
      <span className="mac-path-tail" aria-hidden="true">
        {draw(end, start.length)}
      </span>
    </span>
  );
}

/** What comes before a name and gives way first, from its start: what is next to the name stays longest. Longer than an ellipsis, it is gone where only a part of one has room. */
export function CutLead({ text }: { readonly text: string }) {
  return (
    <span
      className="mac-path-head"
      data-cut-whole={text.length > 2 ? "" : undefined}
    >
      {text}
    </span>
  );
}
