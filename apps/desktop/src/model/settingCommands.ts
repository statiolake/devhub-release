/**
 * `:set` and its kind (`docs/editor.md`, "Settings"): ordinary commands of the
 * command line (`commandLine.ts`) whose signatures are derived from the
 * settings' declarations, DevHub's (`editorSettings.ts`) and each enabled
 * extension's, so no list is written twice.
 */

import { ok, refused, type Result } from "./result.js";
import { fencedCode } from "./markdownCode.js";
import type {
  CommandDeclaration,
  Signature,
  Invocation,
} from "./commandLine.js";
import { describeSchema, shown } from "./schema.js";
import {
  isFileScope,
  type SettingDeclaration,
  type SettingScope,
} from "./settingLayers.js";
import { SETTINGS_FILE_NAME, USER_SETTINGS } from "./workspaceSettings.js";

/** `scope`: the one each names (`set`: the narrowest there). */
export const SETTING_COMMANDS = {
  set: {
    scope: undefined,
    title: "設定をここで最も狭い範囲で変える、または値を表示する",
    english: "Change a setting at the narrowest scope here, or show its value",
  },
  setglobal: {
    scope: "global",
    title: "設定をすべてのバッファとペーンで変える",
    english: "Change a setting for every buffer and window",
  },
  setlanguage: {
    scope: "language",
    title: "設定をこのバッファの言語のバッファすべてで変える",
    english: "Change a setting for every buffer of this buffer's language",
  },
  setwindow: {
    scope: "window",
    title: "設定をこのペーンで変える",
    english: "Change a setting for this window",
  },
  setbuffer: {
    scope: "buffer",
    title: "設定をこのバッファで変える",
    english: "Change a setting for this buffer",
  },
} as const satisfies Record<
  string,
  { readonly scope: SettingScope | undefined } & Required<
    Pick<CommandDeclaration, "title" | "english">
  >
>;

export type SettingCommand = keyof typeof SETTING_COMMANDS;

type SettingRequest =
  | { readonly kind: "list" }
  | { readonly kind: "show"; readonly key: string }
  | {
      readonly kind: "set";
      readonly key: string;
      readonly value: unknown;
      readonly persist: boolean;
    }
  | { readonly kind: "unset"; readonly key: string; readonly persist: boolean };

export function settingCommands(
  settings: readonly SettingDeclaration[],
): readonly CommandDeclaration[] {
  return (Object.keys(SETTING_COMMANDS) as SettingCommand[]).map((name) => {
    const { scope, title, english } = SETTING_COMMANDS[name];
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
          {
            name: "value",
            schema: { ...setting.schema, description: setting.description },
            optional: true,
          },
        ],
        flags: [
          { name: "unset", title: "Drop the value at this scope" },
          ...(isFileScope(written) && setting.scopes.includes(written)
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
      title,
      english,
      // The language scope is the current buffer's language.
      needs:
        scope === "window" || scope === "buffer" || scope === "language"
          ? "editor"
          : "nothing",
      signatures,
    } satisfies CommandDeclaration;
  });
}

export function settingRequest(
  invocation: Pick<Invocation, "flags" | "arguments">,
): Result<SettingRequest> {
  const key = invocation.arguments.key as string | undefined;
  const persist = invocation.flags.persist === true;
  const unset = invocation.flags.unset === true;
  const hasValue = "value" in invocation.arguments;
  if (key === undefined) return ok({ kind: "list" });
  if (unset && hasValue)
    return refused(
      `--unset takes no value: ${key} ${String(invocation.arguments.value)}`,
    );
  if (unset) return ok({ kind: "unset", key, persist });
  if (!hasValue)
    return persist
      ? refused(`--persist needs a value to write: ${key} <value> --persist`)
      : ok({ kind: "show", key });
  return ok({ kind: "set", key, value: invocation.arguments.value, persist });
}

/** A scope, and in the two scopes a file holds this run's value or the file's. */
export type SettingSource =
  | "buffer"
  | "window"
  | "language-run"
  | "language-file"
  | "run"
  | "file"
  | "default";

export function settingFile(key: string): string {
  return key.startsWith("editor.") ? SETTINGS_FILE_NAME : USER_SETTINGS;
}

/**
 * A source in English words: `go, set for this run`. They are the extension
 * API's `ActiveEditor.settings[name].from`, a value an extension may compare,
 * so they stay as they are; what the person reads is `settingSourceLabel`.
 */
export function sourceWords(
  key: string,
  { source, language }: Omit<SettingInEffect, "value">,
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

/** A source in the words the person reads: `go、この実行のあいだ`. */
export function settingSourceLabel(
  key: string,
  { source, language }: Omit<SettingInEffect, "value">,
): string {
  const file = settingFile(key);
  const lang = language ?? "その言語";
  switch (source) {
    case "buffer":
      return "このバッファ";
    case "window":
      return "このペーン";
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

export interface SettingInEffect {
  readonly value: unknown;
  readonly source: SettingSource;
  readonly language?: string;
}

/** `editor.tab_width = 2（このバッファ）`. */
export function editorSettingSaid(key: string, now: SettingInEffect): string {
  return `${key} = ${shown(now.value)}（${settingSourceLabel(key, now)}）`;
}

/** A setting in completion's details (Markdown), under its key. */
export function settingMarkdown(
  setting: Pick<
    SettingDeclaration,
    "key" | "schema" | "default" | "description"
  >,
  now: SettingInEffect | undefined,
): string {
  const facts = [
    `型: ${describeSchema(setting.schema)}`,
    `デフォルト: ${shown(setting.default)}`,
    ...(now === undefined
      ? []
      : [`値: ${shown(now.value)}（${settingSourceLabel(setting.key, now)}）`]),
  ];
  return `${setting.description}\n\n${fencedCode(facts.join("\n"), "text")}`;
}
