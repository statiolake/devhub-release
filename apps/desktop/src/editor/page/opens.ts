/**
 * Files main opens here (`docs/editor.md` "Opening a file from outside"). A
 * `--wait` is followed from when a window shows its file — the tree answers the
 * tab with one — until the file is closed here (`main/editorHost/opens.ts` says
 * what closes it). A file main still waited on when the page started had been
 * shown already.
 */

import type { EditorController } from "./controller";
import { normalisePath } from "../../model/pathNames";
import { machineFile } from "../../model/workspaceFile";
import type { EditorOpenWire } from "../../ipc/editor";
import { bufferOfFile } from "../session/buffers";
import { isLoaded, isShown, type Session } from "../session/model";
import { openPath, placeOf } from "../session/open";
import { openOutside, type OutsideOpener } from "./openOutside";

export interface OpenTarget
  extends OutsideOpener,
    Pick<EditorController, "subscribe" | "focus" | "apply"> {}

export interface OpenPorts {
  /**
   * Hears every open, those held for the page first; answers the files still
   * waited on.
   */
  onOpen(listener: (open: EditorOpenWire) => void): Promise<readonly string[]>;
  closed(path: string): void;
}

export function stillOpen(session: Session, path: string): boolean {
  const buffer = bufferOfFile(session, machineFile(path));
  return (
    buffer !== undefined &&
    isLoaded(session, buffer) &&
    isShown(session, buffer)
  );
}

export async function followOpens(
  target: OpenTarget,
  ports: OpenPorts,
): Promise<void> {
  /** Whether a window has shown each file yet. */
  const waited = new Map<string, boolean>();
  const check = () => {
    const s = target.session;
    for (const [path, shown] of [...waited]) {
      if (stillOpen(s, path)) {
        if (!shown) waited.set(path, true);
        continue;
      }
      const buffer = bufferOfFile(s, machineFile(path));
      if (!shown && buffer !== undefined) continue;
      waited.delete(path);
      ports.closed(path);
    }
  };
  target.subscribe(check);
  const still = await ports.onOpen((open) => {
    const state = target.session;
    const focus = open.focus !== false;
    const opened = { file: machineFile(open.path), ...placeOf(open) };
    target.apply(
      open.wait || open.split === "tab"
        ? openPath(state, { ...opened, tab: true })
        : open.split === undefined
          ? openOutside(target, {
              ...opened,
              ...(state.current === undefined ? {} : { beside: state.current }),
              focus,
            })
          : // As `:sp {file}` and `:vs {file}`: below, to the right.
            openPath(state, {
              ...opened,
              split: open.split === "horizontal" ? "down" : "right",
              focus,
            }),
    );
    if (open.wait)
      waited.set(normalisePath(target.session.root, open.path), false);
    if (focus) target.focus();
    check();
  });
  for (const path of still) waited.set(path, true);
  check();
}
