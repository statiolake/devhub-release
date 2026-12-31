/**
 * What the command line names (`docs/keybindings.md` "The command line"): every
 * command DevHub has, by the name a binding gives it, as declarations the
 * line's interpreter reads (`model/commandLine.ts`).
 */

import type { AgentProfileChoice } from "./profileChoices.js";
import type { RegisteredCommand } from "./registeredCommand.js";
import { PANE_DECLARATIONS, PANE_EX } from "./paneCommands.js";
import { type TaskNumber, taskMark } from "./orchestrationNumbers.js";
import type { PaletteEntryManifest } from "./extensions/manifest.js";
import type { TaskCommandOffer } from "./taskCommands.js";
import type { ExtensionKey } from "./extensionKey.js";
import { settingsPath } from "./menuPath.js";
import {
  englishBeside,
  type CommandDeclaration,
  type CommandTable,
} from "./commandLine.js";
import {
  agentProfileCommandId,
  CATEGORY_LABELS,
  COMMANDS,
  type CommandId,
  extensionRowId,
  showPageCommand,
  forgetApprovalTitle,
} from "./commands.js";
import {
  PLACE_NAMES,
  USER_COMMANDS_FILE,
  USER_COMMANDS_REPOSITORY,
  extensionCommandId,
  keysForCommand,
  type Binding,
} from "./keybindings.js";

/**
 * Commands the line never names, each because it cannot run from a line.
 *
 * `forward_prefix` is a *key* — the real Command-Q passed to the surface —
 * and from a line there is no keystroke to forward. The line itself is left
 * out because naming it would only open what is already open: DevHub's
 * (`open_command_line`) and the Editor's `:` (`action:exCommandLine`).
 */
const NOT_ON_THE_LINE: ReadonlySet<string> = new Set<string>([
  "forward_prefix",
  "open_command_line",
  "action:exCommandLine",
]);

export interface ExtensionPageNamed {
  readonly repository: ExtensionKey;
  readonly title: string;
}

export interface NotRunningExtension {
  readonly repository: ExtensionKey;
  readonly reason: string;
}

/**
 * The line's entries, in the order its completion lists them when nothing is
 * typed. `available`: whether one of DevHub's commands would do something now,
 * answered by the chord resolver itself.
 */
export function commandLineEntries(input: {
  readonly bindings: readonly Binding[];
  readonly available: (commandId: CommandId) => boolean;
  readonly pages?: readonly ExtensionPageNamed[];
  readonly extensions?: readonly (ExtensionPageNamed & {
    readonly palette: readonly PaletteEntryManifest[];
  })[];
  /**
   * The configured, enabled extensions that do not run, with why
   * (`extensionNotRunning`): each its info entry, so an extension the settings
   * name is never silently missing from the line.
   */
  readonly notRunning?: readonly NotRunningExtension[];
  readonly user?: readonly RegisteredCommand[];
  /**
   * The profiles the selected Agent can be switched to, its own left out
   * (`AgentProfiles.choicesFor`).
   */
  readonly profiles?: readonly Pick<AgentProfileChoice, "id" | "label">[];
  readonly task?: {
    readonly number: TaskNumber;
    readonly offers: readonly TaskCommandOffer[];
  };
}): readonly CommandDeclaration[] {
  const entries: CommandDeclaration[] = [];
  const add = (
    name: string,
    category: string,
    title: string | undefined,
    also: Pick<CommandDeclaration, "english" | "ownLine" | "disabled"> = {},
  ) => {
    const { english, ...rest } = also;
    entries.push({
      name,
      ...(title === undefined ? {} : { title }),
      english: englishBeside({ title, english }),
      category,
      keys: keysForCommand(input.bindings, name),
      needs: "nothing",
      ...rest,
    });
  };
  // The approval and pinned bytes of an extension, let go: its next
  // install asks again (a release whose tag moved is installed only so).
  const forget = (repository: ExtensionKey) => {
    add(
      extensionRowId(repository, { kind: "forget" }),
      "拡張機能",
      forgetApprovalTitle(repository),
      { english: `Forget ${repository} Approval` },
    );
  };
  for (const command of COMMANDS) {
    if (NOT_ON_THE_LINE.has(command.id)) continue;
    add(command.id, CATEGORY_LABELS[command.category], command.title, {
      english: command.english,
      ...(input.available(command.id) ? {} : { disabled: true }),
    });
  }
  for (const profile of input.profiles ?? [])
    add(
      agentProfileCommandId(profile.id),
      CATEGORY_LABELS.Agent,
      `このエージェントのプロファイルを「${profile.label}」に切り替える`,
      { english: `Switch Agent Profile to ${profile.label}` },
    );
  for (const page of input.pages ?? [])
    add(showPageCommand(page.repository), "ページ", page.title);
  const { task } = input;
  for (const offer of task?.offers ?? []) {
    add(
      extensionRowId(offer.repository, { kind: "task", id: offer.entry.id }),
      `タスク ${taskMark(task!.number)}`,
      offer.entry.title,
    );
  }
  for (const extension of input.extensions ?? []) {
    for (const entry of extension.palette) {
      add(
        extensionCommandId(extension.repository, entry.id),
        extension.title,
        entry.title,
        { ownLine: true },
      );
    }
    add(
      extensionRowId(extension.repository, { kind: "info" }),
      "拡張機能",
      `${extension.title} の情報を表示`,
      { english: `Show ${extension.title} Info` },
    );
    add(
      extensionRowId(extension.repository, { kind: "log" }),
      "拡張機能",
      `${extension.title} のログを表示`,
      { english: `Show ${extension.title} Log` },
    );
    forget(extension.repository);
  }
  for (const extension of input.notRunning ?? []) {
    add(
      extensionRowId(extension.repository, { kind: "info" }),
      "拡張機能",
      `${extension.reason}（${settingsPath("Extensions")} で使えるようにする）`,
    );
    forget(extension.repository);
  }
  for (const command of input.user ?? []) {
    add(
      extensionCommandId(USER_COMMANDS_REPOSITORY, command.id),
      USER_COMMANDS_FILE,
      command.title,
      { ownLine: true },
    );
  }
  return entries;
}

export function commandLineTable(
  entries: readonly CommandDeclaration[],
  editor: readonly CommandDeclaration[] = [],
): CommandTable {
  const declarations = [
    ...PANE_DECLARATIONS,
    ...entries,
    ...editor.filter((command) => !NOT_ON_THE_LINE.has(command.name)),
  ];
  return { all: () => declarations };
}

/**
 * What names an Ex command: the full name (`"substitute"`; `""` is the command
 * of a line that is only a range, `:5`), the shortest abbreviation (`"s"`),
 * what it does in one line as DevHub's commands' titles say it (`行を並べ替える`),
 * and the same in English.
 */
export interface ExNaming
  extends Required<Pick<CommandDeclaration, "title" | "english">>,
    Pick<CommandDeclaration, "name" | "abbreviation"> {
  /**
   * It takes a range: of lines (`true`), or a number that is not a line
   * (`"number"`, Vim's address types of buffers, tab pages and counts: `:3b`,
   * `:2,4bd`, `:0tabnew`, `:3sp`), which is not resolved against the buffer
   * (`ExCommand.spans`).
   */
  readonly range?: boolean | "number";
}

/**
 * One of the Editor's ex commands (`:substitute`, `:s`), or an extension's,
 * as the line names it. It reads its own line. `here`: the line is in an
 * Editor; where there is none it would do nothing (`whoRuns` refuses it,
 * saying so), but one that is every pane's (`PANE_EX`) does it there too.
 */
export function exCommand(
  { name, title, english, abbreviation, range }: ExNaming,
  here: boolean,
): CommandDeclaration {
  const pane = PANE_EX[name];
  return {
    name,
    category: PLACE_NAMES.editor,
    title,
    english,
    ...(here || pane !== undefined ? {} : { disabled: true }),
    needs: "editor",
    ...(pane === undefined ? {} : { pane }),
    ownLine: true,
    ...(abbreviation === undefined ? {} : { abbreviation }),
    ...(range === undefined || range === false ? {} : { range: true }),
  };
}

export function extensionCommandTitle(extension: string): string {
  return `拡張機能 ${extension} のサブコマンドを実行する（引数なしでそのページを開く）`;
}

export function extensionCommandEnglish(extension: string): string {
  return `Run a subcommand of the extension ${extension} (no argument: open its page)`;
}
