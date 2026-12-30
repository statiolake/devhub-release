/**
 * The menu a right-click in a window opens (`docs/editor.md`, "The mouse").
 *
 * Each item is run by its name, never by the keys a person may have given to
 * something else:
 * - The clipboard's and すべて選択: by the acts' own keys (`ACT_KEYS`), which
 *   every mode has an entry of its own for (`core/actions/gui.ts`).
 * - The language server's, the diagnostics': as the command line names them
 *   (`:action:<id>`). Insert mode runs them as `CTRL-O` does; visual mode is
 *   left first (`<Esc>`) unless the act is of visual mode too (a code action,
 *   on the selection).
 * - The Workspace's diagnostics are every server's, so never greyed.
 *
 * The seam for an extension's entries (a context menu is a contribution point
 * DevHub hosts) is `extra`, each acting through a command. The manifest has no
 * such contribution yet, so the page passes none.
 */

import type { NamedEntryKind } from "../core/entryKeys";
import { setApart, type ContextMenuItem } from "../../ipc/contextMenu";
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
import type { LanguageFeatures } from "../core/languageFeatures";

export interface EditMenuFacts {
  readonly mode: Mode;
  readonly modifiable: boolean;
  readonly provides: LanguageFeatures["provides"];
  readonly keysOf: (kind: NamedEntryKind, id: string) => readonly string[];
}

export interface EditMenuItem
  extends Omit<ContextMenuItem, "enabled" | "submenu"> {
  /** What choosing it types, by DevHub's own bindings (`Engine.feed`). */
  readonly keys: readonly Key[];
  readonly enabled: boolean;
}

function byName(mode: Mode, entry: ActionEntry): readonly Key[] {
  const line = typedLine(`action:${entry.id}`);
  if (isTyping(mode)) return ["<C-o>", ...line];
  if (isVisual(mode) && actionRefusal(entry, "visual") !== undefined)
    return ["<Esc>", ...line];
  return line;
}

/** `extra`: an extension's, after a separator. */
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
  return [...items, ...setApart(extra)];
}
