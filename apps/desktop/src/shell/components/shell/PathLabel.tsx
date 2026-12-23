/**
 * A filesystem path on one line. The last segment is what is looked for, so
 * the folders before it give way first, and from their start: `…/git/devhub`
 * (`CutLead`). A name longer than the line is cut in its middle (`CutName`).
 * The separator goes with the name.
 */

import { CutLead, CutName } from "./CutName";

export function splitPath(path: string): {
  readonly head: string;
  readonly tail: string;
} {
  const cut = path.lastIndexOf("/");
  // No separator, or the path *is* a root child: there is nothing to give way,
  // so the whole string is the part that has to be kept.
  if (cut <= 0) return { head: "", tail: path };
  return { head: path.slice(0, cut), tail: path.slice(cut) };
}

export function PathLabel({
  path,
  whole = path,
}: {
  readonly path: string;
  /** The path a hover says, where `path` is said from a folder. */
  readonly whole?: string;
}) {
  const { head, tail } = splitPath(path);
  return (
    // The whole path for a screen reader and for hover; its parts are a
    // presentation of it and are hidden from the accessibility tree.
    <span className="mac-path" title={whole} aria-label={path}>
      <span className="mac-path-line" aria-hidden="true">
        {head && <CutLead text={head} />}
        <CutName name={tail} />
      </span>
    </span>
  );
}
