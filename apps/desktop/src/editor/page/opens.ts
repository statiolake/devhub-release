/**
 * Files main opens here (`docs/editor.md` "Opening a file from outside"):
 * each carried out with F8's `openPath` in the current window, at its line
 * and column, and the page focused.
 *
 * A `devhub --wait` open goes to a tab page of its own, so `:wq` closes
 * it: the Editor's last window never closes (E444), and a commit message
 * opened there would leave nothing for `:q` to close. It is followed until
 * its file is closed here — no window shows its buffer any more, or the
 * buffer is gone or unloaded (`:q`, `:wq`, `:x`, `ZZ`, `:bd`) — and main is
 * told, once.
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
  const waited = new Set<string>();
  const check = () => {
    for (const path of [...waited]) {
      if (stillOpen(target.store.state, path)) continue;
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
        // As `:sp {file}` and `:vs {file}` (no 'splitbelow' / 'splitright').
        ...(open.split === "horizontal"
          ? { split: "above" as const }
          : open.split === "vertical"
            ? { split: "left" as const }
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
      waited.add(normalisePath(target.store.state.root, open.path));
    target.focus();
    check();
  });
  for (const path of still) waited.add(path);
  check();
}
