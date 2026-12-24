/**
 * The buffers the session has one of, by their kind: the file tree
 * (`docs/editor.md` "The file tree") and the LSP trace
 * (`docs/language-servers.md` "The LSP trace"). Each is made the first time
 * it is asked for; the page draws it, at its place in the Workspace's tree
 * like any window. Several windows may show one.
 */

import {
  addEntry,
  windowsShowing,
  type BufferNumber,
  type Session,
  type WindowId,
} from "./model";
import type { BufferKind } from "../../model/editorSessionFile";

export type OwnKind = Extract<BufferKind, "files" | "lspTrace">;

/** The session's one buffer of `kind`, if it has made it. */
export function ownBuffer(
  session: Session,
  kind: OwnKind,
): BufferNumber | undefined {
  for (const entry of session.buffers.values())
    if (entry.kind === kind) return entry.number;
  return undefined;
}

/** The session with its one buffer of `kind`, made now when it had none. */
export function withOwnBuffer(
  session: Session,
  kind: OwnKind,
): { readonly session: Session; readonly buffer: BufferNumber } {
  const buffer = ownBuffer(session, kind);
  if (buffer !== undefined) return { session, buffer };
  return addEntry(session, { kind, readOnly: true });
}

/**
 * The window of it the keys go to: the current one when it shows it
 * (`windowsShowing` puts it first), else the first that does.
 */
export function ownWindow(
  session: Session,
  kind: OwnKind,
): WindowId | undefined {
  const buffer = ownBuffer(session, kind);
  return buffer === undefined ? undefined : windowsShowing(session, buffer)[0];
}
