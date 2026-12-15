/**
 * What the command line names (`docs/keybindings.md` "The command
 * line"): every command DevHub could run now, by the name a binding gives
 * it, as declarations the line's interpreter reads (`model/commandLine.ts`).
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
import type { CommandLineEntryWire } from "../ipc/contract.js";
import type { CommandDeclaration, CommandTable } from "./commandLine.js";
import {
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
 * Commands the line never names.
 *
 * `forward_prefix` is a *key* — the real Command-Q passed to the surface —
 * and from a line there is no keystroke to forward. The line itself is left
 * out because naming it would only open what is already open.
 */
const NOT_ON_THE_LINE: ReadonlySet<CommandId> = new Set<CommandId>([
  "forward_prefix",
  "open_command_line",
]);

/**
 * The line's entries, in the order its completion lists them when nothing
 * is typed.
 *
 * Only the commands that would do something now are named: `available` is
 * asked about each, and the caller answers it with the chord resolver
 * itself, so an entry is offered exactly when its key would not be a no-op.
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
   * The commands the person's `commands.ts` registers: each a `user:`
   * entry, titled when its `register` gave one (`CommandOptions.title`).
   */
  readonly user?: readonly { readonly id: string; readonly title?: string }[];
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
  ) => {
    entries.push({
      name,
      ...(title === undefined ? {} : { title }),
      // A title already in English says it once.
      ...(english === undefined || english === title ? {} : { english }),
      category,
      keys: keysForCommand(input.bindings, name),
      words,
    });
  };
  for (const command of COMMANDS) {
    if (NOT_ON_THE_LINE.has(command.id) || !input.available(command.id))
      continue;
    add(
      command.id,
      CATEGORY_LABELS[command.category],
      command.label,
      false,
      command.english,
    );
  }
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
    /** Whether the line is in an Editor: where there is none, their title says so. */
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
      }),
    ),
    ...editor.commands.map((command): CommandDeclaration => {
      const pane = PANE_EX[command.name];
      return {
        name: command.name,
        category: "エディタ",
        // Where there is no Editor, it is said before what it would do;
        // a command that is every pane's does it there too.
        title:
          editor.here || pane !== undefined
            ? command.title
            : `${command.title}（ここにエディタはありません）`,
        english:
          editor.here || pane !== undefined
            ? command.english
            : `${command.english} (there is no Editor here)`,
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
}

/** The words an `ownLine` entry is given: the line after its name, split at blanks. */
export function lineWords(text: string): readonly string[] {
  const trimmed = text.trim();
  return trimmed === "" ? [] : trimmed.split(/\s+/u);
}
