/**
 * A file of a Workspace, by the side it is on (`docs/container-workspaces.md`,
 * "Path mapping"): what the Editor, the bridge to it and the language servers
 * name one by. Its side is always said; only what is stored on disk leaves
 * the machine's out (`StoredFile`, `editorSessionFile.ts`).
 */

import { isRecord } from "./record.js";

/**
 * The two sides of a Workspace: `machine`, where its files are; `toolchain`,
 * where its programs run. Without a container the toolchain is the machine.
 */
export const WORKSPACE_SIDES = ["machine", "toolchain"] as const;

export type WorkspaceSide = (typeof WORKSPACE_SIDES)[number];

export function isWorkspaceSide(value: unknown): value is WorkspaceSide {
  return WORKSPACE_SIDES.some((side) => side === value);
}

/**
 * An absolute path on one side: on the machine, or in the toolchain — a
 * **container file**, outside every mount. Without a container a file is
 * always the machine's.
 */
export interface FileRef {
  readonly on: WorkspaceSide;
  readonly path: string;
}

export function isFileRef(value: unknown): value is FileRef {
  if (!isRecord(value)) return false;
  const { on, path } = value as Partial<Record<keyof FileRef, unknown>>;
  return (
    isWorkspaceSide(on) && typeof path === "string" && path.startsWith("/")
  );
}

/** The machine's file at `path`. */
export function machineFile(path: string): FileRef {
  return { on: "machine", path };
}

export function sameFile(
  one: FileRef | undefined,
  other: FileRef | undefined,
): boolean {
  return one?.on === other?.on && one?.path === other?.path;
}

/** `file` as one string (`machine:/a`, `toolchain:/usr/lib/x.rs`). */
export function fileKey(file: FileRef): string {
  return `${file.on}:${file.path}`;
}

/** The file a `fileKey` is of. */
export function fileOfKey(key: string): FileRef {
  const at = key.indexOf(":");
  const on = key.slice(0, at);
  if (!isWorkspaceSide(on)) throw new Error(`${key} is not a file's key`);
  return { on, path: key.slice(at + 1) };
}
