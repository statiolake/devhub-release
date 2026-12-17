/**
 * Files main opens here (`docs/editor.md` "Opening a file from outside"):
 * each in the Editor window last used, which switches its buffer as `:e`
 * does (`openOutside`); with no Editor window in the tab, the window that
 * shows it, else a new window right of the current one. An extension's
 * split or tab is a new window as asked. At its line and column, and the
 * page focused — but for an Agent's open (`focus: false`), which leaves the
 * keys where they are (#335).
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
import { openOutside, type OutsideOpener } from "./openOutside";

/** What this needs of the controller. */
export interface OpenTarget extends OutsideOpener {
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
    const at =
      open.line === undefined
        ? undefined
        : {
            lineNumber: Math.max(1, open.line),
            column: Math.max(1, open.column ?? 1),
          };
    const state = target.store.state;
    const focus = open.focus !== false;
    // A tab or a split asked for is a new window; anything else is the
    // Editor window last used's (`openOutside`).
    const file = { path: open.path, ...(at === undefined ? {} : { at }) };
    target.apply(
      open.wait || open.split === "tab"
        ? openPath(state, { ...file, tab: true })
        : open.split === undefined
          ? openOutside(target, {
              ...file,
              ...(state.current === undefined ? {} : { beside: state.current }),
              focus,
            })
          : // As `:sp {file}` and `:vs {file}`: below, to the right.
            openPath(state, {
              ...file,
              split: open.split === "horizontal" ? "below" : "right",
              focus,
            }),
    );
    if (open.wait)
      waited.set(normalisePath(target.store.state.root, open.path), false);
    if (focus) target.focus();
    check();
  });
  for (const path of still) waited.set(path, true);
  check();
}
