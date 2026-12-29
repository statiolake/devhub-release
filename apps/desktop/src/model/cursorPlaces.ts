/**
 * Where the cursors of a buffer are: what the Editor's engine and its buffers
 * hand each other (`editor/core/types.ts`), and what a kept session has of
 * each window (`editorSessionFile.ts`).
 */

import type { Pos } from "../../../../packages/extension-api/devhub.js";

/**
 * Where one cursor is, as a buffer keeps it: Monaco's `Selection`, read as
 * `head` (the selection's position) and `anchor` (its selection start).
 * Outside visual mode `anchor` equals `head`.
 */
export interface CursorPlace {
  readonly head: Pos;
  readonly anchor: Pos;
}

/**
 * Cursors as a buffer keeps them: at least one, in normal form (sorted by
 * head, no two heads equal; `editor/core/cursors.ts` normalises), and which is the
 * primary.
 */
export interface CursorPlaces<C extends CursorPlace = CursorPlace> {
  readonly cursors: readonly C[];
  readonly primary: number;
}
