import { isOneOf } from "../oneOf.js";
import {
  dateTemplateAmbiguity,
  dateTemplateBracketsBalance,
} from "../dateTemplate.js";
import {
  defaultOf,
  type ConfigPart,
  type OwnValue,
  type TableKeys,
  type TableValues,
  type ValueRefusal,
} from "./declare.js";
import { SOURCE_KEYS } from "./sourceKeys.js";
import { documentOf, readValue, requireTable, wrongIn } from "./fileValues.js";
import { idsDiffer } from "./names.js";

type SourceType = (typeof SOURCE_KEYS.type.schema.values)[number];

/** The keys of each type of source beside `type`, in the order they are written. */
const TAKES = {
  filesystem: [
    "id",
    "path",
    "min_depth",
    "max_depth",
    "kinds",
    "include_hidden",
    "exclude_names",
  ],
  command: ["id", "command", "timeout_ms"],
  date: ["id", "path", "create_if_missing"],
} as const satisfies Record<SourceType, readonly (keyof typeof SOURCE_KEYS)[]>;

type Source<T extends SourceType> = { readonly type: T } & TableValues<{
  readonly keys: Pick<typeof SOURCE_KEYS, (typeof TAKES)[T][number]>;
}>;

export type FilesystemSource = Source<"filesystem">;
export type CommandSource = Source<"command">;

/** One folder, named by today's date (`model/dateTemplate.ts`). */
export type DateSource = Source<"date">;

export type WorkspaceSource = FilesystemSource | CommandSource | DateSource;

export type WorkspaceKind = FilesystemSource["kinds"][number];

export function deepestOf(source: FilesystemSource): number {
  return source.max_depth ?? source.min_depth;
}

function sourceRefusal(source: WorkspaceSource): ValueRefusal | undefined {
  if (source.type === "filesystem") {
    return deepestOf(source) < source.min_depth
      ? { code: "invalid_workspace_depth", at: ["max_depth"] }
      : undefined;
  }
  if (source.type !== "date") return undefined;
  if (!dateTemplateBracketsBalance(source.path))
    return { code: "invalid_date_template", at: ["path"] };
  const ambiguity = dateTemplateAmbiguity(source.path);
  return ambiguity === undefined
    ? undefined
    : {
        code: "ambiguous_date_token",
        at: ["path"],
        hint: `ソース「${source.id}」のフォルダ名「${ambiguity.segment}」には日付の ${ambiguity.token} が含まれています。文字のまま使うなら ${ambiguity.escaped} と書いてください`,
      };
}

function tableOf(type: SourceType): TableKeys {
  return {
    kind: "table",
    keys: {
      type: SOURCE_KEYS.type,
      ...Object.fromEntries(TAKES[type].map((key) => [key, SOURCE_KEYS[key]])),
    },
    rule: sourceRefusal,
  };
}

const SOURCE: OwnValue<WorkspaceSource> = {
  kind: "own",
  keysSaid: {
    kind: "table",
    keys: Object.fromEntries(
      Object.entries(SOURCE_KEYS).map(([key, one]) => {
        const types = Object.entries(TAKES)
          .filter(([, keys]) => isOneOf(keys, key))
          .map(([type]) => type);
        const every = types.length === 0 || types.length === 3;
        const note = "typeNote" in one ? one.typeNote : undefined;
        return [
          key,
          every
            ? one
            : {
                ...one,
                typeNote: `${note === undefined ? "" : `${note} `}（${types.join("、")}）`,
              },
        ];
      }),
    ),
  },
  read: (written, path) => {
    const type = readValue(
      SOURCE_KEYS.type,
      requireTable(written, path)["type"],
      [...path, "type"],
    ) as SourceType;
    return readValue(tableOf(type), written, path) as WorkspaceSource;
  },
  wrong: (source, path) => wrongIn(tableOf(source.type), source, path),
  document: (source) => documentOf(tableOf(source.type), source),
};

/**
 * `[[workspace_sources]]`: where DevHub looks for a Workspace's folder. None
 * by default, and deliberately: where somebody keeps their projects is not
 * something DevHub can work out, and a source whose root is not there is one
 * that fails, so a guess would open a new installation's first picker onto
 * errors about folders the person has never heard of. The picker starts with
 * what needs no setting (New Project, Clone Project) and says that no sources
 * have been added yet.
 */
export const WORKSPACE_SOURCES = {
  kind: "list",
  name: "workspace_sources",
  header: "[[workspace_sources]]",
  docs: "docs/window-and-pages.md#what-the-open-workspace-picker-offers",
  entry: SOURCE,
  rule: idsDiffer,
} as const satisfies ConfigPart;

/** Where a new dated source looks. */
export const DATE_PATH = "~/workspace/daily/YYYY/MMDD";

/**
 * What a source the person adds in the Settings window starts with, where that
 * is not what a file without the key means: written plainly in the new entry,
 * so the file says it. The first folders offered are the Git repositories of
 * the home folder: with the defaults they would be that folder itself and
 * every other in it. A command starts as one blank argument: a row waiting to
 * be typed into, and the shortest thing that is a command.
 */
const STARTS = {
  filesystem: {
    path: "~",
    min_depth: 1,
    max_depth: 2,
    kinds: ["git_repository"],
  },
  command: { command: [""] },
  date: { path: DATE_PATH },
} as const satisfies {
  readonly [T in SourceType]: Partial<Source<T>>;
};

/** A new source of `type`, valid in every key: one added, and one whose type was changed, are the same source. */
export function newSource(type: SourceType, id: string): WorkspaceSource {
  return {
    ...(defaultOf(tableOf(type)) as object),
    ...STARTS[type],
    type,
    id,
  } as WorkspaceSource;
}
