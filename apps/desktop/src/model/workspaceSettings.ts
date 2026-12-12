/**
 * The settings tree the language servers and extensions are answered from
 * (`docs/editor-extensions.md`, "The settings tree"), in the layers of
 * `SETTINGS_LAYERS`, lowest first. That table is the one statement of which
 * files there are, whose each is and which DevHub writes; everything else
 * names a layer through it.
 *
 * - **One tree.** VS Code writes a setting as a dotted key
 *   (`"python.analysis.typeCheckingMode": "basic"`) or nested
 *   (`"python": { "analysis": { … } }`); both are the same path here, so
 *   `workspace/configuration`'s `section` (`python.analysis`) and an
 *   extension's `get("python.analysis")` find it either way. As in VS
 *   Code, only a top-level key of its JSON is a dotted path: a key inside
 *   a value is the server's own (`"deno.suggest.imports.hosts": {
 *   "https://deno.land": true }` keeps its host whole). A TOML file's
 *   keys mean what TOML says (`python.analysis.typeCheckingMode = "basic"`
 *   and `[python.analysis]` are the path; a quoted `"python.analysis"` is
 *   one key, and said: `settingsTree`).
 * - **Merged** object by object; any other value (an array included) is
 *   replaced whole by the winning one.
 * - **Language overrides** (`"[python]": { … }`) are not read: a server is
 *   asked by section, not by language. Each is said as a problem.
 *
 * Pure: no file is read here (`main/extensionHosts/workspaceSettings.ts`
 * reads them), so the page, the hosts and main share it.
 */

import { checkValue, type Schema } from "./schema.js";
import { LANGUAGE_ID, LANGUAGE_SECTION } from "./settingLayers.js";
import type { SettingsProblem } from "./settingsProblems.js";

export type SettingValue =
  | null
  | boolean
  | number
  | string
  | readonly SettingValue[]
  | { readonly [key: string]: SettingValue };

export type SettingsTree = { readonly [key: string]: SettingValue };

/** Whose a layer is, which is what decides its place in the order. */
export type SettingsLayerOwner = "extension" | "person" | "repository";

export interface SettingsLayer {
  readonly id: "defaults" | "person" | "vscode" | "devhub";
  /**
   * Its file as the person is told it: in DevHub's settings directory
   * (beside `settings.toml`) for the person's, relative to the Workspace's
   * folder for a repository's. The extension's defaults have none: they
   * are its manifest's (`servers[].settings`).
   */
  readonly fileName: string | undefined;
  /** How its file is read: VS Code's JSON with comments, or TOML. */
  readonly format: "jsonc" | "toml" | undefined;
  readonly owner: SettingsLayerOwner;
  /** DevHub writes it (`workspace.settings.set`); every other layer is only read. */
  readonly written: boolean;
}

/**
 * The layers of the settings tree, lowest first: a later one wins a key an
 * earlier one also has (objects merged key by key, `mergeSettings`).
 */
export const SETTINGS_LAYERS = [
  {
    id: "defaults",
    fileName: undefined,
    format: undefined,
    owner: "extension",
    written: false,
  },
  {
    id: "person",
    fileName: "editor-settings.toml",
    format: "toml",
    owner: "person",
    written: false,
  },
  {
    id: "vscode",
    fileName: ".vscode/settings.json",
    format: "jsonc",
    owner: "repository",
    written: false,
  },
  {
    id: "devhub",
    fileName: ".devhub/editor-settings.toml",
    format: "toml",
    owner: "repository",
    written: true,
  },
] as const satisfies readonly SettingsLayer[];

export type FileLayer = Extract<
  (typeof SETTINGS_LAYERS)[number],
  { readonly fileName: string }
>;

/** The layers that have a file, lowest first. */
export const FILE_LAYERS: readonly FileLayer[] = SETTINGS_LAYERS.filter(
  (layer): layer is FileLayer => layer.fileName !== undefined,
);

/** The layer whose file is `fileName` (`SettingsLayer.fileName`). */
export function fileLayer(fileName: string): FileLayer {
  const layer = FILE_LAYERS.find((one) => one.fileName === fileName);
  if (layer === undefined) throw new Error(`no settings layer has ${fileName}`);
  return layer;
}

/** The one layer DevHub writes (`workspace.settings.set`). */
export const WRITTEN_LAYER: FileLayer = (() => {
  const written = FILE_LAYERS.filter((layer) => layer.written);
  if (written.length !== 1)
    throw new Error("the settings tree has one written layer");
  return written[0]!;
})();

function layerFile(id: FileLayer["id"]): string {
  const layer = SETTINGS_LAYERS.find((one) => one.id === id);
  if (layer?.fileName === undefined) throw new Error(`no settings layer ${id}`);
  return layer.fileName;
}

/** The person's file, in DevHub's settings directory beside `settings.toml`. */
export const USER_SETTINGS = layerFile("person");
/** VS Code's file, relative to the Workspace's folder. */
export const VSCODE_SETTINGS = layerFile("vscode");
/** DevHub's file of the Workspace, relative to its folder: where writes go. */
export const DEVHUB_SETTINGS = layerFile("devhub");

/**
 * A layer's file by a name it no longer has: not read, and said where it
 * is found (old name → the layer's file now), so a file left behind is not
 * quietly ignored.
 */
export const RETIRED_LAYER_FILES: Readonly<Record<string, FileLayer["id"]>> = {
  ".devhub/settings.toml": "devhub",
};

/** What is said of a layer's file found by its old name `old`. */
export function retiredLayerFileText(old: string): string {
  const id = RETIRED_LAYER_FILES[old];
  if (id === undefined) throw new Error(`${old} is not a retired file name`);
  return `not read: it is the old name of ${layerFile(id)}; rename it to that`;
}

/**
 * The tree's files in its order and where each is, for prose that tells
 * the person of it (from `SETTINGS_LAYERS`: whose each is, and which DevHub
 * writes).
 */
export function settingsFilesWhere(): string {
  const where = (owner: SettingsLayerOwner): string =>
    owner === "person"
      ? "beside DevHub's own settings file"
      : "in the Workspace's folder";
  return `${FILE_LAYERS.map(
    (layer) => `\`${layer.fileName}\` ${where(layer.owner)}`,
  ).join(
    " < ",
  )} (lowest first; DevHub writes only \`${WRITTEN_LAYER.fileName}\`)`;
}

/**
 * The tree's files in its order, for what tells the person of it:
 * `` `editor-settings.toml` < `.vscode/settings.json` < `.devhub/editor-settings.toml` ``.
 */
export function settingsFilesInOrder(): string {
  return SETTINGS_LAYERS.flatMap((layer) =>
    layer.fileName === undefined ? [] : [`\`${layer.fileName}\``],
  ).join(" < ");
}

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

/**
 * `object[key] = value` as a property of its own, whatever `key` is: an
 * assignment to `__proto__` would set the prototype and lose the value.
 */
function put(
  object: Record<string, SettingValue>,
  key: string,
  value: SettingValue,
): void {
  Object.defineProperty(object, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/** A value of a settings file as a setting: a TOML date as its ISO text. */
function settingValue(value: unknown): SettingValue {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(settingValue);
  if (isTree(value)) {
    const out: Record<string, SettingValue> = {};
    for (const [key, one] of Object.entries(value))
      put(out, key, settingValue(one));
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
    const was = Object.hasOwn(out, key) ? out[key] : undefined;
    put(
      out,
      key,
      isTree(was) && isTree(value) ? mergeSettings(was, value) : value,
    );
  }
  return out;
}

function nested(path: readonly string[], value: SettingValue): SettingsTree {
  let out: SettingValue = value;
  for (const key of [...path].reverse()) out = { [key]: out };
  return out as SettingsTree;
}

/**
 * `over` merged into `base` as `mergeSettings` does, with the path of each
 * value one of them replaced in the other in `clashes`.
 */
function mergeNoting(
  base: SettingsTree,
  over: SettingsTree,
  at: readonly string[],
  clashes: string[],
): SettingsTree {
  const out: Record<string, SettingValue> = { ...base };
  for (const [key, value] of Object.entries(over)) {
    const was = Object.hasOwn(out, key) ? out[key] : undefined;
    if (isTree(was) && isTree(value))
      put(out, key, mergeNoting(was, value, [...at, key], clashes));
    else {
      if (was !== undefined) clashes.push([...at, key].join("."));
      put(out, key, value);
    }
  }
  return out;
}

/** The tree that holds `value` at the dotted setting `key` (an API's name for it). */
export function settingAt(key: string, value: SettingValue): SettingsTree {
  return nested(key.split("."), value);
}

/**
 * A settings file's object as one tree, as `from`'s format reads it
 * (`SettingsLayer.format`). In VS Code's JSON a top-level dotted key is a
 * path, as VS Code reads it (`"a.b": 1` is `a: { b: 1 }`); a key inside a
 * value is kept whole. In TOML a key is what TOML says: `a.b = 1` and
 * `[a] b = 1` are already the path, and a quoted `"a.b"` is one key with a
 * dot in it, which names no setting at the top level. Said in `problems`,
 * as `from`'s, and left out: a language override (`[python]`; in VS Code's
 * file only something DevHub does not read, in a TOML file a key it does
 * not take), a key that names no setting (an empty part, `a..b` or `""`;
 * a quoted dotted key in TOML), and one with a part `__proto__`. A
 * setting VS Code's file gives twice (`"a.b"` and `"a": { "b" }`) is said
 * too; the later of the two is the one taken.
 */
export function settingsTree(
  flat: { readonly [key: string]: unknown },
  problems: SettingsProblem[],
  from: Pick<FileLayer, "fileName" | "format">,
): SettingsTree {
  const file = from.fileName;
  let tree: SettingsTree = {};
  const clashes: string[] = [];
  for (const [key, raw] of Object.entries(flat)) {
    if (/^\[.*\]$/u.test(key)) {
      problems.push({
        file,
        kind: from.format === "jsonc" ? "unhonoured" : "key",
        message: `${key} is a language override, which DevHub does not read`,
      });
      continue;
    }
    if (from.format === "toml" && key.includes(".")) {
      const parts = key.split(".");
      problems.push({
        file,
        kind: "key",
        message: `${JSON.stringify(key)} is one TOML key with a dot in it, which names no setting; it is left out (as a path it is ${parts.every((part) => /^[A-Za-z0-9_-]+$/u.test(part)) ? parts.join(".") : parts.map((part) => JSON.stringify(part)).join(".")} = …, or a table)`,
      });
      continue;
    }
    const path = from.format === "jsonc" ? key.split(".") : [key];
    if (path.some((part) => part === "" || part === "__proto__")) {
      problems.push({
        file,
        kind: "key",
        message: path.includes("__proto__")
          ? `${JSON.stringify(key)} has a part __proto__, which DevHub does not take as a setting's name; it is left out`
          : `${JSON.stringify(key)} has an empty part, so it names no setting; it is left out`,
      });
      continue;
    }
    tree = mergeNoting(tree, nested(path, settingValue(raw)), [], clashes);
  }
  for (const clash of clashes)
    problems.push({
      file,
      kind: "key",
      message: `${clash} is given more than once (a dotted key and a table both reach it); the later one is taken`,
    });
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

/**
 * The settings that name a program DevHub, or a server it starts, runs
 * (`extensionHost/lsp/interpreters.ts`): a repository that sets one makes
 * that program run when a file of it is opened. They are person-only
 * (`PersonOnly`).
 */
export const PROGRAM_SETTINGS = [
  "ruff.path",
  "ruff.interpreter",
  "python.defaultInterpreterPath",
  "python.pythonPath",
] as const;

/**
 * A path setting's value as a program is run from it (POSIX: every place a
 * server runs): `${workspaceFolder}` and a relative path are `folder`'s,
 * and `.`/`..` are folded, so the same text gives the same path to the
 * merge (`programCovered`) and to the host (`interpreters.ts`).
 */
export function settingPath(value: string, folder: string): string {
  const expanded = value.replaceAll("${workspaceFolder}", folder);
  const joined = expanded.startsWith("/") ? expanded : `${folder}/${expanded}`;
  const parts: string[] = [];
  for (const part of joined.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return `/${parts.join("/")}`;
}

/**
 * What runs when `PROGRAM_SETTINGS`' `key` says `value`, as the host runs
 * it (`extensionHost/lsp/interpreters.ts`): `ruff.path` the program;
 * `ruff.interpreter` the `ruff` beside that interpreter; the Python ones
 * the interpreter, which Pyright runs.
 */
export function programTarget(
  key: string,
  value: string,
  folder: string,
): string {
  const path = settingPath(value, folder);
  if (key !== "ruff.interpreter") return path;
  return `${path.slice(0, path.lastIndexOf("/")) || ""}/ruff`;
}

/** `path` is `folder` or under it (both as `settingPath` gives them). */
export function pathUnder(path: string, folder: string): boolean {
  const base = folder.endsWith("/") ? folder.slice(0, -1) : folder;
  return path === base || path.startsWith(`${base}/`);
}

/** The text values `PROGRAM_SETTINGS`' key `key` has in `tree` (a list's, or one). */
export function programValues(tree: SettingsTree, key: string): string[] {
  const value = settingsSection(tree, key);
  const all = Array.isArray(value) ? value : [value];
  return all.filter(
    (one): one is string => typeof one === "string" && one !== "",
  );
}

/**
 * With no folder to look in (the person's tree, a file checked alone): a
 * value that is the Workspace's folder whichever it is — relative, or
 * `${workspaceFolder}`.
 */
export function inAnyFolder(value: string): boolean {
  return !value.startsWith("/") || value.includes("${workspaceFolder}");
}

/** A setting an extension declares, by its key in the tree, and the type its value must be. */
export interface DeclaredSetting {
  readonly key: string;
  /** Its type in the one schema language (`model/schema.ts`). */
  readonly schema: Schema;
  /**
   * It admits the language scope: a file's `[language.<id>]` section may
   * hold it (`model/settingLayers.ts`).
   */
  readonly language?: boolean;
}

/**
 * What the merge enforces, the one place it is kept:
 *
 * - `personOnly`: the keys only the person's layer may set, and the
 *   Workspace's own files too when its folder is `trusted`
 *   (`main/agent/folderTrust.ts`: the person said so for its repository or
 *   a folder above it). A key is a dotted path; one set under it (in a
 *   table, or a value that holds it) counts as it. `PROGRAM_SETTINGS`, an
 *   extension's `person` settings and its servers' `personOnly`.
 * - `declared`: the extensions' settings, each a value of its type in
 *   every layer.
 */
export interface TreeRules {
  readonly personOnly: readonly string[];
  readonly declared: readonly DeclaredSetting[];
  /** `unknown`: whether it is could not be told (why), which counts as not. */
  readonly trusted: boolean | { readonly unknown: string };
  /**
   * Why a `PROGRAM_SETTINGS` key's value (as written) may not run: the
   * program it names (`programTarget`) is in a folder or repository not
   * trusted (`FolderTrust.programsCovered`, which main asks before the
   * merge); `undefined` when it may. Such a value is taken from no layer,
   * the person's too. Absent: nothing is judged (a file checked alone has
   * no folder to judge it in).
   */
  readonly programCovered?: (key: string, value: string) => string | undefined;
}

/** `path` is given in `tree`, as a value or a table (an explicit `null` too). */
function reaches(tree: SettingsTree, path: readonly string[]): boolean {
  let value: SettingValue = tree;
  for (const part of path) {
    if (!isTree(value) || !Object.hasOwn(value, part)) return false;
    value = value[part]!;
  }
  return true;
}

/** `tree` without `path`; a table left empty by it goes too. */
function without(tree: SettingsTree, path: readonly string[]): SettingsTree {
  const [first = "", ...rest] = path;
  const out: Record<string, SettingValue> = { ...tree };
  const inner = out[first];
  if (rest.length === 0 || !isTree(inner)) delete out[first];
  else {
    const left = without(inner, rest);
    if (Object.keys(left).length === 0) delete out[first];
    else out[first] = left;
  }
  return out;
}

/** `tree` without the dotted `key` (a table left empty by it goes too). */
export function withoutSetting(tree: SettingsTree, key: string): SettingsTree {
  return without(tree, key.split("."));
}

/** The person-only keys `tree` (a layer's, or a value about to be written) sets. */
export function personOnlyIn(
  tree: SettingsTree,
  keys: readonly string[],
): string[] {
  return keys.filter((key) => reaches(tree, key.split(".")));
}

/** Why `key`, naming `value`, a program that may not run (`programCovered`), was not taken. */
export function programCoveredText(
  key: string,
  value: string,
  why: string,
): string {
  return `${JSON.stringify(key)} names ${JSON.stringify(value)}, and ${why}, so a program a repository holds would run; it is left out`;
}

/** Why the person-only `key` was not taken from, or written to, a repository's file. */
export function personOnlyText(
  key: string,
  trusted: TreeRules["trusted"] = false,
): string {
  const why =
    typeof trusted === "object"
      ? `whether this Workspace's folder is trusted could not be told (${trusted.unknown})`
      : "this Workspace's folder is not trusted";
  return `${JSON.stringify(key)} is set only in ${USER_SETTINGS}, or in a Workspace's own files when its folder is trusted (Settings ▸ Trust), since with it a repository chooses what runs or where it connects; ${why}, so it is left out`;
}

/** `keys` as each language section of `tree` would hold them: `language.<id>.<key>`. */
function sectionKeys(tree: SettingsTree, keys: readonly string[]): string[] {
  const sections = tree[LANGUAGE_SECTION];
  if (!isTree(sections)) return [];
  return Object.keys(sections).flatMap((id) =>
    keys.map((key) => `${LANGUAGE_SECTION}.${id}.${key}`),
  );
}

/**
 * A layer's `[language.<id>]` sections as DevHub takes them: each holds
 * only the declared settings that admit the language scope, by their
 * keys; anything else under `language` (a value that is no table, an id
 * that is not one, a key that names no such setting) is left out and
 * said. The section is DevHub's: no server's setting is read there.
 */
function languageSections(
  tree: SettingsTree,
  declared: readonly DeclaredSetting[],
  problems: SettingsProblem[],
  file: string,
): SettingsTree {
  const sections = tree[LANGUAGE_SECTION];
  if (sections === undefined) return tree;
  const said = (message: string) => {
    problems.push({ file, kind: "key", message });
  };
  const taken = new Set(
    declared.filter((one) => one.language === true).map((one) => one.key),
  );
  const rest: Record<string, SettingValue> = { ...tree };
  delete rest[LANGUAGE_SECTION];
  if (!isTree(sections)) {
    said(
      `${LANGUAGE_SECTION} is not a table of languages ([${LANGUAGE_SECTION}.<id>]); it is left out`,
    );
    return rest;
  }
  const out: Record<string, SettingValue> = {};
  for (const [id, section] of Object.entries(sections)) {
    if (!LANGUAGE_ID.test(id) || !isTree(section)) {
      said(
        `${LANGUAGE_SECTION}.${id} is not a language's section (a language id, then a table); it is left out`,
      );
      continue;
    }
    let kept: SettingsTree = {};
    for (const [key, value] of leaves(section, [])) {
      if (!taken.has(key)) {
        said(
          `${LANGUAGE_SECTION}.${id}.${key} names no setting that takes a language (an extension's setting declaring the language scope); it is left out`,
        );
        continue;
      }
      kept = mergeSettings(kept, settingAt(key, value));
    }
    if (Object.keys(kept).length > 0) out[id] = kept;
  }
  return Object.keys(out).length === 0
    ? rest
    : { ...rest, [LANGUAGE_SECTION]: out };
}

/** Each leaf of `tree` by its dotted key (a table is walked, any other value is a leaf). */
function leaves(
  tree: SettingsTree,
  at: readonly string[],
): [string, SettingValue][] {
  return Object.entries(tree).flatMap(([key, value]) =>
    isTree(value)
      ? leaves(value, [...at, key])
      : [[[...at, key].join("."), value] as [string, SettingValue]],
  );
}

/**
 * The tree from its layers' files, each as its file gave it (parsed by the
 * caller, which holds the TOML parser and knows what to put in for one
 * that does not read; `undefined`: nothing), in `SETTINGS_LAYERS`' order.
 * What a file gives that names no setting is said in `problems`, and so is
 * a person-only key a repository's file sets when its folder is not
 * trusted (`personOnly`), which is left out: this is the one place that
 * rule is kept. The extension's defaults are not here: the server puts
 * them under (`server.ts`).
 */
export function workspaceSettings(
  layers: {
    readonly [id in FileLayer["id"]]?:
      | { readonly [key: string]: unknown }
      | undefined;
  },
  problems: SettingsProblem[],
  rules: TreeRules,
  /** Told each key taken only because the folder is trusted (a server started on it is stopped when it is not). */
  takenByTrust?: string[],
): SettingsTree {
  let tree: SettingsTree = {};
  for (const layer of FILE_LAYERS) {
    const flat = layers[layer.id];
    if (flat === undefined) continue;
    let own = languageSections(
      settingsTree(flat, problems, layer),
      rules.declared,
      problems,
      layer.fileName,
    );
    // A person-only setting's value for a language is as much the person's.
    const personOnly = [
      ...rules.personOnly,
      ...sectionKeys(own, rules.personOnly),
    ];
    if (layer.owner === "repository")
      for (const key of personOnlyIn(own, personOnly)) {
        if (rules.trusted === true) {
          takenByTrust?.push(key);
          continue;
        }
        own = without(own, key.split("."));
        problems.push({
          file: layer.fileName,
          kind: "key",
          message: personOnlyText(key, rules.trusted),
        });
      }
    if (rules.programCovered !== undefined)
      for (const key of PROGRAM_SETTINGS) {
        const values = programValues(own, key);
        if (values.length === 0) continue;
        let why: string | undefined;
        const covered = values.find(
          (value) => (why = rules.programCovered!(key, value)) !== undefined,
        );
        if (covered === undefined) {
          // A server started on it is started again once it is not taken.
          takenByTrust?.push(key);
          continue;
        }
        own = without(own, key.split("."));
        problems.push({
          file: layer.fileName,
          kind: "program",
          message: programCoveredText(key, covered, why ?? ""),
        });
      }
    for (const { key: declared, schema } of rules.declared)
      for (const key of [declared, ...sectionKeys(own, [declared])]) {
        const path = key.split(".");
        if (!reaches(own, path)) continue;
        const value = settingsSection(own, key);
        const checked = checkValue(schema, value);
        if (!("error" in checked)) continue;
        own = without(own, path);
        problems.push({
          file: layer.fileName,
          kind: "key",
          message: `${key}: ${checked.error}; it is left out`,
        });
      }
    tree = mergeSettings(tree, own);
  }
  return tree;
}
