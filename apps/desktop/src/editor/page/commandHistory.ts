/**
 * The command line's history (`docs/keybindings.md` "Where it is typed").
 *
 * Where nothing follows main (the Editor's page alone, in its tests), the lines
 * typed are kept here.
 */

import { pushHistory } from "../../model/lineHistory";

export interface CommandHistoryPort {
  /** Main's history: as it is, then each change. */
  onCommandLineHistory(
    listener: (lines: readonly string[]) => void,
  ): () => void;
  commandLineTyped(line: string): void;
}

let kept: readonly string[] = [];
let port: CommandHistoryPort | undefined;

/** The lines typed, oldest first. */
export function commandHistory(): readonly string[] {
  return kept;
}

/** Refused or not, wherever it ran. */
export function commandTyped(line: string): void {
  // At once, by main's own rule, so a line opened next has it; main's
  // answer is the same list.
  kept = pushHistory(kept, line);
  port?.commandLineTyped(line);
}

/** Once, for the document. */
export function followCommandHistory(to: CommandHistoryPort): () => void {
  port = to;
  const off = to.onCommandLineHistory((lines) => {
    kept = lines;
  });
  return () => {
    off();
    if (port === to) port = undefined;
  };
}
