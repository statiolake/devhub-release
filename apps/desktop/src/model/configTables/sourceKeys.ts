/**
 * The keys of a workspace source, and the rules over them that are said in
 * words. Apart from how a source is read (`workspaceSources.ts`): a refusal's
 * words are made from here (`diagnosticReason.ts`), and what reads the file
 * throws them.
 */

import { isArgument } from "../agentProfile.js";
import { isHomeOrAbsolutePath } from "../homePath.js";
import { setting, type TableKeys } from "./declare.js";
import { ID_NOTE, idRefusal } from "./names.js";

/** Whether `name` is a folder's name alone, which a source can leave out: no path, no pattern. */
export function isExcludeName(name: string): boolean {
  return name.length > 0 && !/[\0/\\*?[\]{}]/u.test(name);
}

/** Every key a source may have, whatever its type. */
export const SOURCE_KEYS = {
  type: setting(
    { type: "enum", values: ["filesystem", "command", "date"] },
    {
      required: true,
      means: "ワークスペースの選択肢のフォルダをどこから取るか。",
      example: "filesystem",
      row: {
        label: "種類",
        name: "ワークスペースのソースの種類",
        values: { filesystem: "フォルダ", date: "日付", command: "コマンド" },
      },
    },
  ),
  id: setting(
    { type: "string" },
    {
      required: true,
      rule: idRefusal,
      typeNote: ID_NOTE,
      means: "ソースの id。",
      example: "src",
      row: {
        label: "識別子",
        name: "ワークスペースのソースの識別子",
        mono: true,
      },
    },
  ),
  path: setting(
    { type: "string" },
    {
      required: true,
      rule: (value) =>
        isHomeOrAbsolutePath(value)
          ? undefined
          : { code: "invalid_workspace_path" },
      means: "filesystem: 探すフォルダ。date: 日付の印入りのパス。",
      example: "~/src",
      machine: true,
      row: {
        label: "フォルダ",
        name: "ワークスペースのルートのパス",
        placeholder: "~/dev",
        mono: true,
      },
    },
  ),
  min_depth: setting(
    { type: "number" },
    {
      default: 0,
      means: "並べる最も浅い階層。",
      example: 1,
      row: { label: "深さ", name: "最小の深さ" },
    },
  ),
  max_depth: setting(
    { type: "number" },
    {
      means: "探す最も深い階層。",
      example: 3,
      row: { label: "深さ", name: "最大の深さ" },
    },
  ),
  kinds: setting(
    {
      type: "list",
      of: {
        type: "enum",
        values: ["directory", "git_repository", "git_worktree"],
      },
    },
    {
      default: ["directory"],
      refused: "invalid_workspace_kind",
      // Folders, or git checkouts: one or the other, and something.
      rule: (kinds) =>
        kinds.length === 0 ||
        (kinds.includes("directory") &&
          kinds.some((kind) => kind !== "directory"))
          ? { code: "invalid_workspace_kind" }
          : undefined,
      means: "並べるもの。",
      example: ["git_repository", "git_worktree"],
      row: { label: "一致条件", name: "一致させる対象" },
    },
  ),
  include_hidden: setting(
    { type: "boolean" },
    {
      default: false,
      means: "ドットで始まるフォルダにも入る。",
      example: true,
      row: { label: "隠しフォルダ" },
    },
  ),
  exclude_names: setting(
    { type: "list", of: { type: "string" } },
    {
      default: [".git", "node_modules", "target", "dist", "build", ".cache"],
      rule: (names) => {
        const at = names.findIndex((name) => !isExcludeName(name));
        return at === -1 ? undefined : { code: "invalid_exclusion", at: [at] };
      },
      means: "入らないフォルダの名前。",
      example: ["node_modules", "target"],
      row: {
        label: "除外する名前",
        add: "名前を追加",
        placeholder: "node_modules",
      },
    },
  ),
  create_if_missing: setting(
    { type: "boolean" },
    {
      default: true,
      example: false,
      row: {
        label: "存在する前から候補に出す",
        help: "オン: まだない今日のフォルダも候補に出し、選ぶと作る。",
      },
    },
  ),
  command: setting(
    { type: "list", of: { type: "string" } },
    {
      required: true,
      rule: (command) =>
        command.length === 0 || !command.every(isArgument)
          ? { code: "invalid_command" }
          : undefined,
      means: "1 行に 1 つフォルダを出すプログラム。",
      example: ["ghq", "list", "-p"],
      machine: true,
      row: { label: "引数", add: "引数を追加", placeholder: "ghq" },
    },
  ),
  timeout_ms: setting(
    { type: "number", minimum: 100, maximum: 30000 },
    {
      default: 2000,
      refused: "invalid_timeout",
      means: "動いてよい時間。",
      example: 5000,
      row: {
        label: "タイムアウト",
        name: "コマンドのタイムアウト",
        unit: "ミリ秒",
      },
    },
  ),
} as const satisfies TableKeys["keys"];

/** The levels under its folder a filesystem source looks at. */
export const DEPTHS = { least: 0, most: 16 } as const;

/** The deepest level a filesystem source looks at: its shallowest, where it says none. */
export function deepestOf(source: {
  readonly min_depth: number;
  readonly max_depth?: number;
}): number {
  return source.max_depth ?? source.min_depth;
}

export const WORKSPACE_DEPTH_RULE = `最大の深さは最小の深さ以上、${String(DEPTHS.most)} 以下にしてください。`;

export const WORKSPACE_TIMEOUT_RULE = `タイムアウトは ${String(SOURCE_KEYS.timeout_ms.schema.minimum)} から ${String(SOURCE_KEYS.timeout_ms.schema.maximum)} ミリ秒の間です。`;
