/**
 * The settings tree the language servers and extensions are answered from
 * (`docs/editor-extensions.md`, decisions 23 and 24), in layers, lowest
 * first: a part's own defaults (its `servers[].settings`, put under by the
 * server), the person's `editor-settings.toml` beside DevHub's
 * `settings.toml`, the Workspace's `.vscode/settings.json` (JSONC), and its
 * `.devhub/settings.toml`.
 *
 * - **One tree.** VS Code writes a setting as a dotted key
 *   (`"python.analysis.typeCheckingMode": "basic"`) or nested
 *   (`"python": { "analysis": { … } }`); both are the same path here, so
 *   `workspace/configuration`'s `section` (`python.analysis`) and an
 *   extension's `get("python.analysis")` find it either way. A TOML table
 *   (`[python.analysis]`) and a quoted dotted key are the same too. As in
 *   VS Code, only a top-level key is a dotted path: a key inside a value
 *   is the server's own (`"deno.suggest.imports.hosts": {
 *   "https://deno.land": true }` keeps its host whole).
 * - **Merged** object by object; any other value (an array included) is
 *   replaced whole by the winning one.
 * - **Language overrides** (`"[python]": { … }`) are not read: a server is
 *   asked by section, not by language. Each is said as a problem.
 *
 * Pure: no file is read here (`main/extensionHosts/workspaceSettings.ts`
 * reads them), so the page, the hosts and main share it.
 */

export type SettingValue =
  | null
  | boolean
  | number
  | string
  | readonly SettingValue[]
  | { readonly [key: string]: SettingValue };

export type SettingsTree = { readonly [key: string]: SettingValue };

/** `.vscode/settings.json`, relative to the Workspace's folder. */
export const VSCODE_SETTINGS = ".vscode/settings.json";
/** `.devhub/settings.toml`, relative to the Workspace's folder: where writes go. */
export const DEVHUB_SETTINGS = ".devhub/settings.toml";

function isTree(value: unknown): value is SettingsTree {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * JSON with comments (`//`, `/* *\/`) and trailing commas, as VS Code
 * writes `settings.json`; a sentence with the line when it is not.
 */
export function parseJsonc(text: string): unknown {
  let out = "";
  let index = 0;
  const length = text.length;
  while (index < length) {
    const char = text[index] ?? "";
    const next = text[index + 1] ?? "";
    if (char === '"') {
      let end = index + 1;
      while (end < length && text[end] !== '"') {
        if (text[end] === "\\") end++;
        end++;
      }
      out += text.slice(index, end + 1);
      index = end + 1;
    } else if (char === "/" && next === "/") {
      while (index < length && text[index] !== "\n") index++;
    } else if (char === "/" && next === "*") {
      const end = text.indexOf("*/", index + 2);
      const stop = end === -1 ? length : end + 2;
      // Keep the lines, so a later error names the right one.
      out += text.slice(index, stop).replace(/[^\n]/gu, " ");
      index = stop;
    } else {
      out += char;
      index++;
    }
  }
  const withoutCommas = out.replace(/,(\s*[}\]])/gu, "$1");
  try {
    return JSON.parse(withoutCommas) as unknown;
  } catch (failure: unknown) {
    const message =
      failure instanceof Error ? failure.message : String(failure);
    const position = /position (\d+)/u.exec(message);
    const line =
      position === null
        ? undefined
        : withoutCommas.slice(0, Number(position[1])).split("\n").length;
    throw new Error(
      `it is not JSON with comments${line === undefined ? "" : ` (line ${String(line)})`}: ${message}`,
    );
  }
}

/** A value of a settings file as a setting: a TOML date as its ISO text. */
function settingValue(value: unknown): SettingValue {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(settingValue);
  if (isTree(value)) {
    const out: Record<string, SettingValue> = {};
    for (const [key, one] of Object.entries(value))
      out[key] = settingValue(one);
    return out;
  }
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  )
    return value;
  if (typeof value === "bigint") return Number(value);
  throw new Error(`a setting cannot be ${typeof value}`);
}

/** Two trees as one: objects merged key by key, `over` winning every other value. */
export function mergeSettings(
  base: SettingsTree,
  over: SettingsTree,
): SettingsTree {
  const out: Record<string, SettingValue> = { ...base };
  for (const [key, value] of Object.entries(over)) {
    const was = out[key];
    out[key] = isTree(was) && isTree(value) ? mergeSettings(was, value) : value;
  }
  return out;
}

function nested(path: readonly string[], value: SettingValue): SettingsTree {
  let out: SettingValue = value;
  for (const key of [...path].reverse()) out = { [key]: out };
  return out as SettingsTree;
}

/**
 * A settings file's object as one tree: each top-level dotted key a path
 * (a key inside a value is kept whole, as VS Code does). A language
 * override (`[python]`) is left out and said in `problems`.
 */
export function settingsTree(
  flat: { readonly [key: string]: unknown },
  problems: string[] = [],
  where = "",
): SettingsTree {
  let tree: SettingsTree = {};
  for (const [key, raw] of Object.entries(flat)) {
    if (/^\[.*\]$/u.test(key)) {
      problems.push(
        `${where}${key} is a language override, which DevHub does not read`,
      );
      continue;
    }
    const path = key.split(".").filter((part) => part !== "");
    if (path.length === 0) continue;
    tree = mergeSettings(tree, nested(path, settingValue(raw)));
  }
  return tree;
}

/** A dotted section of the tree, or all of it; `null` where there is none. */
export function settingsSection(
  tree: SettingsTree,
  name: string | undefined,
): SettingValue {
  if (name === undefined || name === "") return tree;
  let value: SettingValue = tree;
  for (const part of name.split(".")) {
    if (!isTree(value)) return null;
    value = value[part] ?? null;
  }
  return value;
}

/** `editor-settings.toml`, beside DevHub's `settings.toml`: named in what is said of it. */
export const USER_SETTINGS = "editor-settings.toml";

/**
 * The tree from its layers' files (`undefined`: the file is not there),
 * lowest first: the person's `editor-settings.toml`, the Workspace's
 * `.vscode/settings.json` (its text), its `.devhub/settings.toml`; each TOML
 * already parsed by the caller (it holds the TOML parser). What could not be
 * read is said in `problems`, and that file counts as empty. A part's
 * defaults are not here: the server puts them under (`server.ts`).
 */
export function workspaceSettings(
  layers: {
    readonly user?: { readonly [key: string]: unknown } | undefined;
    readonly vscode?: string | undefined;
    readonly devhub?: { readonly [key: string]: unknown } | undefined;
  },
  problems: string[],
): SettingsTree {
  const user =
    layers.user === undefined
      ? {}
      : settingsTree(layers.user, problems, `${USER_SETTINGS}: `);
  let vscode: SettingsTree = {};
  const text = layers.vscode;
  if (text !== undefined && text.trim() !== "") {
    try {
      const parsed = parseJsonc(text);
      if (!isTree(parsed)) throw new Error("it is not an object");
      vscode = settingsTree(parsed, problems, `${VSCODE_SETTINGS}: `);
    } catch (failure: unknown) {
      problems.push(
        `${VSCODE_SETTINGS} is not read: ${failure instanceof Error ? failure.message : String(failure)}`,
      );
    }
  }
  const devhub =
    layers.devhub === undefined
      ? {}
      : settingsTree(layers.devhub, problems, `${DEVHUB_SETTINGS}: `);
  return mergeSettings(mergeSettings(user, vscode), devhub);
}
