/**
 * `:set`, `:setglobal`, `:setlanguage`, `:setwindow`, `:setbuffer`
 * (`docs/editor.md` "Settings"): ordinary commands of the command line
 * (`commandLine.ts`) whose signatures are derived from the settings'
 * declarations, one per setting (its key a literal, its value that
 * setting's schema), so no list is written twice. The declarations are
 * DevHub's (`editorSettings.ts`) and each enabled extension's (its
 * manifest's `settings`, keyed `<name>.<setting>`): one kind of setting,
 * one store, one resolver.
 *
 * - `:set key value` sets the value at the narrowest scope the setting
 *   admits where it runs (a buffer's or a window's in the Editor, else the
 *   run-time global one) and says which. `:setglobal`, `:setlanguage` (the
 *   current buffer's language), `:setwindow`, `:setbuffer` name the scope;
 *   only a setting that admits it has a signature there.
 * - `:set key` says the value in effect and where it comes from (the
 *   buffer, the window, its language's, set for this run, the file, the
 *   default). `:set` alone lists the settings not at their default.
 * - `--unset` drops the value at that scope, so a wider one shows through.
 * - Values set so are for this run (a buffer's or a window's for its
 *   life). `--persist` (the global and the language scope: the two a file
 *   holds) writes the file instead, through the same path a save in the
 *   Settings window takes, and drops the run-time value there so the
 *   file's is in effect; with `--unset` it removes the key from the file.
 *
 * Pure.
 */

import type { CommandDeclaration, Signature } from "./commandLine.js";
import { describeSchema, shown, type Schema } from "./schema.js";
import { SETTINGS_FILE_NAME } from "../ipc/settings.js";
import {
  FILE_SCOPES,
  type SettingDeclaration,
  type SettingScope,
} from "./settingLayers.js";
import { USER_SETTINGS } from "./workspaceSettings.js";

/** The five commands and the scope each names (`set`: the narrowest there). */
export const SETTING_COMMANDS = {
  set: undefined,
  setglobal: "global",
  setlanguage: "language",
  setwindow: "window",
  setbuffer: "buffer",
} as const satisfies Record<string, SettingScope | undefined>;

export type SettingCommand = keyof typeof SETTING_COMMANDS;

/** What each does: its declaration's title, the Editor's `:set` as DevHub's. */
export const SETTING_TITLES: Record<SettingCommand, string> = {
  set: "設定をここで最も狭い範囲で変える、または値を表示する",
  setglobal: "設定をすべてのバッファとウィンドウで変える",
  setlanguage: "設定をこのバッファの言語のバッファすべてで変える",
  setwindow: "設定をこのウィンドウで変える",
  setbuffer: "設定をこのバッファで変える",
};

/** The same in English (`CommandDeclaration.english`). */
export const SETTING_ENGLISH: Record<SettingCommand, string> = {
  set: "Change a setting at the narrowest scope here, or show its value",
  setglobal: "Change a setting for every buffer and window",
  setlanguage: "Change a setting for every buffer of this buffer's language",
  setwindow: "Change a setting for this window",
  setbuffer: "Change a setting for this buffer",
};

/** What a line of one of the four asks, once read. */
export type SettingRequest =
  | { readonly kind: "list" }
  | { readonly kind: "show"; readonly key: string }
  | {
      readonly kind: "set";
      readonly key: string;
      readonly value: unknown;
      readonly persist: boolean;
    }
  | { readonly kind: "unset"; readonly key: string; readonly persist: boolean };

/** The five commands' declarations, from the settings' declarations. */
export function settingCommands(
  settings: readonly SettingDeclaration[],
): readonly CommandDeclaration[] {
  return (Object.keys(SETTING_COMMANDS) as SettingCommand[]).map((name) => {
    const scope = SETTING_COMMANDS[name];
    const signatures: Signature[] =
      name === "set"
        ? [{ title: "List the settings not at their default" }]
        : [];
    for (const setting of settings) {
      if (scope !== undefined && !setting.scopes.includes(scope)) continue;
      // `--persist` where the scope written is one a file holds: `:set`
      // writes the global value (the file's plain key).
      const written = scope ?? "global";
      signatures.push({
        positionals: [
          {
            name: "key",
            schema: {
              type: "literal",
              value: setting.key,
              description: setting.description,
            },
          },
          { name: "value", schema: setting.schema, optional: true },
        ],
        flags: [
          { name: "unset", title: "Drop the value at this scope" },
          ...(FILE_SCOPES.includes(written) && setting.scopes.includes(written)
            ? [
                {
                  name: "persist",
                  title: `Write the settings file (${SETTINGS_FILE_NAME}, or ${USER_SETTINGS} for an extension's), as the Settings window does, not this run`,
                },
              ]
            : []),
        ],
      });
    }
    return {
      name,
      title: SETTING_TITLES[name],
      english: SETTING_ENGLISH[name],
      // The language scope is the current buffer's language.
      needs:
        scope === "window" || scope === "buffer" || scope === "language"
          ? "editor"
          : "nothing",
      signatures,
    } satisfies CommandDeclaration;
  });
}

/** An invocation of one of the five, as a request; or why it asks nothing sound. */
export function settingRequest(invocation: {
  readonly flags: Readonly<Record<string, unknown>>;
  readonly arguments: Readonly<Record<string, unknown>>;
}): SettingRequest | { readonly error: string } {
  const key = invocation.arguments.key as string | undefined;
  const persist = invocation.flags.persist === true;
  const unset = invocation.flags.unset === true;
  const hasValue = "value" in invocation.arguments;
  if (key === undefined) return { kind: "list" };
  if (unset && hasValue)
    return {
      error: `--unset takes no value: ${key} ${String(invocation.arguments.value)}`,
    };
  if (unset) return { kind: "unset", key, persist };
  if (!hasValue)
    return persist
      ? { error: `--persist needs a value to write: ${key} <value> --persist` }
      : { kind: "show", key };
  return { kind: "set", key, value: invocation.arguments.value, persist };
}

/**
 * Where a value in effect comes from, as `:set key` says it: a scope, and
 * in the two scopes a file holds (the language's, the global one), this
 * run's value or the file's.
 */
export type SettingSource =
  | "buffer"
  | "window"
  | "language-run"
  | "language-file"
  | "run"
  | "file"
  | "default";

/** The file a setting's file layer is: DevHub's own, or the settings tree for an extension's. */
export function settingFile(key: string): string {
  return key.startsWith("editor.") ? SETTINGS_FILE_NAME : USER_SETTINGS;
}

/**
 * A source in English words: `this buffer`, `go, set for this run`,
 * `go, settings.toml`, `editor-settings.toml`, `the default`. `language`
 * is the buffer's, for the two language sources. The extension API's
 * `ActiveEditor.settings[name].from`, a value an extension may compare,
 * so it stays as it is; what the person reads is `sourceLabel`.
 */
export function sourceWords(
  source: SettingSource,
  key: string,
  language?: string,
): string {
  const file = settingFile(key);
  const lang = language ?? "its language";
  switch (source) {
    case "buffer":
      return "this buffer";
    case "window":
      return "this window";
    case "language-run":
      return `${lang}, set for this run`;
    case "language-file":
      return `${lang}, ${file}`;
    case "run":
      return "set for this run";
    case "file":
      return file;
    case "default":
      return "the default";
  }
}

/**
 * A source in the words the person reads (`:set key`, completion's
 * details, the status item's `オフ: …`): `このバッファ`,
 * `go、この実行のあいだ`, `go、settings.toml`, `デフォルト`.
 */
export function sourceLabel(
  source: SettingSource,
  key: string,
  language?: string,
): string {
  const file = settingFile(key);
  const lang = language ?? "その言語";
  switch (source) {
    case "buffer":
      return "このバッファ";
    case "window":
      return "このウインドウ";
    case "language-run":
      return `${lang}、この実行のあいだ`;
    case "language-file":
      return `${lang}、${file}`;
    case "run":
      return "この実行のあいだ";
    case "file":
      return file;
    case "default":
      return "デフォルト";
  }
}

/** A setting's value in effect and where it comes from (`OptionStore.resolve`). */
export interface SettingInEffect {
  readonly value: unknown;
  readonly source: SettingSource;
  readonly language?: string;
}

/** What `:set key` says: `editor.tab_width = 2（このバッファ）`. */
export function settingSaid(key: string, now: SettingInEffect): string {
  return `${key} = ${shown(now.value)}（${sourceLabel(now.source, key, now.language)}）`;
}

/**
 * A setting in completion's details (Markdown), under its key: its
 * description, then, as code, its type and default (its declaration's),
 * and the value in effect and where it comes from (what `:set key` says).
 */
export function settingMarkdown(
  setting: {
    readonly key: string;
    readonly schema: Schema;
    readonly default: unknown;
    readonly description: string;
  },
  now: SettingInEffect | undefined,
): string {
  const fence = "```";
  return [
    `${setting.description}\n`,
    `${fence}text`,
    `型: ${describeSchema(setting.schema)}`,
    `デフォルト: ${shown(setting.default)}`,
    ...(now === undefined
      ? []
      : [
          `値: ${shown(now.value)}（${sourceLabel(now.source, setting.key, now.language)}）`,
        ]),
    fence,
  ].join("\n");
}
