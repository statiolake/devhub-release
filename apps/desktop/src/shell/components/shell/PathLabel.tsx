/**
 * A filesystem path on one line. The last segment is what is looked for, so the
 * folders before it give way first, and from their start: `…/git/devhub`. The
 * separator goes with the name.
 */

import { CutLead, CutName } from "./CutName";

export function splitPath(path: string): {
  readonly head: string;
  readonly tail: string;
} {
  const cut = path.lastIndexOf("/");
  // No separator, or the path *is* a root child: there is nothing to give way.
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
    <span className="mac-path" title={whole} aria-label={path}>
      <span className="mac-path-line" aria-hidden="true">
        {head && <CutLead text={head} />}
        <CutName name={tail} />
      </span>
    </span>
  );
}
