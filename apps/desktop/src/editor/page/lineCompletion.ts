/**
 * What the command line offers at the caret (`docs/keybindings.md` "The command
 * line"), the same wherever it is typed.
 */

import { FILES_NAME } from "../../model/editorSession";
import {
  complete,
  readHead,
  type CommandDeclaration,
  type CommandTable,
  noCompletions,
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
  takesActions,
  isBareRange,
} from "../core/registry";
import type { LineCompleter } from "./lineFeatures";
import { placeSequences } from "./personKeymap";

export const NOT_OVER_THE_TREE = `${FILES_NAME}で開いたコマンドラインで使うコマンドです`;

/**
 * The Editor's commands as the line names them: its registry's ex commands,
 * actions and aliases, and the file tree's, each with the keys it is bound to
 * here. `at`: the mode the line was opened in, and whether over the tree. None
 * where there is no Editor.
 */
export function editorCommands(
  registry: Registry,
  at?: { readonly mode: ActionMode; readonly overTree: boolean },
): readonly CommandDeclaration[] {
  const commands = registry
    .exCommands()
    .filter((entry) => !isBareRange(entry))
    .map((entry) => exCommand(entry, at !== undefined));
  const keys = new Map<string, string[]>();
  for (const one of registry.bindings()) {
    if (!takesActions(one.table)) continue;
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
  for (const command of FILE_TREE_COMMANDS) {
    const name = pageCommandName("files", command.id);
    commands.push({
      name,
      category: PLACE_NAMES.editor,
      title: command.title,
      english: command.english,
      keys: placeSequences("files", command.id).map(printKeys),
      needs: "tree",
      ...(at?.overTree === true
        ? {}
        : { disabled: true, reason: NOT_OVER_THE_TREE }),
    });
  }
  return commands;
}

/**
 * `own` is the Editor's completion of its commands' own lines; without it such
 * a line has none, as the command would be refused there.
 */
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
      return own === undefined ? noCompletions(caret) : own(text, caret);
    return complete(now, text, caret, () => []);
  };
}
