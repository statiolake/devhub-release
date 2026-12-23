/**
 * What the key help lists (`ipc/modals.ts`, `chord-help`): every line that
 * has a key, by the keys in effect, under headings of what one does.
 */

import type { ChordHelpRowWire } from "../ipc/modals.js";
import {
  CATEGORY_LABELS,
  COMMANDS,
  isCommandId,
  type CommandNeeds,
  NEEDS_PHRASE,
} from "./commands.js";
import { keyLineName } from "./keyLineName.js";
import { boundLines, keysForCommand, type Binding } from "./keybindings.js";
import { PANE_COMMAND } from "./paneCommands.js";

/** The heading of a line that is no command of DevHub's and no `pane` line. */
const OWN_LINES = "自分と拡張機能のコマンド";

const GROUPS: readonly string[] = [
  ...Object.values(CATEGORY_LABELS),
  OWN_LINES,
];

/** A `pane` line is about the tab when its words name one (`tab new`, `--scope tab`). */
function groupOfLine(command: string, args: readonly string[]): string {
  if (command !== PANE_COMMAND) return OWN_LINES;
  return args.includes("tab") ? CATEGORY_LABELS.Tab : CATEGORY_LABELS.Pane;
}

/**
 * Every key there is, for the key help.
 *
 * Built from the registry and from the table actually in effect, so a person
 * who rebound a key reads their own keyboard rather than DevHub's shipped
 * one, and a command added later appears here without anybody remembering
 * to add it. `selected`: what there is now, so a row says what it waits for
 * only where that is missing.
 */
export function chordHelpRows(
  bindings: readonly Binding[],
  selected: Readonly<Record<Exclude<CommandNeeds, "nothing">, boolean>>,
): readonly ChordHelpRowWire[] {
  // The pane keys and the person's own lines.
  const lines = boundLines(bindings, isCommandId).map(
    ({ command, args, keys }): ChordHelpRowWire => {
      const { name, line } = keyLineName(command, args);
      return {
        command,
        args,
        label: name,
        ...(line === undefined ? {} : { also: line }),
        group: groupOfLine(command, args),
        chords: keys,
      };
    },
  );
  const commands = COMMANDS.map(
    (command): ChordHelpRowWire => ({
      command: command.id,
      args: [],
      label: command.title,
      ...(command.english === command.title ? {} : { also: command.english }),
      group: CATEGORY_LABELS[command.category],
      chords: keysForCommand(bindings, command.id),
      ...(command.needs === "nothing" || selected[command.needs]
        ? {}
        : { needs: NEEDS_PHRASE[command.needs] }),
    }),
  ).filter((row) => row.chords.length > 0);
  const rows = [...lines, ...commands];
  return GROUPS.flatMap((group) => rows.filter((row) => row.group === group));
}
