/**
 * The settings' scopes, declarations and file layers, shared by DevHub's
 * settings, the extensions' and the hosts, with the two rules both ends of
 * a setting follow: what it may be set to (`settingRefusal`) and which of
 * its two file-held layers is in effect (`heldAt`); and a settings file's language sections
 * (`docs/editor.md` "Settings"):
 * `[language.<id>]` holds the file's own shape for that language, so a
 * setting's value for a language is its key's path under it
 * (`[language.go.editor] tab_width = 8` in `settings.toml`,
 * `[language.markdown.copilot] enabled = false` in `editor-settings.toml`),
 * as VS Code's `"[go]": { … }` holds its settings for Go. Only a setting
 * that admits the `language` scope is taken there. Pure.
 */

import { checkValue, type Schema } from "./schema.js";

/** What a setting is set to. */
export type SettingValue = boolean | number | string;

/**
 * A setting being given a value: which, what (`null`: what it has there is
 * dropped), and the language it is for (`null`: every one).
 */
export type SettingGiven = readonly [
  key: string,
  value: SettingValue | null,
  language: string | null,
];

export function isSettingValue(value: unknown): value is SettingValue {
  return (
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "string"
  );
}

/**
 * Where a value may be held, widest first. `language`: for every buffer of
 * one language (the buffer's `editor.language`), as Vim's ftplugins and VS
 * Code's language overrides set them.
 */
export type SettingScope = "global" | "language" | "window" | "buffer";

/** Where a buffer's setting may be held, widest first. */
export const BUFFER_SCOPES = [
  "global",
  "language",
  "buffer",
] as const satisfies readonly SettingScope[];

/** No layer sets anything. */
export const NO_VALUES: LayerValues = { global: {}, languages: {} };

/** The scopes a file holds a value at: the plain key, and its language sections. */
export const FILE_SCOPES = [
  "global",
  "language",
] as const satisfies readonly SettingScope[];
export type FileScope = (typeof FILE_SCOPES)[number];

/** The scopes a value is held at while DevHub runs, by no file. */
export type LocalScope = Exclude<SettingScope, FileScope>;

export function isFileScope(scope: SettingScope): scope is FileScope {
  return (FILE_SCOPES as readonly SettingScope[]).includes(scope);
}

/**
 * The values a file layer holds: the plain keys' (global) and each
 * language section's, by setting key.
 */
export interface LayerValues {
  readonly global: Readonly<Record<string, SettingValue>>;
  readonly languages: Readonly<
    Record<string, Readonly<Record<string, SettingValue>>>
  >;
}

/** Two layers as one, `over`'s values in place of `under`'s, key by key. */
export function layered(under: LayerValues, over: LayerValues): LayerValues {
  const languages: Record<string, Readonly<Record<string, SettingValue>>> = {
    ...under.languages,
  };
  for (const [language, values] of Object.entries(over.languages))
    languages[language] = { ...languages[language], ...values };
  return { global: { ...under.global, ...over.global }, languages };
}

/**
 * The value held at a scope a file holds, the global one or (`language`)
 * that language's: this run's over the file's. `undefined`: neither has one.
 */
export function heldAt(
  layers: Pick<GlobalLayers, "file" | "run">,
  key: string,
  language?: string,
): { readonly value: SettingValue; readonly from: "run" | "file" } | undefined {
  for (const from of ["run", "file"] as const) {
    const { global, languages } = layers[from];
    const values = language === undefined ? global : languages[language];
    const value = values?.[key];
    if (value !== undefined) return { value, from };
  }
  return undefined;
}

/** One setting: its key in the settings file's namespace, its schema, the scopes it admits. */
export interface SettingDeclaration {
  /** `editor.tab_width`; an extension's `copilot.enabled` (`<name>.<setting>`). */
  readonly key: string;
  readonly schema: Schema;
  readonly default: SettingValue;
  /** The scopes it admits, widest first. */
  readonly scopes: readonly SettingScope[];
  readonly description: string;
}

/**
 * Why `value` cannot be the setting's at `scope`, in words, or `undefined`
 * when it can; `undefined` as the value drops the one there. `setting` is
 * what `key` is, if anything; `language` the language-scope value's.
 */
export function settingRefusal(
  key: string,
  setting: Pick<SettingDeclaration, "schema" | "scopes"> | undefined,
  value: unknown,
  scope: SettingScope,
  language?: string,
): string | undefined {
  if (setting === undefined) return `${key} という設定はありません`;
  if (!setting.scopes.includes(scope))
    return `${key} は ${scope} の範囲に値を持ちません（持てる範囲: ${setting.scopes.join(", ")}）`;
  if (language !== undefined && !LANGUAGE_ID.test(language))
    return `${JSON.stringify(language)} は言語 id ではありません`;
  if (value === undefined) return undefined;
  const checked = checkValue(setting.schema, value);
  return "error" in checked ? `${key}: ${checked.error}` : undefined;
}

export const LANGUAGE_SECTION = "language";

/** A language id a section may be keyed by: Monaco's ids (`go`, `objective-c`, `terraform-vars`). */
export const LANGUAGE_ID = /^[A-Za-z0-9_+-]+$/u;

/** A setting's key in its file for `language`: `language.<id>.<key>`. */
export function languageKey(language: string, key: string): string {
  return `${LANGUAGE_SECTION}.${language}.${key}`;
}

/** The two layers main keeps, each global and per language: the file's values and the run-time ones. */
export interface GlobalLayers {
  /**
   * The files' values: `settings.toml`'s (`[editor]` and
   * `[language.<id>.editor]`), and the extensions' settings from the
   * person's `editor-settings.toml` (the tree of what has no Workspace).
   */
  readonly file: LayerValues;
  /** Set for this run (`:setglobal`, `:setlanguage`, an extension's `settings.set`). */
  readonly run: LayerValues;
  /** How many times main's `run` had changed by then: which of `setRun`'s answers it has. */
  readonly runRevision: number;
  /**
   * The enabled extensions' settings, declared as DevHub's own are
   * (`extensionSettingDeclarations`): keyed `<name>.<setting>`. Absent: as
   * they were.
   */
  readonly declarations?: readonly SettingDeclaration[];
}

/** One buffer's, or one window's. */
interface OwnValues {
  readonly id: number;
  readonly values: Readonly<Record<string, SettingValue>>;
}

/** A buffer's and a window's own values, by id (`OptionStore.locals`). */
export interface LocalValues {
  readonly buffers: readonly OwnValues[];
  readonly windows: readonly OwnValues[];
}
