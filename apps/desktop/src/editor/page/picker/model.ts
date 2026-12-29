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

import type { SourceLocation } from "../../../model/configError";
import type { PickerKind } from "../../core/languageFeatures";
import type { BufferId } from "../../core/types";
import type {
  EditorSearchEventWire,
  EditorGrepMatchWire,
} from "../../../ipc/editorFiles";

/** What a picker lists: `resume` opens one of these again, and only a command gives it symbols. */
export type PickerSource = Exclude<PickerKind, "resume"> | "symbols";

/** One of what a source lists. */
export type FoundItem =
  /** A file of the Workspace's folder, `path` relative to it. */
  | { readonly kind: "file"; readonly path: string }
  /** A buffer: `name` as `:ls` gives it, `path` its file's absolute path when it has one. */
  | {
      readonly kind: "buffer";
      readonly number: BufferId;
      readonly name: string;
      readonly path?: string;
      readonly modified: boolean;
    }
  /**
   * A symbol of the buffer (`gO`, `symbols.ts`): LSP's kind by name, the
   * containers' names, the position of its name (UTF-16 column, 1-based) and
   * the buffer's absolute path.
   */
  | (SourceLocation & {
      readonly kind: "symbol";
      readonly name: string;
      readonly symbolKind: string;
      readonly detail?: string;
      readonly container?: string;
      readonly path: string;
    })
  /**
   * A grep match: `path` relative to the folder, the 1-based line, and the
   * match as UTF-16 columns of `text` (1-based; `length` 0 when its end is
   * not known).
   */
  | ({ readonly kind: "match"; readonly length: number } & SourceLocation &
      Omit<EditorGrepMatchWire, keyof SourceLocation>);

/** How the search behind the list stands. */
export interface PickerStatus {
  /** Still listing or searching. */
  readonly loading: boolean;
  /** The search stopped at its cap: there are more. */
  readonly capped: boolean;
  readonly error?: string;
  readonly warning?: string;
}

/** How a search stands once main says it is over: `error` in the words of `failed`. */
export function endedStatus(
  event: Extract<EditorSearchEventWire, { kind: "done" | "error" }>,
  failed: (message: string) => string = (message) => message,
): PickerStatus {
  return event.kind === "error"
    ? { loading: false, capped: false, error: failed(event.message) }
    : {
        loading: false,
        capped: event.capped,
        ...(event.warning === undefined ? {} : { warning: event.warning }),
      };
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
