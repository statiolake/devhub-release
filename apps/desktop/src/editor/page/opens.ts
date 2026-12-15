/**
 * Files main opens here (`docs/editor.md` "Opening a file from outside"):
 * each carried out with F8's `openPath` in the current window, at its line
 * and column, and the page focused.
 *
 * A `devhub --wait` open goes to a tab of its own (`pane tab new`), so
 * `:wq` closing its place leaves the person's places as they were. It is
 * followed from when a window shows it — the tree answers the tab with
 * one — until its file is closed here: no window shows its buffer any
 * more, or the buffer is gone or unloaded (`:q`, `:wq`, `:x`, `ZZ`,
 * `:bd`). Main is told once. A file main still waited on when the page
 * started had been shown already.
 */

import type { EditorOpenWire } from "../../ipc/contract";
import { bufferForPath } from "../session/buffers";
import {
  normalisePath,
  windowsShowing,
  type Session,
  type Step,
} from "../session/model";
import { openPath } from "../session/open";

/** What this needs of the controller. */
export interface OpenTarget {
  readonly store: { readonly state: Session };
  apply(step: Step): void;
  subscribe(listener: () => void): () => void;
  focus(): void;
}

export interface OpenPorts {
  /** Every open, those held for the page first; answers the files still waited on. */
  onOpen(listener: (open: EditorOpenWire) => void): Promise<readonly string[]>;
  closed(path: string): void;
}

/** Whether `path` is still open here: its buffer loaded and shown in some window. */
export function stillOpen(session: Session, path: string): boolean {
  const buffer = bufferForPath(session, path);
  if (buffer === undefined) return false;
  if (session.buffers.get(buffer)?.loaded !== true) return false;
  return windowsShowing(session, buffer).length > 0;
}

export async function followOpens(
  target: OpenTarget,
  ports: OpenPorts,
): Promise<void> {
  /** Each file waited on, and whether a window has shown it yet. */
  const waited = new Map<string, boolean>();
  const check = () => {
    const s = target.store.state;
    for (const [path, shown] of [...waited]) {
      if (stillOpen(s, path)) {
        if (!shown) waited.set(path, true);
        continue;
      }
      const buffer = bufferForPath(s, path);
      if (!shown && buffer !== undefined) continue;
      waited.delete(path);
      ports.closed(path);
    }
  };
  target.subscribe(check);
  const still = await ports.onOpen((open) => {
    target.apply(
      openPath(target.store.state, {
        path: open.path,
        ...(open.wait || open.split === "tab" ? { tab: true } : {}),
        // As `:sp {file}` and `:vs {file}`: below, to the right.
        ...(open.split === "horizontal"
          ? { split: "below" as const }
          : open.split === "vertical"
            ? { split: "right" as const }
            : {}),
        ...(open.line === undefined
          ? {}
          : {
              at: {
                lineNumber: Math.max(1, open.line),
                column: Math.max(1, open.column ?? 1),
              },
            }),
      }),
    );
    if (open.wait)
      waited.set(normalisePath(target.store.state.root, open.path), false);
    target.focus();
    check();
  });
  for (const path of still) waited.set(path, true);
  check();
}
