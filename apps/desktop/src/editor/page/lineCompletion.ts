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
  type CommandTable,
  type Completions,
} from "../../model/commandLine";
import type { EditorCommandName } from "../../model/commandLineEntries";
import {
  FILE_TREE_COMMANDS,
  type FileTreeCommandId,
} from "../../model/fileTreeCommands";
import { pageCommandId, pageCommandName } from "../../model/pagePlaces";
import { printKeys } from "../core/keys";
import { actionRefusal, type Registry } from "../core/registry";
import type { LineCompleter } from "./lineFeatures";
import { placeBindings } from "./personKeymap";

/**
 * A line naming the file tree's command (`files:<id>`), and what follows
 * its name, or `undefined` for any other line.
 */
export function fileTreeLine(
  line: string,
): { readonly id: FileTreeCommandId; readonly rest: string } | undefined {
  const match = /^\s*(files:\S+)(.*)$/su.exec(line);
  if (match === null) return undefined;
  const id = pageCommandId("files", match[1] ?? "");
  return id === undefined ? undefined : { id, rest: (match[2] ?? "").trim() };
}

/** Why a file tree command is refused on a line not opened over the tree. */
export const NOT_OVER_THE_TREE =
  "ファイルツリーで開いたコマンドラインで使うコマンドです";

/**
 * The Editor's commands by name, as its registry has them: its ex commands,
 * and its actions and aliases, each `action:<id>` / `alias:<id>` (the name
 * a binding gives it), with
 * the keys its entry is bound to here. `mode`: the mode a line in an
 * Editor was opened in, in which an action of another mode is refused
 * (`actionRefusal`); none where there is no Editor. And the file tree's
 * commands (`files:<id>`, `model/fileTreeCommands.ts`), with their keys in
 * the `files` place: `overTree`, the line was opened in the tree's window,
 * on whose cursor row they run; on any other line each is refused.
 */
export function editorCommandNames(
  registry: Registry,
  mode?: "normal" | "visual",
  overTree = false,
): readonly EditorCommandName[] {
  const seen = new Set<string>();
  const names: EditorCommandName[] = [];
  for (const entry of registry.exCommands()) {
    if (entry.name === "" || seen.has(entry.name)) continue;
    seen.add(entry.name);
    names.push({
      name: entry.name,
      title: entry.title,
      english: entry.english,
      ...(entry.abbrev !== undefined && entry.abbrev !== entry.name
        ? { abbreviation: entry.abbrev }
        : {}),
      range: entry.range !== undefined && entry.range !== false,
    });
  }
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
    const refused = mode === undefined ? undefined : actionRefusal(entry, mode);
    names.push({
      name: `${entry.kind}:${entry.id}`,
      title: entry.title,
      english: entry.english,
      range: false,
      action: true,
      keys: keys.get(`${entry.kind} ${entry.id}`) ?? [],
      ...(refused === undefined ? {} : { refused }),
    });
  }
  const bindings = placeBindings("files");
  for (const command of FILE_TREE_COMMANDS) {
    const name = pageCommandName("files", command.id);
    names.push({
      name,
      title: command.title,
      english: command.english,
      range: false,
      action: true,
      keys: bindings
        .filter((one) => one.command === name)
        .map((one) => printKeys(one.keys)),
      ...(overTree ? {} : { refused: NOT_OVER_THE_TREE }),
    });
  }
  return names;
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
      caret > head.nameEnd
    )
      return own === undefined ? nothing(caret) : own(text, caret);
    return complete(now, text, caret, () => []);
  };
}

function nothing(caret: number): Completions {
  return { from: caret, to: caret, items: [] };
}
