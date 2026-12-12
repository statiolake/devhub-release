/**
 * The settings' scopes, declarations and file layers, shared by DevHub's
 * settings, the extensions' and the hosts (pure: it imports only the
 * schema's type); and a settings file's language sections
 * (`docs/editor.md` "Settings"):
 * `[language.<id>]` holds the file's own shape for that language, so a
 * setting's value for a language is its key's path under it
 * (`[language.go.editor] tab_width = 8` in `settings.toml`,
 * `[language.markdown.copilot] enabled = false` in `editor-settings.toml`),
 * as VS Code's `"[go]": { … }` holds its settings for Go. Only a setting
 * that admits the `language` scope is taken there. Pure.
 */

import type { Schema } from "./schema.js";

/**
 * Where a value may be held, widest first. `language`: for every buffer of
 * one language (the buffer's `editor.language`), as Vim's ftplugins and VS
 * Code's language overrides set them.
 */
export type SettingScope = "global" | "language" | "window" | "buffer";

/** The scopes a file holds a value at: the plain key, and its language sections. */
export const FILE_SCOPES: readonly SettingScope[] = ["global", "language"];

/**
 * The values a file layer holds: the plain keys' (global) and each
 * language section's, by setting key.
 */
export interface FileValues {
  readonly global: Readonly<Record<string, boolean | number | string>>;
  readonly languages: Readonly<
    Record<string, Readonly<Record<string, boolean | number | string>>>
  >;
}

export const NO_VALUES: FileValues = { global: {}, languages: {} };

/** One setting: its key in the settings file's namespace, its schema, the scopes it admits. */
export interface SettingDeclaration {
  /** `editor.tab_width`; an extension's `copilot.enabled` (`<name>.<setting>`). */
  readonly key: string;
  readonly schema: Schema;
  readonly default: boolean | number | string;
  /** The scopes it admits, widest first. */
  readonly scopes: readonly SettingScope[];
  readonly description: string;
}

export const LANGUAGE_SECTION = "language";

/** A language id a section may be keyed by: Monaco's ids (`go`, `objective-c`, `terraform-vars`). */
export const LANGUAGE_ID = /^[A-Za-z0-9_+-]+$/u;

/** A setting's path in its file for `language`: `language.<id>.<key>`. */
export function languagePath(language: string, key: string): string[] {
  return [LANGUAGE_SECTION, language, ...key.split(".")];
}
