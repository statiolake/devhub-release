/** What the Editor asks the shell (`:!` and its kin) and what it is answered. */

import type { ProgramEnded } from "./endedWords.js";

/**
 * One command for the shell: `sh -c command` in the Workspace's
 * toolchain (its container, else its machine), in its folder, with `stdin` (a filter's lines, `:w !`'s text).
 */
export interface ShellRequest {
  readonly command: string;
  readonly stdin?: string;
  /** `:machine`: run on the Workspace's machine; otherwise in its toolchain. */
  readonly machine?: true;
  /**
   * The names `%` stands for in `command`, which has a variable in the place
   * of each (`model/shellPaths.ts`). An absolute one is the machine's, for
   * the toolchain to name in its own words.
   */
  readonly paths?: readonly string[];
}

/** What a command printed (stdout and stderr, as written) and how it ended. */
export interface ShellResult extends ProgramEnded {
  readonly output: string;
}

/** The host's answer: every request's result, or why there is none. */
export type ShellOutcome =
  | { readonly results: readonly ShellResult[] }
  | { readonly error: string };
