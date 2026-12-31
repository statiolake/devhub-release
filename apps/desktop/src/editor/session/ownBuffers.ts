/**
 * The buffers the session has one of, made the first time they are asked for
 * and drawn by the page. Several windows may show one.
 */

import type { BufferId } from "../core/types";
import {
  windowShowing,
  addEntry,
  type Session,
  type WithBuffer,
} from "./model";
import type { PageId } from "../../model/ids";
import type { BufferKind } from "../../model/editorSessionFile";

export type OwnKind = Extract<BufferKind, "files" | "lspTrace">;

export function ownBuffer(
  session: Session,
  kind: OwnKind,
): BufferId | undefined {
  for (const entry of session.buffers.values())
    if (entry.kind === kind) return entry.number;
  return undefined;
}

export function withOwnBuffer(session: Session, kind: OwnKind): WithBuffer {
  const buffer = ownBuffer(session, kind);
  if (buffer !== undefined) return { session, bufferId: buffer };
  return addEntry(session, { kind });
}

export function ownWindow(session: Session, kind: OwnKind): PageId | undefined {
  return windowShowing(session, ownBuffer(session, kind));
}
