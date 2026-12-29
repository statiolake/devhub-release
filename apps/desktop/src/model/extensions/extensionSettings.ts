/**
 * An extension's settings as DevHub's own are: declarations, keys and types
 * in the settings tree, and the values its parts read.
 */

import type { JsonObject, JsonValue } from "../jsonValue.js";
import {
  heldAt,
  isSettingValue,
  LANGUAGE_SECTION,
  languageKey,
  type LayerValues,
  type SettingDeclaration,
  type SettingValue,
} from "../settingLayers.js";
import { settingsSection, type SettingsTree } from "../workspaceSettings.js";
import type { ExtensionManifest } from "./manifest.js";

/** What a part that names a setting its manifest does not declare is told. */
export const settingNotDeclared = (
  name: unknown,
  extension: string,
  declared: Readonly<Record<string, unknown>>,
): string =>
  `${JSON.stringify(name)} is not a setting of ${extension}: its manifest declares ${Object.keys(declared).join(", ") || "none"}`;

/**
 * A setting's key in the settings tree: under the extension's name, as a
 * VS Code extension's settings are under its prefix (`docker.interval`,
 * `[docker] interval = 5000` in `editor-settings.toml`).
 */
export function extensionSettingKey(
  manifest: Pick<ExtensionManifest, "name">,
  setting: string,
): string {
  return `${manifest.name}.${setting}`;
}

/** Of `settings`, by their keys in the tree, those of `manifest`'s extension, by their own names. */
export function settingsOfExtension<V>(
  manifest: Pick<ExtensionManifest, "name">,
  settings: Readonly<Record<string, V>>,
): Record<string, V> {
  const prefix = extensionSettingKey(manifest, "");
  return Object.fromEntries(
    Object.entries(settings).flatMap(([key, value]) =>
      key.startsWith(prefix) ? [[key.slice(prefix.length), value]] : [],
    ),
  );
}

/**
 * An extension's settings as its parts read them (`ctx.settings`): each
 * declared setting's value in effect at the global scope (this run's over
 * the tree's, else the manifest's default) and, for one that admits the
 * language scope, at each language that has a value of its own (this
 * run's over the tree's). The tree is the one its part is answered from
 * (its Workspace's, or the person's for a `ui` part), its values checked
 * against the types where it was merged; `run` is DevHub's run-time
 * layer, every extension's keys.
 */
export interface PartSettingsWire {
  readonly global: JsonObject;
  readonly languages: {
    readonly [language: string]: JsonObject;
  };
}

export function extensionPartSettings(
  manifest: Pick<ExtensionManifest, "name" | "settings">,
  tree: SettingsTree,
  run: LayerValues,
): PartSettingsWire {
  const file = extensionSettingValues([manifest], tree);
  const global: Record<string, JsonValue> = {};
  const languages: Record<string, Record<string, JsonValue>> = {};
  const ids = new Set([
    ...Object.keys(file.languages),
    ...Object.keys(run.languages),
  ]);
  for (const [name, setting] of Object.entries(manifest.settings)) {
    const key = extensionSettingKey(manifest, name);
    global[name] = heldAt({ run, file }, key)?.value ?? setting.default;
    if (!setting.scopes.includes("language")) continue;
    for (const id of ids) {
      const value = heldAt({ run, file }, key, id)?.value;
      if (value !== undefined) (languages[id] ??= {})[name] = value;
    }
  }
  return { global, languages };
}

/**
 * The extensions' settings as declarations of the one kind DevHub's own
 * are (`model/settingCommands.ts`): keyed `<name>.<setting>`, so `:set`
 * and its kind, completion, the language scope and the Settings window
 * take them as they take DevHub's, and the settings tree's merge holds each
 * file's value to its type (`model/workspaceSettings.ts`, `TreeRules`).
 */
export function extensionSettingDeclarations(
  manifests: readonly Pick<ExtensionManifest, "name" | "settings">[],
): SettingDeclaration[] {
  return manifests.flatMap((manifest) =>
    Object.entries(manifest.settings).map(([name, setting]) => ({
      ...setting,
      key: extensionSettingKey(manifest, name),
    })),
  );
}

/**
 * The file layer of the extensions' settings in a settings tree (merged,
 * its values checked against the types there): each declared setting's
 * value at its key, and at `language.<id>.<key>` for one that admits the
 * language scope.
 */
export function extensionSettingValues(
  manifests: readonly Pick<ExtensionManifest, "name" | "settings">[],
  tree: SettingsTree,
): LayerValues {
  const global: Record<string, SettingValue> = {};
  const languages: Record<string, Record<string, SettingValue>> = {};
  const ids = Object.keys(settingsSection(tree, LANGUAGE_SECTION) ?? {});
  for (const { key, scopes } of extensionSettingDeclarations(manifests)) {
    const value = settingsSection(tree, key);
    if (isSettingValue(value)) global[key] = value;
    if (!scopes.includes("language")) continue;
    for (const id of ids) {
      const one = settingsSection(tree, languageKey(id, key));
      if (isSettingValue(one)) (languages[id] ??= {})[key] = one;
    }
  }
  return { global, languages };
}
