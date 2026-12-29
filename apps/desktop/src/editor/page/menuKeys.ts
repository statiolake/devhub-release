/**
 * What a native menu of the Editor's says of an item's keys, from the
 * binding table now: the right-click menu of a window (`editMenu.ts`) and
 * the file tree's (`fileTree/treeMenu.ts`).
 */

import { electronKeyName } from "../../model/electronKeys";
import { keyOfName, keyParts } from "../../model/vimKeys";
import type { ContextMenuItem } from "../../ipc/contextMenu";
import { displayKeys, withKeys } from "../../model/keyNotation";
import { printKeys } from "../core/keys";
import type { Key } from "../core/types";

/** One key as an Electron accelerator; none for a key it has no name for. */
function accelerator(key: Key): string | undefined {
  const { modifiers, name: named, char } = keyParts(key);
  // Help has no name in an accelerator.
  const base = char ?? (named === "Help" ? undefined : keyOfName(named));
  if (base === undefined) return undefined;
  return [
    ...(modifiers.has("C") ? ["Ctrl"] : []),
    ...(modifiers.has("M") ? ["Alt"] : []),
    ...(modifiers.has("S") ||
    (modifiers.size === 0 && char !== char?.toLowerCase())
      ? ["Shift"]
      : []),
    ...(modifiers.has("D") ? ["Cmd"] : []),
    electronKeyName(char?.toUpperCase() ?? base),
  ].join("+");
}

/**
 * `title` with the keys bound to its command (`bound`, the first the one to
 * show): a single key in the menu's key column, a chord before a bare key,
 * as the Mac's menus show. The column takes no sequence, so where only one
 * runs the command it is said after the title: 参照を一覧で表示（gr）.
 */
export function menuLabel(
  title: string,
  bound: readonly (readonly Key[])[],
): Pick<ContextMenuItem, "label" | "accelerator"> {
  const single = bound
    .flatMap((keys) => (keys.length === 1 ? [keys[0]!] : []))
    .sort((a, b) => Number(b.startsWith("<")) - Number(a.startsWith("<")))
    .flatMap((key) => accelerator(key) ?? [])[0];
  if (single !== undefined) return { label: title, accelerator: single };
  const first = bound[0];
  return first === undefined
    ? { label: title }
    : { label: withKeys(title, displayKeys(printKeys(first))) };
}
