/**
 * What the command line names (`docs/keybindings.md` "The command
 * line"): every command DevHub has, by the name a binding gives
 * it, as declarations the line's interpreter reads (`model/commandLine.ts`).
 *
 * Every one of them is named, whether or not it would do something now:
 * one that would not (the chord resolver has nothing for it to act on) is
 * its entry all the same, marked `disabled`, so the completion menu draws
 * it as a disabled item and a line naming it is refused saying so.
 *
 * The line is not a second table of things DevHub can do: it is `COMMANDS`
 * (`model/commands.ts`), the enabled extensions' pages and commands, the
 * person's own commands and the task entries on the task in view, each
 * named as a key binds it (`show_page:<owner/repo>`, `ext:<owner/repo>:<id>`,
 * `user:<id>`), with the keys in effect in its title. What a line names runs
 * through the same path a key does (`runCommand`), so the line and the keys
 * cannot disagree about what a command does.
 *
 * Pure, so what is offered and how it reads are tested without a window.
 */

import { PANE_DECLARATIONS, PANE_EX } from "./paneCommands.js";
import { settingsPath } from "./menuPath.js";
import type { CommandLineEntryWire } from "../ipc/contract.js";
import type { CommandDeclaration, CommandTable } from "./commandLine.js";
import {
  agentProfileCommandId,
  CATEGORY_LABELS,
  COMMANDS,
  type CommandId,
  extensionRowId,
  pageCommandId,
} from "./commands.js";
import {
  extensionCommandId,
  keysForCommand,
  USER_COMMANDS_REPOSITORY,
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

// What the person can do that is not a command at all, and why, is one
// list of its own (`actsOutsideCommands.ts`), which a test holds every
// button and menu item to: every other act is one of the entries above.

/**
 * The line's entries, in the order its completion lists them when nothing
 * is typed.
 *
 * `available` is asked about each of DevHub's commands, and the caller
 * answers it with the chord resolver itself: one whose key would be a no-op
 * now is `disabled`, never left out.
 */
export function commandLineEntries(input: {
  /** The table main's layer takes (`MainKeymap.bindings`): each entry's keys. */
  readonly bindings: readonly Binding[];
  readonly available: (commandId: CommandId) => boolean;
  /** The enabled extensions' pages, each a `show_page` entry. */
  readonly pages?: readonly {
    readonly repository: string;
    readonly title: string;
  }[];
  /**
   * The enabled extensions' commands: each `palette` entry of its manifest
   * is an `ext:` entry titled as the manifest says (`Review: Open Current
   * File`), and each extension has an info and a log entry.
   */
  readonly extensions?: readonly {
    readonly repository: string;
    readonly title: string;
    readonly palette: readonly {
      readonly id: string;
      readonly title: string;
    }[];
  }[];
  /**
   * The configured, enabled extensions that do not run (not installed at
   * their version, not allowed, damaged, another API), with why
   * (`extensionNotRunning`): each its info entry, reading why, so an
   * extension the settings name is never silently missing from the line.
   * Running it says why with the way to Settings ▸ Extensions.
   */
  readonly notRunning?: readonly {
    readonly repository: string;
    readonly why: string;
  }[];
  /**
   * The commands the person's `commands.ts` registers: each a `user:`
   * entry, titled when its `register` gave one (`CommandOptions.title`).
   */
  readonly user?: readonly { readonly id: string; readonly title?: string }[];
  /**
   * The profiles the selected Agent can be switched to, its own left out
   * (`AppController.agentProfileChoices`): each an `agent_profile:` entry.
   */
  readonly profiles?: readonly {
    readonly id: string;
    readonly label: string;
  }[];
  /** The task entries offered on the task in view (`taskCommandOffers`). */
  readonly task?: {
    readonly id: number;
    readonly offers: readonly {
      readonly repository: string;
      readonly entry: { readonly id: string; readonly title: string };
    }[];
  };
}): readonly CommandLineEntryWire[] {
  const entries: CommandLineEntryWire[] = [];
  const add = (
    name: string,
    category: string,
    title: string | undefined,
    words = false,
    english?: string,
    disabled = false,
  ) => {
    entries.push({
      name,
      ...(title === undefined ? {} : { title }),
      // A title already in English says it once.
      ...(english === undefined || english === title ? {} : { english }),
      category,
      keys: keysForCommand(input.bindings, name),
      words,
      ...(disabled ? { disabled: true } : {}),
    });
  };
  // The approval and pinned bytes of an extension, let go: its next
  // install asks again (a release whose tag moved is installed only so).
  const forget = (repository: string, title: string) => {
    add(
      extensionRowId(repository, { kind: "forget" }),
      "拡張機能",
      `${title} の承認を取り消す`,
      false,
      `Forget ${title} Approval`,
    );
  };
  for (const command of COMMANDS) {
    if (NOT_ON_THE_LINE.has(command.id)) continue;
    add(
      command.id,
      CATEGORY_LABELS[command.category],
      command.label,
      false,
      command.english,
      !input.available(command.id),
    );
  }
  for (const profile of input.profiles ?? [])
    add(
      agentProfileCommandId(profile.id),
      CATEGORY_LABELS.Agent,
      `このエージェントのプロファイルを「${profile.label}」に切り替える`,
      false,
      `Switch Agent Profile to ${profile.label}`,
    );
  for (const page of input.pages ?? [])
    add(pageCommandId(page.repository), "ページ", page.title);
  for (const offer of input.task?.offers ?? []) {
    add(
      extensionRowId(offer.repository, { kind: "task", id: offer.entry.id }),
      `タスク #${String(input.task?.id)}`,
      offer.entry.title,
    );
  }
  for (const extension of input.extensions ?? []) {
    for (const entry of extension.palette) {
      add(
        extensionCommandId(extension.repository, entry.id),
        extension.title,
        entry.title,
        true,
      );
    }
    add(
      extensionRowId(extension.repository, { kind: "info" }),
      "拡張機能",
      `${extension.title} の情報を表示`,
      false,
      `Show ${extension.title} Info`,
    );
    add(
      extensionRowId(extension.repository, { kind: "log" }),
      "拡張機能",
      `${extension.title} のログを表示`,
      false,
      `Show ${extension.title} Log`,
    );
    forget(extension.repository, extension.title);
  }
  for (const extension of input.notRunning ?? []) {
    add(
      extensionRowId(extension.repository, { kind: "info" }),
      "拡張機能",
      `${extension.why}（${settingsPath("拡張機能")} で使えるようにする）`,
    );
    forget(extension.repository, extension.repository);
  }
  for (const command of input.user ?? []) {
    add(
      extensionCommandId(USER_COMMANDS_REPOSITORY, command.id),
      "commands.ts",
      // What it does, when its `register` says (none: its usage alone).
      command.title,
      true,
    );
  }
  return entries;
}

/**
 * The entries as the interpreter's table. A command of an extension or of
 * the person's takes the words after its name as they are typed (its own
 * line, as a binding's `args`); every other takes nothing. Its title, where
 * it belongs and the keys in effect are the declaration's, so completion and
 * `--help` say them; the Editor's ex commands' titles are their
 * `defineEx`'s.
 */
export function commandLineTable(
  entries: readonly CommandLineEntryWire[],
  editor: {
    /** The Editor's commands by name (its registry's, `editorCommandNames`). */
    readonly commands: readonly EditorCommandName[];
    /** Whether the line is in an Editor: where there is none, they are disabled. */
    readonly here: boolean;
  } = { commands: [], here: false },
): CommandTable {
  const declarations = [
    // `pane` and `term` (`paneCommands.ts`): declared once, read the same
    // here, from a binding's args and from `devhub --tell`.
    ...PANE_DECLARATIONS,
    ...entries.map(
      (entry): CommandDeclaration => ({
        name: entry.name,
        ...(entry.title === undefined ? {} : { title: entry.title }),
        ...(entry.english === undefined ? {} : { english: entry.english }),
        category: entry.category,
        keys: entry.keys,
        needs: "nothing",
        ...(entry.words ? { ownLine: true } : {}),
        ...(entry.disabled === true ? { disabled: true } : {}),
      }),
    ),
    ...editor.commands
      .filter((command) => !NOT_ON_THE_LINE.has(command.name))
      .map((command): CommandDeclaration => {
        if (command.action === true)
          // An action (`action:<id>`) takes nothing and runs as its key
          // would in the mode the line was opened in.
          return {
            name: command.name,
            category: "エディタ",
            title: command.title,
            english: command.english,
            keys: command.keys ?? [],
            needs: "editor",
            ...(editor.here && command.refused === undefined
              ? {}
              : { disabled: true }),
            ...(command.refused === undefined ? {} : { why: command.refused }),
          };
        const pane = PANE_EX[command.name];
        return {
          name: command.name,
          category: "エディタ",
          title: command.title,
          english: command.english,
          // Where there is no Editor it would do nothing (`whoRuns` refuses
          // it, saying so); a command that is every pane's does it there too.
          ...(editor.here || pane !== undefined ? {} : { disabled: true }),
          needs: "editor",
          ...(pane === undefined ? {} : { pane }),
          ownLine: true,
          ...(command.abbreviation === undefined
            ? {}
            : { abbreviation: command.abbreviation }),
          ...(command.range ? { range: true } : {}),
        };
      }),
  ];
  return { all: () => declarations };
}

/** An extension's Editor command's title (`:review`), wherever it is named. */
export function extensionCommandTitle(extension: string): string {
  return `拡張機能 ${extension} のサブコマンドを実行する（引数なしでそのページを開く）`;
}

/** The same in English. */
export function extensionCommandEnglish(extension: string): string {
  return `Run a subcommand of the extension ${extension} (no argument: open its page)`;
}

/**
 * One of the Editor's commands as the line names it: an ex command of its
 * registry (`:substitute`, `:s`), or an extension's.
 */
export interface EditorCommandName {
  readonly name: string;
  /** What it does (its `defineEx`'s title). */
  readonly title: string;
  /** The same in English (its `defineEx`'s). */
  readonly english: string;
  /** The shortest prefix that names it (`s`), when shorter than its name. */
  readonly abbreviation?: string;
  /** It may be preceded by a range of lines. */
  readonly range: boolean;
  /**
   * One of the Editor's actions (`action:<id>`): it takes nothing, and runs
   * as its key would in the mode the line was opened in.
   */
  readonly action?: true;
  /** The keys its entry is bound to (an action's), in Vim notation. */
  readonly keys?: readonly string[];
  /** Why it cannot run in the mode the line was opened in (an action of another mode's). */
  readonly refused?: string;
}

/** The words an `ownLine` entry is given: the line after its name, split at blanks. */
export function lineWords(text: string): readonly string[] {
  const trimmed = text.trim();
  return trimmed === "" ? [] : trimmed.split(/\s+/u);
}
