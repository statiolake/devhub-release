/**
 * The candidates of the Editor's pickers, and how one is named. Listing,
 * ranking and the selection are the one picker's (`model/picker.ts`).
 */

import type { SourceLocation } from "../../../model/amounts";
import type { PickerKind } from "../../core/languageFeatures";
import type { BufferId } from "../../core/types";
import type {
  EditorSearchEventWire,
  EditorGrepMatchWire,
} from "../../../ipc/editorFiles";

/** `resume` opens one of these again, and only a command gives it symbols. */
export type PickerSource = Exclude<PickerKind, "resume"> | "symbols";

export type FoundItem =
  /** `path` is relative to the Workspace's folder. */
  | { readonly kind: "file"; readonly path: string }
  /** `name` is as `:ls` gives it, `path` its file's absolute path. */
  | {
      readonly kind: "buffer";
      readonly number: BufferId;
      readonly name: string;
      readonly path?: string;
      readonly modified: boolean;
    }
  /**
   * `gO`: a symbol of the buffer, whose absolute path is `path`; the position
   * is its name's.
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
   * `path` is relative to the folder; `length` is in UTF-16, 0 when the match's
   * end is not known.
   */
  | ({ readonly kind: "match"; readonly length: number } & SourceLocation &
      Omit<EditorGrepMatchWire, keyof SourceLocation>);

export interface PickerStatus {
  readonly loading: boolean;
  /** It stopped at its cap: there are more. */
  readonly capped: boolean;
  readonly error?: string;
  readonly warning?: string;
}

/** `error` is in the words of `failed`. */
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

/** The same across batches and rankings. */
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
