/**
 * The Editor's pickers' candidates (`docs/editor-tasks.md` P1, P2): what
 * each source lists, and how one is named. Listing, ranking, the order and
 * the selection are the one picker's (`model/picker.ts`, drawn by
 * `shell/components/shell/Picker.tsx`); `pickers.ts` feeds it the search's
 * batches, `Picker.tsx` here says how a candidate is drawn as its row.
 *
 * - **files** and **buffers** are ranked by the one scorer, a path's
 *   basename first.
 * - **grep**'s items are the search's own results for the query, in its
 *   order: nothing is filtered (`ordered`).
 */

import type { BufferNumber } from "../../session/model";

export type PickerSource = "files" | "buffers" | "grep" | "symbols";

export type PickerItem =
  /** A file of the Workspace's folder, `path` relative to it. */
  | { readonly kind: "file"; readonly path: string }
  /** A buffer: `name` as `:ls` gives it, `path` its file's absolute path when it has one. */
  | {
      readonly kind: "buffer";
      readonly number: BufferNumber;
      readonly name: string;
      readonly path?: string;
      readonly modified: boolean;
    }
  /**
   * A grep match: `path` relative to the folder, the 1-based line, and the
   * match as UTF-16 columns of `text` (1-based; `length` 0 when its end is
   * not known).
   */
  /**
   * A symbol of the buffer (`gO`, `symbols.ts`): LSP's kind by name, the
   * containers' names, the position of its name (UTF-16 column, 1-based) and
   * the buffer's absolute path.
   */
  | {
      readonly kind: "symbol";
      readonly name: string;
      readonly symbolKind: string;
      readonly detail?: string;
      readonly container?: string;
      readonly line: number;
      readonly column: number;
      readonly path: string;
    }
  | {
      readonly kind: "match";
      readonly path: string;
      readonly line: number;
      readonly column: number;
      readonly length: number;
      readonly text: string;
    };

/** How the search behind the list stands. */
export interface PickerStatus {
  /** Still listing or searching. */
  readonly loading: boolean;
  /** The search stopped at its cap: there are more. */
  readonly capped: boolean;
  readonly error?: string;
  readonly warning?: string;
}

/** What identifies an item across batches and rankings. */
export function itemKey(item: PickerItem): string {
  switch (item.kind) {
    case "file":
      return `f:${item.path}`;
    case "buffer":
      return `b:${String(item.number)}`;
    case "match":
      return `m:${item.path}:${String(item.line)}:${String(item.column)}`;
    case "symbol":
      return `s:${String(item.line)}:${String(item.column)}:${item.name}`;
  }
}

/** The text the fuzzy matcher reads. */
export function itemText(item: PickerItem): string {
  switch (item.kind) {
    case "file":
      return item.path;
    case "buffer":
      return item.name;
    case "match":
      return item.text;
    case "symbol":
      return item.name;
  }
}

/** The base name and the folder of a path (`"a/b/c.ts"` → `["c.ts", "a/b"]`). */
export function splitPath(path: string): readonly [string, string] {
  const at = path.lastIndexOf("/");
  return at < 0 ? [path, ""] : [path.slice(at + 1), path.slice(0, at)];
}
