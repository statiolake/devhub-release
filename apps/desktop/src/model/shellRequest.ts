/** What the Editor asks the shell (`:!` and its kin) and what it is answered. */

import type { Result } from "./result.js";
import type { ProgramEnded } from "./endedWords.js";

/**
 * One command for the shell, in the Workspace's toolchain (its container, else
 * its machine) and its folder; `stdin`: a filter's lines, `:w !`'s text.
 */
export interface ShellRequest {
  readonly command: string;
  readonly stdin?: string;
  /** `:machine`: run on the Workspace's machine. */
  readonly machine?: true;
  /**
   * The names `%` stands for in `command`, which has a variable in the place
   * of each (`model/shellPaths.ts`). An absolute one is the machine's, for
   * the toolchain to name in its own words.
   */
  readonly paths?: readonly string[];
}

/** `output`: stdout and stderr, as written. */
export interface ShellResult extends ProgramEnded {
  readonly output: string;
}

/** Every request's result, or why there is none. */
export type ShellOutcome = Result<readonly ShellResult[]>;
