/**
 * The settings' scopes, declarations and file layers, shared by DevHub's
 * settings, the extensions' and the hosts, with the two rules both ends of a
 * setting follow: what it may be set to (`settingRefusal`) and which of its two
 * file-held layers is in effect (`heldAt`). What they mean is `docs/editor.md`,
 * "Settings".
 */

import type { BufferId } from "./editorIds.js";
import type { PageId } from "./ids.js";
import { checkValue, type Schema } from "./schema.js";

export type SettingValue = boolean | number | string;

/** `value` null: what it has there is dropped; `language` null: every one. */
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
 * Where a value may be held, widest first. `language`: for every buffer of one
 * language, as Vim's ftplugins and VS Code's language overrides set them.
 */
export type SettingScope = "global" | "language" | "window" | "buffer";

export const BUFFER_SCOPES = [
  "global",
  "language",
  "buffer",
] as const satisfies readonly SettingScope[];

export const NO_VALUES: LayerValues = { global: {}, languages: {} };

/** The scopes a file holds a value at: the plain key, and its language sections. */
export const FILE_SCOPES = [
  "global",
  "language",
] as const satisfies readonly SettingScope[];
export type FileScope = (typeof FILE_SCOPES)[number];

export type LocalScope = Exclude<SettingScope, FileScope>;

export function isFileScope(scope: SettingScope): scope is FileScope {
  return (FILE_SCOPES as readonly SettingScope[]).includes(scope);
}

/** The values a file layer holds, by setting key. */
export interface LayerValues {
  readonly global: Readonly<Record<string, SettingValue>>;
  readonly languages: Readonly<
    Record<string, Readonly<Record<string, SettingValue>>>
  >;
}

/** `over`'s values in place of `under`'s, key by key. */
export function layered(under: LayerValues, over: LayerValues): LayerValues {
  const languages: Record<string, Readonly<Record<string, SettingValue>>> = {
    ...under.languages,
  };
  for (const [language, values] of Object.entries(over.languages))
    languages[language] = { ...languages[language], ...values };
  return { global: { ...under.global, ...over.global }, languages };
}

/**
 * This run's value goes over the file's; `language`: that language's, not the
 * global one.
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

export interface SettingDeclaration {
  /** `editor.tab_width`; an extension's `copilot.enabled` (`<name>.<setting>`). */
  readonly key: string;
  readonly schema: Schema;
  readonly default: SettingValue;
  /** Widest first. */
  readonly scopes: readonly SettingScope[];
  readonly description: string;
}

/**
 * Why `value` cannot be the setting's at `scope`, in words, or `undefined` when
 * it can; `undefined` as the value drops the one there. `setting`: what `key`
 * is, if anything.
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
  return checked.kind === "refused"
    ? `${key}: ${checked.refusal.reason}`
    : undefined;
}

export const LANGUAGE_SECTION = "language";

/** Monaco's ids (`go`, `objective-c`, `terraform-vars`). */
export const LANGUAGE_ID = /^[A-Za-z0-9_+-]+$/u;

export function languageKey(language: string, key: string): string {
  return `${LANGUAGE_SECTION}.${language}.${key}`;
}

/** The two layers main keeps. */
export interface GlobalLayers {
  /**
   * `settings.toml`'s, and the extensions' settings from the person's
   * `editor-settings.toml` (the tree of what has no Workspace).
   */
  readonly file: LayerValues;
  /** Set for this run. */
  readonly run: LayerValues;
  /** How many times main's `run` had changed by then: which of `setRun`'s answers it has. */
  readonly runRevision: number;
  /**
   * The enabled extensions' (`extensionSettingDeclarations`). Absent: as they
   * were.
   */
  readonly declarations?: readonly SettingDeclaration[];
}

export interface OwnValues<I> {
  readonly id: I;
  readonly values: Readonly<Record<string, SettingValue>>;
}

export interface LocalValues {
  readonly buffers: readonly OwnValues<BufferId>[];
  readonly windows: readonly OwnValues<PageId>[];
}
