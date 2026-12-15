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
import type { Registry } from "../core/registry";
import type { LineCompleter } from "./lineFeatures";

/** The Editor's commands by name, as its registry has them. */
export function editorCommandNames(
  registry: Registry,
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
