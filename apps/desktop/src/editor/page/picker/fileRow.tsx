/**
 * A file as the one picker's row, and what is said under a list of files or
 * matches about the search behind it: the same wherever files are listed
 * (the Editor's pickers, a question that offers a Workspace's files).
 */

import { grouped } from "../../../model/amounts";
import type { ReactNode } from "react";
import { baseName, parentPath } from "../../../model/pathNames";
import type { PickerItem } from "../../../shell/components/shell/Picker";
import { FileGlyph } from "../icons";
import { itemKey, type FoundItem, type PickerStatus } from "./model";

/** `path`, relative to the Workspace's folder or as a buffer is named by it, for what was found there. */
export function fileRow(
  path: string,
  found: FoundItem = { kind: "file", path },
): PickerItem {
  const base = baseName(path);
  const dir = parentPath(path);
  return {
    id: itemKey(found),
    label: base,
    file: true,
    ...(dir === "" ? {} : { description: dir }),
    searchText: path,
    glyph: <FileGlyph />,
  };
}

/** A search that stopped at `count` of `of`, what was searched for. */
export function cutShortWords(of: string, count: number): string {
  return `${of}が多すぎるため、見つかった順に ${grouped(count)} 件で止めました。`;
}

/** `of`: what was searched for; `count`: how many of them came. */
export function cutShortNote(
  status: PickerStatus,
  of: string,
  count: number,
): ReactNode {
  if (status.error !== undefined)
    return <span className="picker-note-failure">{status.error}</span>;
  if (status.warning !== undefined) return status.warning;
  if (status.capped) return cutShortWords(of, count);
  return undefined;
}
