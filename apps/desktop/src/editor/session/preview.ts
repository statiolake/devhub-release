/**
 * The Markdown preview's window: `docs/editor.md` "Markdown preview". What it
 * draws is the page's.
 */

import type { BufferId } from "../core/types";
import {
  windowShowing,
  addEntry,
  bufferOf,
  currentWindowIfAny,
  ok,
  pane,
  paneOf,
  isShown,
  withBuffer,
  type Session,
  type SessionStep,
} from "./model";
import type { PageId } from "../../model/ids";
import { splitWindow } from "./windows";

export function previewOf(
  session: Session,
  preview: BufferId,
): PageId | undefined {
  const entry = session.buffers.get(preview);
  return entry?.kind === "preview" ? entry.previewOf : undefined;
}

export function previewWindow(
  session: Session,
  windowId: PageId,
): PageId | undefined {
  for (const entry of session.buffers.values()) {
    if (entry.kind !== "preview" || entry.previewOf !== windowId) continue;
    const shown = windowShowing(session, entry.number);
    if (shown !== undefined) return shown;
  }
  return undefined;
}

export function togglePreview(session: Session): SessionStep {
  const win = currentWindowIfAny(session);
  if (win === undefined) return ok(session);
  const shown =
    bufferOf(session, win.bufferId).kind === "preview"
      ? win.id
      : previewWindow(session, win.id);
  if (shown !== undefined)
    return ok(session, [pane("close", paneOf(shown), "--alone")]);
  // A preview buffer no window shows is taken again, rather than one more made.
  const spare = [...session.buffers.values()].find(
    (entry) => entry.kind === "preview" && !isShown(session, entry.number),
  );
  let s = session;
  let bufferId: BufferId;
  if (spare === undefined) {
    const added = addEntry(s, {
      kind: "preview",
      previewOf: win.id,
    });
    s = added.session;
    bufferId = added.bufferId;
  } else {
    s = withBuffer(s, { ...spare, previewOf: win.id });
    bufferId = spare.number;
  }
  return splitWindow(s, {
    side: "right",
    windowId: win.id,
    on: { kind: "buffer", bufferId },
    focus: false,
    bound: true,
  });
}
