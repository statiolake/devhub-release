/**
 * The settings tree the language servers and extensions are answered from
 * (`docs/language-servers.md`, "The settings tree").
 *
 * **A repository's layers are read only in a folder the person trusts**
 * (`main/trust/folderTrust.ts`), whole or not at all. What a server does with a
 * key is that server's to say, and changes with its releases, so DevHub keeps
 * no list of keys a repository may not set. The one who reads the files keeps
 * the rule (`WorkspaceSettings`): what is given here is taken.
 *
 * No file is read here, so the page, the hosts and main share it.
 */

import { stringsIn } from "./record.js";
import { TRUST_IT, STARTS_ONCE_TRUSTED } from "./trust.js";
import { failureText } from "./failure.js";
import { DEVHUB_FOLDER } from "./devhubFolder.js";
import type { JsonObject, JsonValue } from "./jsonValue.js";
import { settingsPath } from "./menuPath.js";
import { checkValue } from "./schema.js";
import {
  LANGUAGE_ID,
  LANGUAGE_SECTION,
  languageKey,
  type SettingDeclaration,
} from "./settingLayers.js";
import { type Reason, Refusal } from "./refusal.js";
import {
  forWantOfTrust,
  type InRegister,
  type SettingsProblem,
  type UntrustedWords,
} from "./settingsProblems.js";
import { isTable, renderKey } from "./tomlValue.js";
import { plainJson } from "./jsonc.js";
import {
  climbsAboveRoot,
  joinPath,
  tidyPath,
  parentPath,
  wholePath,
  isAbsolutePath,
} from "./pathNames.js";

/** Nested by the parts of their keys. */
export type SettingsTree = JsonObject;

type SettingsLayerOwner = "extension" | "person" | "repository";

export interface SettingsLayer {
  readonly id: "defaults" | "person" | "vscode" | "devhub";
  /**
   * Its file as the person is told it: in DevHub's settings directory for the
   * person's, relative to the Workspace's folder for a repository's. The
   * extension's defaults have none.
   */
  readonly fileName: string | undefined;
  readonly format: "jsonc" | "toml" | undefined;
  readonly owner: SettingsLayerOwner;
  /** By `workspace.settings.set`; every other layer is only read. */
  readonly written: boolean;
}

/**
 * Lowest first (`mergeSettings`): the one statement of which files there are,
 * whose each is and which DevHub writes.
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
    fileName: `${DEVHUB_FOLDER}/editor-settings.toml`,
    format: "toml",
    owner: "repository",
    written: true,
  },
] as const satisfies readonly SettingsLayer[];

export type FileLayer = Extract<
  (typeof SETTINGS_LAYERS)[number],
  { readonly fileName: string }
>;

/** Lowest first. */
export const FILE_LAYERS: readonly FileLayer[] = SETTINGS_LAYERS.filter(
  (layer): layer is FileLayer => layer.fileName !== undefined,
);

/** Read when the Workspace is trusted. */
export const REPOSITORY_LAYERS: readonly FileLayer[] = FILE_LAYERS.filter(
  (layer) => layer.owner === "repository",
);

export function layerOfFile(fileName: string): FileLayer | undefined {
  return FILE_LAYERS.find((one) => one.fileName === fileName);
}

export function fileLayer(fileName: string): FileLayer {
  const layer = layerOfFile(fileName);
  if (layer === undefined) throw new Error(`no settings layer has ${fileName}`);
  return layer;
}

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

/** The one file DevHub's own settings are in (`configPaths.ts` says where). */
export const SETTINGS_FILE_NAME = "settings.toml";

/** Of a settings file by an earlier DevHub's name. */
export const NAMED_BEFORE: InRegister = {
  message: `前の DevHub が使っていた名前の設定ファイルです。今も使う設定があれば ${SETTINGS_FILE_NAME} に書き移して、このファイルは削除してください。`,
  note: `前の DevHub が使っていた名前の設定ファイル。今も使う設定があれば ${SETTINGS_FILE_NAME} に書き移して、このファイルは削除する。`,
};

/** In DevHub's settings directory, beside `settings.toml`. */
export const USER_SETTINGS = layerFile("person");

/**
 * A layer's file by a name it no longer has: not read, and said where it is
 * found (`configPaths.ts` says why).
 */
export const RETIRED_LAYER_FILES: Readonly<Record<string, FileLayer["id"]>> = {
  [`${DEVHUB_FOLDER}/settings.toml`]: "devhub",
};

export function retiredLayerFileText(old: string): string {
  const id = RETIRED_LAYER_FILES[old];
  if (id === undefined) throw new Error(`${old} is not a retired file name`);
  return `読み込みません。${layerFile(id)} の古い名前です。その名前に変えてください`;
}

export function settingsFilesWhere(): string {
  const where = (owner: SettingsLayerOwner): string =>
    owner === "person"
      ? "DevHub の設定ファイルの隣の"
      : "ワークスペースのフォルダの";
  return `${FILE_LAYERS.map(
    (layer) => `${where(layer.owner)} \`${layer.fileName}\``,
  ).join(
    " < ",
  )} (あとのものほど優先。DevHub が書くのは \`${WRITTEN_LAYER.fileName}\` だけ)`;
}

export function settingsFilesInOrder(): string {
  return SETTINGS_LAYERS.flatMap((layer) =>
    layer.fileName === undefined ? [] : [`\`${layer.fileName}\``],
  ).join(" < ");
}

/**
 * As VS Code writes `settings.json` (`plainJson`); throws a sentence with the
 * line when it is not.
 */
export function parseJsonc(text: string): unknown {
  const json = plainJson(text);
  try {
    return JSON.parse(json) as unknown;
  } catch (failure: unknown) {
    const message = failureText(failure);
    const position = /position (\d+)/u.exec(message);
    const line =
      position === null
        ? undefined
        : json.slice(0, Number(position[1])).split("\n").length;
    const said = `コメント付きの JSON として読めません${line === undefined ? "" : `（${String(line)} 行目）`}`;
    throw new Refusal(`${said}: ${message}`, `${said}。`);
  }
}

/**
 * As a property of its own, whatever `key` is: an assignment to `__proto__`
 * would set the prototype and lose the value.
 */
function put(
  object: Record<string, JsonValue>,
  key: string,
  value: JsonValue,
): void {
  Object.defineProperty(object, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/** A TOML date is its ISO text. */
function settingValue(value: unknown): JsonValue {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(settingValue);
  if (isTable(value)) {
    const out: Record<string, JsonValue> = {};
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

/**
 * Objects merged key by key, `over` winning every other value. The path of each
 * value replaced goes to `clashes`.
 */
export function mergeSettings(
  base: SettingsTree,
  over: SettingsTree,
  clashes: string[] = [],
  at: readonly string[] = [],
): SettingsTree {
  const out: Record<string, JsonValue> = { ...base };
  for (const [key, value] of Object.entries(over)) {
    const was = Object.hasOwn(out, key) ? out[key] : undefined;
    const path = [...at, key];
    if (isTable(was) && isTable(value))
      put(out, key, mergeSettings(was, value, clashes, path));
    else {
      if (was !== undefined) clashes.push(path.join("."));
      put(out, key, value);
    }
  }
  return out;
}

function nested(path: readonly string[], value: JsonValue): SettingsTree {
  let out: JsonValue = value;
  for (const key of [...path].reverse()) out = { [key]: out };
  return out as SettingsTree;
}

/** Said after what it was written as; undefined: it may. */
export function whyNoSetting(path: readonly string[]): string | undefined {
  if (path.includes("__proto__"))
    return "は __proto__ という部分を含みます。DevHub はこれを設定の名前として扱いません";
  return path.includes("")
    ? "には空の部分があり、どの設定も指しません"
    : undefined;
}

/** `key`: an API's name for it, its dots the path. */
export function settingAt(key: string, value: JsonValue): SettingsTree {
  return nested(key.split("."), value);
}

/**
 * A settings file's object as one tree, its keys as its format has them: in VS
 * Code's JSON a top-level dotted key is a path, in TOML a key is what TOML says
 * (`docs/language-servers.md`, "The settings tree"). What names no setting is
 * said in `problems` and left out; of a setting given twice the later is taken,
 * said too.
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
        message: `${key} は言語ごとの上書きです。DevHub は読み込みません`,
      });
      continue;
    }
    if (from.format === "toml" && key.includes(".")) {
      problems.push({
        file,
        kind: "key",
        message: `${JSON.stringify(key)} はドットを含む 1 つの TOML キーで、どの設定も指しません。使いません（階層として書くなら ${key.split(".").map(renderKey).join(".")} = … か、テーブルにしてください）`,
      });
      continue;
    }
    const path = from.format === "jsonc" ? key.split(".") : [key];
    const why = whyNoSetting(path);
    if (why !== undefined) {
      problems.push({
        file,
        kind: "key",
        message: `${JSON.stringify(key)} ${why}。使いません`,
      });
      continue;
    }
    tree = mergeSettings(tree, nested(path, settingValue(raw)), clashes);
  }
  for (const clash of clashes)
    problems.push({
      file,
      kind: "key",
      message: `${clash} が 2 回以上指定されています（ドット付きのキーとテーブルの両方）。後のほうを使います`,
    });
  return tree;
}

/** All of the tree without a `name`; `null` where there is none. */
export function settingsSection(
  tree: SettingsTree,
  name: string | undefined,
): JsonValue {
  if (name === undefined || name === "") return tree;
  let value: JsonValue = tree;
  for (const part of name.split(".")) {
    if (!isTable(value)) return null;
    value = value[part] ?? null;
  }
  return value;
}

/**
 * The settings that name a program DevHub, or a server it starts, runs
 * (`extensionHost/lsp/interpreters.ts`). A value is judged by where the
 * program is, whichever layer names it (`TreeRules.programCovered`).
 */
export const PROGRAM_SETTINGS = [
  "ruff.path",
  "ruff.interpreter",
  "python.defaultInterpreterPath",
  "python.pythonPath",
] as const;

/**
 * A path setting's value as a program is run from it (POSIX: every place a
 * server runs), so the same text gives the same path to the merge
 * (`programCovered`) and to the host (`interpreters.ts`). One that climbs above
 * `/` keeps its `..`, and is run nowhere: what may run is asked first, and
 * refuses it (`main/extensionHosts/trustGate.ts`, `whyNotRun`).
 */
export function settingPath(value: string, folder: string): string {
  const named = value.replaceAll("${workspaceFolder}", folder);
  const full = wholePath(folder, named);
  return climbsAboveRoot(full) ? full : tidyPath(full);
}

/**
 * What runs when `PROGRAM_SETTINGS`' `key` says `value`, as the host runs it
 * (`extensionHost/lsp/interpreters.ts`). A host of no Workspace has no
 * `folder`: its values name none (`inAnyFolder`).
 */
export function programTarget(
  setting: ProgramSetting,
  folder: string | undefined,
): string {
  const path = settingPath(setting.value, folder ?? "/");
  if (setting.key !== "ruff.interpreter") return path;
  return joinPath(parentPath(path), "ruff");
}

export function programValues(tree: SettingsTree, key: string): string[] {
  const value = settingsSection(tree, key);
  return stringsIn(Array.isArray(value) ? value : [value]).filter(
    (one) => one !== "",
  );
}

/** Of a `PROGRAM_SETTINGS` key. */
export interface ProgramSetting {
  readonly key: string;
  readonly value: string;
}

export function programSettingsOf(settings: SettingsTree): ProgramSetting[] {
  return PROGRAM_SETTINGS.flatMap((key) =>
    programValues(settings, key).map((value) => ({ key, value })),
  );
}

/**
 * Whether a value is the Workspace's folder's, whichever that is: asked where
 * there is no folder to look in (the person's tree, a file checked alone).
 */
export function inAnyFolder(value: string): boolean {
  return !isAbsolutePath(value) || value.includes("${workspaceFolder}");
}

export type DeclaredSetting = Pick<
  SettingDeclaration,
  "key" | "schema" | "scopes"
>;

/**
 * What the merge enforces, of the settings extensions declare and of DevHub's
 * own. Any other key is a server's or a part's to say, and is not judged.
 */
export interface TreeRules {
  readonly declared: readonly DeclaredSetting[];
  /**
   * Whether `settings.toml` declares a value at `path`, or, with its table
   * alone, whether that is one of its tables (`settingsFileHas`);
   * `docs/language-servers.md`, "The settings tree", has what becomes of one in
   * a layer.
   */
  readonly own: (path: readonly string[]) => boolean;
  /**
   * Why a `PROGRAM_SETTINGS` key's value (as written) may not run: the program
   * it names (`programTarget`) is in a folder or repository not trusted
   * (`FolderTrust.programsCovered`, which main asks before the merge);
   * `undefined` when it may. Such a value is taken from no layer, the person's
   * too. Absent: nothing is judged (a file checked alone has no folder to judge
   * it in).
   */
  readonly programCovered?: (setting: ProgramSetting) => string | undefined;
}

/** An explicit `null` counts. */
function reaches(tree: SettingsTree, path: readonly string[]): boolean {
  let value: JsonValue = tree;
  for (const part of path) {
    if (!isTable(value) || !Object.hasOwn(value, part)) return false;
    value = value[part]!;
  }
  return true;
}

/**
 * Without it when `value` is `undefined`, and a table left empty by that goes
 * too.
 */
export function placed<V>(
  table: Readonly<Record<string, V>>,
  [first = "", ...rest]: readonly string[],
  value: V | undefined,
): Record<string, V> {
  const out: Record<string, V> = { ...table };
  let inner: V | undefined = value;
  if (rest.length > 0) {
    const was = Object.hasOwn(out, first) ? out[first] : undefined;
    if (!isTable(was) && value === undefined) return out;
    const next = placed(
      isTable(was) ? (was as Record<string, V>) : {},
      rest,
      value,
    );
    inner = Object.keys(next).length === 0 ? undefined : (next as V);
  }
  if (inner === undefined) delete out[first];
  else out[first] = inner;
  return out;
}

export function withoutSetting(tree: SettingsTree, key: string): SettingsTree {
  return placed(tree, key.split("."), undefined);
}

export function programCoveredText(
  setting: ProgramSetting,
  why: string,
): string {
  return `${JSON.stringify(setting.key)} は ${JSON.stringify(setting.value)} を指していますが、${why}。リポジトリにあるプログラムが実行されてしまうため、使いません`;
}

function forWantOfTrustSaid(trust: UntrustedWords) {
  return `${forWantOfTrust(trust)}${trust.kind === "refused" ? `（${trust.refusal}）` : ""}`;
}

const READ_ONLY_WHEN =
  "フォルダにある設定ファイルを DevHub が読み書きするのは、";
const readWhenTrustedBy = (whom: string): string =>
  `${READ_ONLY_WHEN}${whom}そのフォルダを信頼しているときだけです`;
export const READ_WHEN_TRUSTED = readWhenTrustedBy("マスターが");

/** Why a repository's own settings file is neither read nor written. */
export function untrustedText(trust: UntrustedWords): Reason {
  const why = `${forWantOfTrustSaid(trust)}です。`;
  return {
    message: `${why}${READ_WHEN_TRUSTED}（${settingsPath("Trust")}）`,
    shown: `${why}${readWhenTrustedBy("")}。${TRUST_IT}信頼してください`,
  };
}

/** Why what can run a folder's code is not started there. */
export function waitsForTrustText(trust: UntrustedWords): Reason {
  const why = `${forWantOfTrustSaid(trust)}、起動していません。`;
  return {
    message: `${why}マスターが${TRUST_IT}${STARTS_ONCE_TRUSTED}`,
    shown: `${why}${TRUST_IT}${STARTS_ONCE_TRUSTED}`,
  };
}

function sectionKeys(tree: SettingsTree, keys: readonly string[]): string[] {
  const sections = tree[LANGUAGE_SECTION];
  if (!isTable(sections)) return [];
  return Object.keys(sections).flatMap((id) =>
    keys.map((key) => languageKey(id, key)),
  );
}

/**
 * A layer's `[language.<id>]` sections hold only the declared settings that
 * admit the language scope; anything else under `language` is left out and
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
    declared
      .filter((one) => one.scopes.includes("language"))
      .map((one) => one.key),
  );
  const rest: Record<string, JsonValue> = { ...tree };
  delete rest[LANGUAGE_SECTION];
  if (!isTable(sections)) {
    said(
      `${LANGUAGE_SECTION} が言語ごとのテーブル（[${LANGUAGE_SECTION}.<id>]）になっていません。使いません`,
    );
    return rest;
  }
  const out: Record<string, JsonValue> = {};
  for (const [id, section] of Object.entries(sections)) {
    if (!LANGUAGE_ID.test(id) || !isTable(section)) {
      said(
        `${LANGUAGE_SECTION}.${id} は言語のセクション（言語 ID のテーブル）ではありません。使いません`,
      );
      continue;
    }
    let kept: SettingsTree = {};
    for (const [key, value] of leaves(section, [])) {
      if (!taken.has(key)) {
        said(
          `${languageKey(id, key)} は、言語ごとに設定できる設定（拡張機能が言語スコープを宣言した設定）ではありません。使いません`,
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

/** `tree` without what is DevHub's own (`TreeRules.own`), said by table. */
function withoutOwn(
  tree: SettingsTree,
  { declared, own }: Pick<TreeRules, "declared" | "own">,
  problems: SettingsProblem[],
  { fileName: file, format }: Pick<FileLayer, "fileName" | "format">,
): SettingsTree {
  if (format !== "toml") return tree;
  const kept: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(tree)) {
    if (
      key === LANGUAGE_SECTION ||
      !own([key]) ||
      declared.some((one) => one.key.startsWith(`${key}.`))
    ) {
      put(kept, key, value);
      continue;
    }
    const misplaced: string[] = [];
    const others: string[] = [];
    const rest = pruned(value, [key], (path) => {
      const mine = own(path);
      (mine ? misplaced : others).push(path.map(renderKey).join("."));
      return !mine;
    });
    if (rest !== undefined) put(kept, key, rest);
    if (misplaced.length > 0)
      problems.push({
        file,
        kind: "key",
        message: `${misplaced.join("、")} は ${SETTINGS_FILE_NAME} に書く項目です。ここでは使いません（${SETTINGS_FILE_NAME} に移してください）`,
      });
    if (others.length > 0)
      problems.push({
        file,
        kind: "unhonoured",
        message: `${others.join("、")} は DevHub の設定ではありません。DevHub は使わず、言語サーバーと拡張機能に渡します`,
      });
  }
  return kept;
}

/** Only the values in it that `keep` takes; nothing where none is left. */
function pruned(
  value: JsonValue,
  at: readonly string[],
  keep: (path: readonly string[]) => boolean,
): JsonValue | undefined {
  if (!isTable(value)) return keep(at) ? value : undefined;
  const out: Record<string, JsonValue> = {};
  for (const [key, one] of Object.entries(value)) {
    const rest = pruned(one, [...at, key], keep);
    if (rest !== undefined) put(out, key, rest);
  }
  return Object.keys(out).length === 0 ? undefined : out;
}

function leaves(
  tree: SettingsTree,
  at: readonly string[],
): [string, JsonValue][] {
  return Object.entries(tree).flatMap(([key, value]) =>
    isTable(value)
      ? leaves(value, [...at, key])
      : [[[...at, key].join("."), value] as [string, JsonValue]],
  );
}

/**
 * The tree from its layers' files, each as its file gave it, parsed by the
 * caller, which knows what to put in for one that does not read. A program a
 * file may not name (`programCovered`) is said in `problems` and left out: this
 * is the one place that rule is kept. The extension's defaults are not here:
 * the server puts them under (`extensionHost/lsp/server.ts`).
 */
export function workspaceSettings(
  layers: {
    readonly [id in FileLayer["id"]]?:
      | { readonly [key: string]: unknown }
      | undefined;
  },
  problems: SettingsProblem[],
  rules: TreeRules,
  /** Told each program setting taken (a server started on it is stopped when it is not). */
  programsTaken?: string[],
): SettingsTree {
  let tree: SettingsTree = {};
  for (const layer of FILE_LAYERS) {
    const flat = layers[layer.id];
    if (flat === undefined) continue;
    let own = languageSections(
      withoutOwn(settingsTree(flat, problems, layer), rules, problems, layer),
      rules.declared,
      problems,
      layer.fileName,
    );
    if (rules.programCovered !== undefined)
      for (const key of PROGRAM_SETTINGS) {
        const values = programValues(own, key);
        if (values.length === 0) continue;
        let why: string | undefined;
        const covered = values.find(
          (value) =>
            (why = rules.programCovered!({ key, value })) !== undefined,
        );
        if (covered === undefined) {
          programsTaken?.push(key);
          continue;
        }
        own = withoutSetting(own, key);
        problems.push({
          file: layer.fileName,
          kind: "program",
          message: programCoveredText({ key, value: covered }, why ?? ""),
        });
      }
    for (const { key: declared, schema } of rules.declared)
      for (const key of [declared, ...sectionKeys(own, [declared])]) {
        const path = key.split(".");
        if (!reaches(own, path)) continue;
        const value = settingsSection(own, key);
        const checked = checkValue(schema, value);
        if (checked.kind === "ok") continue;
        own = withoutSetting(own, key);
        problems.push({
          file: layer.fileName,
          kind: "key",
          message: `${key}: ${checked.refusal.reason}（使いません）`,
        });
      }
    tree = mergeSettings(tree, own);
  }
  return tree;
}
