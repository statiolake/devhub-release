/**
 * What is wrong with a settings file the person writes, in one shape for
 * each such file: DevHub's `settings.toml` and the settings tree's layers
 * (`SETTINGS_LAYERS`). Whatever reads one of them says what it could not
 * use as these, and what shows them to the person (the notice, `settings
 * check`, a host's log) shows these; nothing a reader leaves out goes
 * unsaid.
 *
 * Files DevHub writes itself (its stores) are not here: one of those that
 * does not read is set aside (`storage/jsonFile.ts`).
 */

export type SettingsProblemKind =
  /** The file was not read: it could not be opened, or is not its format. */
  | "unread"
  /** A key in it was not taken: its name or its value means nothing DevHub can use. */
  | "key"
  /**
   * A program a setting names was not taken: it is in a folder or
   * repository not trusted. Said for the Workspace whose servers would
   * run it, whichever file set it.
   */
  | "program"
  /**
   * Something in a file that is not DevHub's own that DevHub leaves to
   * another program (a language override in VS Code's file): not an error
   * there, so it is not a notice either.
   */
  | "unhonoured";

export interface SettingsProblem {
  /** The file as the person finds it: a layer's file (`SETTINGS_LAYERS`) or a path. */
  readonly file: string;
  readonly kind: SettingsProblemKind;
  /** What is wrong, as a sentence that follows the file's name. */
  readonly message: string;
}

/** `file: message`, as every place that shows one says it. */
export function settingsProblemText(problem: SettingsProblem): string {
  return `${problem.file}: ${problem.message}`;
}

/**
 * What of the settings tree could not be taken, as the one standing
 * condition of its scope (`folder`: the Workspace's, for its own files;
 * absent: the person's file); `undefined` when nothing is wrong, which
 * takes it down.
 */
export function settingsConditionText(
  folder: string | undefined,
  problems: readonly SettingsProblem[],
): string | undefined {
  if (problems.length === 0) return undefined;
  return (
    (folder === undefined
      ? "The language servers' settings: "
      : `The language servers' settings of the Workspace at ${folder}: `) +
    problems.map(settingsProblemText).join("; ")
  );
}
