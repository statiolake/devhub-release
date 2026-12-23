/**
 * The menu a right-click in a window opens (`docs/editor.md`, "The mouse").
 *
 * A native menu, put up by main (`showContextMenu`), as the Sidebar's rows
 * and the conversations' links have: drawn by DevHub, above every view.
 * Each item is an act the Editor has (its entry's title, and the keys bound
 * to it now, `menuKeys.ts`), run by its name, never by the keys a person may
 * have given to something else; one that could not work is shown greyed:
 *
 * - The clipboard's and すべて選択: by the acts' own keys (`ACT_KEYS`), which
 *   every mode has an entry of its own for (`core/actions/gui.ts`). Cutting
 *   and pasting are greyed in a read-only buffer.
 * - The language server's, the diagnostics': as the command line names them
 *   (`:action:<id>`), greyed when no server of the buffer provides the
 *   feature. Insert mode runs them as `CTRL-O` does; visual mode is left
 *   first (`<Esc>`) unless the act is of visual mode too (a code action, on
 *   the selection).
 * - The Workspace's diagnostics are every server's, so never greyed.
 *
 * The seam for an extension's entries (a context menu is a
 * contribution point DevHub hosts) is `extra`: they would come after a
 * separator, each acting through a command. The manifest has no such
 * contribution yet, so the page passes none.
 */

import type { Feature } from "../../model/languageRequests";
import { codeAction } from "../core/actions/codeAction";
import { definitionJump } from "../core/actions/definition";
import { diagnosticFloat, diagnosticsList } from "../core/actions/diagnostic";
import { guiCopy, guiCut, guiPaste, guiSelectAll } from "../core/actions/gui";
import { references } from "../core/actions/references";
import { rename } from "../core/actions/rename";
import { ACT_KEYS, parseKeys, typedLine } from "../core/keys";
import { actionRefusal, type ActionEntry } from "../core/registry";
import { isTyping, isVisual, type Key, type Mode } from "../core/types";
import { menuLabel } from "./menuKeys";

/** What decides which items can be chosen, and the keys shown on them. */
export interface EditMenuFacts {
  readonly mode: Mode;
  /** The buffer may be changed (not a read-only one). */
  readonly modifiable: boolean;
  /** A language server of the buffer provides `feature`. */
  readonly provides: (feature: Feature) => boolean;
  /** The keys that run an entry now (`EditorController.keysOf`). */
  readonly keysOf: (kind: "action" | "alias", id: string) => readonly string[];
}

export interface EditMenuItem {
  readonly id: string;
  readonly label: string;
  readonly accelerator?: string;
  /** What choosing it types, by DevHub's own bindings (`Engine.feed`). */
  readonly keys: readonly Key[];
  readonly enabled: boolean;
  readonly separatorBefore?: true;
}

/** The keys that run `entry` by its name from `mode`. */
function byName(mode: Mode, entry: ActionEntry): readonly Key[] {
  const line = typedLine(`action:${entry.id}`);
  if (isTyping(mode)) return ["<C-o>", ...line];
  if (isVisual(mode) && actionRefusal(entry, "visual") !== undefined)
    return ["<Esc>", ...line];
  return line;
}

/** The items, in order. `extra`: an extension's, after a separator. */
export function editMenu(
  facts: EditMenuFacts,
  extra: readonly EditMenuItem[] = [],
): readonly EditMenuItem[] {
  const item = (
    entry: typeof guiPaste | ActionEntry,
    keys: readonly Key[],
    enabled: boolean,
  ): EditMenuItem => ({
    id: entry.id,
    ...menuLabel(
      entry.title,
      facts.keysOf(entry.kind, entry.id).map((one) => parseKeys(one)),
    ),
    keys,
    enabled,
  });
  const named = (entry: ActionEntry, enabled: boolean) =>
    item(entry, byName(facts.mode, entry), enabled);
  const { modifiable, provides } = facts;
  const items: EditMenuItem[] = [
    item(guiCut, [ACT_KEYS.cut], modifiable),
    item(guiCopy, [ACT_KEYS.copy], true),
    item(guiPaste, [ACT_KEYS.paste], modifiable),
    item(guiSelectAll, [ACT_KEYS.selectAll], true),
    {
      ...named(definitionJump, provides("definition")),
      separatorBefore: true,
    },
    named(references, provides("references")),
    named(rename, provides("rename") && modifiable),
    named(codeAction, provides("codeAction")),
    {
      ...named(diagnosticFloat, provides("diagnostics")),
      separatorBefore: true,
    },
    named(diagnosticsList, true),
  ];
  return extra.length === 0
    ? items
    : [
        ...items,
        ...extra.map((item, i) =>
          i === 0 ? { ...item, separatorBefore: true as const } : item,
        ),
      ];
}
