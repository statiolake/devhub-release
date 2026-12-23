/**
 * What a native menu of the Editor's says of an item's keys, from the
 * binding table now: the right-click menu of a window (`editMenu.ts`) and
 * the file tree's (`fileTree/treeMenu.ts`).
 */

import type { ContextMenuItem } from "../../ipc/contextMenu";
import { displayKeys, withKeys } from "../../model/keyNotation";
import { printKeys } from "../core/keys";
import type { Key } from "../core/types";

const ACCELERATOR_KEYS: Readonly<Record<string, string>> = {
  BS: "Backspace",
  Del: "Delete",
  CR: "Return",
  Tab: "Tab",
  Esc: "Escape",
  Space: "Space",
  Up: "Up",
  Down: "Down",
  Left: "Left",
  Right: "Right",
};

/** One key as an Electron accelerator; none for a key it has no name for. */
function accelerator(key: Key): string | undefined {
  const named = /^<((?:[DMCS]-)*)(.+)>$/u.exec(key);
  const mods = named?.[1] ?? "";
  const base = named === null ? key : named[2]!;
  const name =
    ACCELERATOR_KEYS[base] ??
    (/^F\d{1,2}$/u.test(base)
      ? base
      : [...base].length === 1
        ? base.toUpperCase()
        : undefined);
  if (name === undefined) return undefined;
  return [
    ...(mods.includes("C-") ? ["Ctrl"] : []),
    ...(mods.includes("M-") ? ["Alt"] : []),
    ...(mods.includes("S-") || (named === null && base !== base.toLowerCase())
      ? ["Shift"]
      : []),
    ...(mods.includes("D-") ? ["Cmd"] : []),
    name,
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
