/**
 * What the command line offers at the caret (`docs/keybindings.md` "The
 * command line"), the same wherever it is typed: the one table's answer
 * (`complete`), which knows every command by name, DevHub's and the
 * Editor's. Past the name of a command that reads its own line (the
 * Editor's ex commands), that command's own completion answers (files,
 * buffers, settings, an extension's words): the Editor's, so where there
 * is no Editor it offers nothing, as the command would be refused there.
 */

import {
  complete,
  readHead,
  type CommandDeclaration,
  type CommandTable,
  type Completions,
} from "../../model/commandLine";
import { exCommand } from "../../model/commandLineEntries";
import { FILE_TREE_COMMANDS } from "../../model/fileTreeCommands";
import { PLACE_NAMES } from "../../model/keybindings";
import { pageCommandName } from "../../model/pagePlaces";
import { entryName } from "../core/entryKeys";
import { printKeys } from "../core/keys";
import {
  type ActionMode,
  actionRefusal,
  type Registry,
} from "../core/registry";
import type { LineCompleter } from "./lineFeatures";
import { placeBindings } from "./personKeymap";

/** Why a file tree command is refused on a line not opened over the tree. */
export const NOT_OVER_THE_TREE =
  "ファイルツリーで開いたコマンドラインで使うコマンドです";

/**
 * The Editor's commands as the line names them: its registry's ex commands
 * (`exCommand`), its actions and aliases, each `action:<id>` / `alias:<id>`
 * (the name a binding gives it) with the keys its entry is bound to here,
 * and the file tree's (`files:<id>`, `model/fileTreeCommands.ts`) with
 * their keys in the `files` place. `at`: the mode the line was opened in,
 * in which an action of another mode is refused (`actionRefusal`), and
 * whether it was opened over the tree, on whose cursor row the tree's
 * run. None where there is no Editor.
 */
export function editorCommands(
  registry: Registry,
  at?: { readonly mode: ActionMode; readonly overTree: boolean },
): readonly CommandDeclaration[] {
  const commands = registry
    .exCommands()
    .filter((entry) => entry.name !== "")
    .map((entry) => exCommand(entry, at !== undefined));
  const keys = new Map<string, string[]>();
  for (const one of registry.bindings()) {
    if (one.table !== "normal" && one.table !== "visual") continue;
    const shown = printKeys(one.keys);
    for (const source of one.sources) {
      const list = keys.get(source) ?? [];
      if (!list.includes(shown)) list.push(shown);
      keys.set(source, list);
    }
  }
  for (const entry of [...registry.actions(), ...registry.aliases()]) {
    const why = at && actionRefusal(entry, at.mode);
    commands.push({
      name: entryName(entry),
      category: PLACE_NAMES.editor,
      title: entry.title,
      english: entry.english,
      keys: keys.get(entryName(entry)) ?? [],
      needs: "editor",
      ...(at !== undefined && why === undefined ? {} : { disabled: true }),
      ...(why === undefined ? {} : { reason: why }),
    });
  }
  const bindings = placeBindings("files");
  for (const command of FILE_TREE_COMMANDS) {
    const name = pageCommandName("files", command.id);
    commands.push({
      name,
      category: PLACE_NAMES.editor,
      title: command.title,
      english: command.english,
      keys: bindings
        .filter((one) => one.command === name)
        .map((one) => printKeys(one.keys)),
      needs: "tree",
      ...(at?.overTree === true
        ? {}
        : { disabled: true, reason: NOT_OVER_THE_TREE }),
    });
  }
  return commands;
}

/** The line's completion over `table`; `own` is the Editor's for its commands' own lines. */
export function lineCompleter(
  table: () => CommandTable,
  own: LineCompleter | undefined,
): LineCompleter {
  return (text, caret) => {
    const now = table();
    const head = readHead(now, text.slice(0, caret));
    if (
      head.command?.ownLine === true &&
      head.command.needs === "editor" &&
      caret > head.nameTo
    )
      return own === undefined ? nothing(caret) : own(text, caret);
    return complete(now, text, caret, () => []);
  };
}

function nothing(caret: number): Completions {
  return { from: caret, to: caret, items: [] };
}
