/**
 * What a line of the key table (`keyLines`) is called where a person reads
 * its keys: the keyboard screen and the key help.
 */

import { commandById } from "./commands.js";
import { lineText } from "./keybindings.js";
import { pageCommandTitle } from "./pagePlaces.js";
import { PANE_COMMAND, paneLineTitle } from "./paneCommands.js";

export interface KeyLineName {
  readonly name: string;
  /** The line as `:` takes it, said under a name that does not tell it. */
  readonly line?: string;
}

/**
 * A command by its label; a `pane` line of DevHub's by what it does, with
 * the line; any other line (the person's own, several commands in one) by
 * the line alone.
 */
export function keyLineName(
  command: string,
  args: readonly string[],
): KeyLineName {
  const name = commandById(command)?.title ?? pageCommandTitle(command);
  if (name !== undefined) return { name };
  const line = `:${lineText({ command, args })}`;
  const title = command === PANE_COMMAND ? paneLineTitle(args) : undefined;
  return title === undefined ? { name: line } : { name: title, line };
}
