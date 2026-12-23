/**
 * The Editor's pickers' candidates: what
 * each source lists, and how one is named. Listing, ranking, the order and
 * the selection are the one picker's (`model/picker.ts`, drawn by
 * `shell/components/shell/Picker.tsx`); `pickers.ts` feeds it the search's
 * batches, `Picker.tsx` here says how a candidate is drawn as its row.
 *
 * - **files** and **buffers** are ranked by the one scorer, a path's
 *   basename first.
 * - **grep**'s items are the search's own results for the query, by path:
 *   nothing is filtered (`ordered`).
 */

import type { BufferNumber } from "../../session/model";

export type PickerSource = "files" | "buffers" | "grep" | "symbols";

/** One of what a source lists. */
export type FoundItem =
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
  /**
   * A grep match: `path` relative to the folder, the 1-based line, and the
   * match as UTF-16 columns of `text` (1-based; `length` 0 when its end is
   * not known).
   */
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
export function itemKey(item: FoundItem): string {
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
