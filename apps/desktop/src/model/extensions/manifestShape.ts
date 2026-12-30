/**
 * An extension's manifest, each field of it once. Its types (`manifest.ts`) and
 * its reading (`manifestCheck.ts`) derive from this; the rules between fields
 * are `manifestCheck.ts`'s, and what a field is for, at length, is in
 * `docs/extensions.md` ("What an extension is").
 */

import { isOneOf } from "../oneOf.js";
import {
  type Capability,
  type PartRole,
} from "../../../../../packages/extension-api/devhub.js";
import { checkValue, type Schema } from "../schema.js";
import { joined } from "../japaneseSpacing.js";
import {
  LANGUAGE_ID,
  type SettingDeclaration,
  type SettingScope,
  BUFFER_SCOPES,
  type SettingValue,
} from "../settingLayers.js";
import { EXTENSION_API_VERSION } from "./apiMembers.js";
import { capabilityOf } from "./capabilities.js";
import {
  type DeclaredActivationEvent,
  EXTENSION_DIRECTORY,
  FILE_TREE_PATH_IS,
  GIT_DIRECTORIES,
  languageOf,
  PART_ROLES,
  RESERVED_TASK_KEYS,
  SERVER_OPTION_VARIABLES,
  TASK_HAS,
  WORKSPACE_FOLDER,
  PAGE_OPENS,
} from "./manifest.js";
import {
  byName,
  flag,
  gone,
  json,
  listOf,
  made,
  mark,
  oneOf,
  optional,
  or,
  record,
  retired,
  text,
  textLike,
  textOf,
  texts,
  where,
  type Shape,
  type ShapeOf,
  mustBe,
} from "./shape.js";
import { SETTINGS_SECTION_NAMES } from "../settingsSections.js";
import {
  isAbsoluteOrBelowHome,
  ABSOLUTE_OR_BELOW_HOME_WORDS,
} from "../homePath.js";
import { goesUp, isAbsolutePath } from "../pathNames.js";
import { isWithin, staysInside } from "../pathWithin.js";

const NO_LONGER_WRITTEN = "マニフェストにはもう書けません。";

// ---- words and paths ---------------------------------------------------------

const ID = /^[A-Za-z][A-Za-z0-9._-]*$/u;

const VARIABLE = /\$\{[^}]*\}/gu;

/** Refused naming `taken`. */
function otherVariable(
  text: string,
  taken: readonly string[],
): string | undefined {
  const other = text.match(VARIABLE)?.find((one) => !taken.includes(one));
  return other === undefined
    ? undefined
    : `${other} は使えません。使えるのは ${taken.join(" と ")} です`;
}

/** `main` and every packaged path: relative, inside the extension's directory. */
const packagePath = text((path) =>
  staysInside(path)
    ? undefined
    : "拡張機能の中のパスにしてください（`..` と `\\` は使えません）",
);

/** Why `path` is no path in the part's place. */
function partPath(path: string): string | undefined {
  if (path.includes(GIT_DIRECTORIES))
    return `${GIT_DIRECTORIES} は node.fs.read の 1 項目全体としてだけ使えます`;
  const taken = [WORKSPACE_FOLDER, EXTENSION_DIRECTORY];
  const other = otherVariable(path, taken);
  if (other !== undefined) return other;
  return isAbsolutePath(path) || taken.some((start) => isWithin(path, start))
    ? undefined
    : `絶対パスにするか、${taken.join(" か ")} で始めてください`;
}

const macPath = (path: string): string | undefined =>
  !path.includes("${") && isAbsoluteOrBelowHome(path)
    ? undefined
    : `このマシンのパス（${ABSOLUTE_OR_BELOW_HOME_WORDS}）にしてください`;

const fsLists = (
  read: (path: string) => string | undefined,
  write: (path: string) => string | undefined,
) =>
  or(
    record({
      read: or(texts(text(read)), []),
      write: or(texts(text(write)), []),
    }),
    { read: [], write: [] },
  );

// ---- a part ------------------------------------------------------------------

/**
 * The seat belt of a `machine` or `toolchain` part's Node process
 * (`docs/extensions.md`): `${git}` is the repository's git directories, found
 * by the host when it starts the part (`flags.ts`, `gitReadPaths`).
 */
export const nodeFlags = record({
  fs: fsLists(
    (path) => (path === GIT_DIRECTORIES ? undefined : partPath(path)),
    partPath,
  ),
  /**
   * Programs it runs, by a name or by a path of its place. Shown, not
   * enforced.
   */
  exec: or(
    texts(text((one) => (/[/$]/u.test(one) ? partPath(one) : undefined))),
    [],
  ),
  worker: or(flag, false),
  /** Shown, not enforced. */
  net: or(flag, false),
});

const ORIGIN = /^https?:\/\/[A-Za-z0-9.-]+(?::\d+)?$/u;

/** What a part may reach on this Mac through `host.*`. */
const hostDeclarations = record({
  fs: fsLists(macPath, macPath),
  exec: or(
    texts(text((one) => (one.includes("/") ? macPath(one) : undefined))),
    [],
  ),
  net: or(
    texts(textLike(ORIGIN, "https://api.github.com のようなオリジン")),
    [],
  ),
});

/**
 * A server's options: JSON whose strings may name only
 * `SERVER_OPTION_VARIABLES`.
 */
const serverOptions = or(
  json((one) => otherVariable(one, SERVER_OPTION_VARIABLES)),
  {},
);

export const server = record({
  id: textLike(ID, "id（英字で始まり、英字・数字・`.`・`_`・`-` が続くもの）"),
  /**
   * The argv; with `package`, its first word names one of the package's bins
   * (or it is empty when the package has one), as the settings' do.
   */
  command: or(
    texts(
      // A word in the extension's directory is DevHub's own
      // (`extensionWords`): one that climbs out of it is not.
      text((word) =>
        word.startsWith(EXTENSION_DIRECTORY) && goesUp(word)
          ? `${EXTENSION_DIRECTORY} に \`..\` を付けています。拡張機能のフォルダの外に出るおそれがあります`
          : undefined,
      ),
    ),
    [],
  ),
  languages: where(texts(text()), (languages) =>
    languages.length === 0 ? "言語を 1 つ以上指定してください" : undefined,
  ),
  /**
   * A mason-registry package DevHub installs and delivers for it (decision
   * 23), as a settings server's `package`; a `machine` or `toolchain`
   * part's server only.
   */
  package: optional(text()),
  /** Absent, the lock's, else the registry's. */
  version: optional(text()),
  /** The section of the Workspace's settings it takes as `initializationOptions`; `""` all of them. */
  initOptionsSection: optional<string>({
    kind: "shape",
    read(value, path, found) {
      if (typeof value === "string") return value;
      found.refuse(path, "文字列にしてください");
      return undefined;
    },
  }),
  /**
   * `initialize`'s `initializationOptions`' defaults (`docs/extensions.md`).
   */
  initializationOptions: serverOptions,
  /** Its defaults, as `[editor.language_servers.*] settings` is. */
  settings: serverOptions,
  /** What a repository's settings might not set, before they were read only in a trusted folder (`docs/decisions/settings.md`, 17). */
  personOnly: retired,
  /**
   * A boolean setting of this extension's, by its name there:
   * `docs/language-servers.md`, "Serving per document".
   */
  enabledBy: optional(text()),
  /**
   * One of this extension's `command.palette` ids: the server's word in
   * the Editor's status bar runs it when clicked (Copilot's opens its
   * dashboard). Without one the word is not a button.
   */
  statusCommand: optional(text()),
  /**
   * Its page in a card hung over the word instead (`docs/design-language.md`,
   * "Status bar").
   */
  statusPage: optional(mark),
});

export const part = (role: PartRole) =>
  record({
    /** The bundled file, relative to the extension's directory. */
    main: packagePath,
    capabilities: or(texts<Capability>(capabilityOf(role)), []),
    /** `machine` and `toolchain` parts only. */
    node: optional(
      nodeFlags,
      role === "ui"
        ? "ui パートは Node を持たない Worker のため、node は書けません"
        : undefined,
    ),
    host: optional(hostDeclarations),
    servers: or(listOf("サーバー", server), []),
  });

const roles = record({
  ui: optional(part("ui")),
  machine: optional(part("machine")),
  toolchain: optional(part("toolchain")),
} satisfies Record<PartRole, unknown>);

const parts: Shape<ShapeOf<typeof roles>> = {
  kind: "shape",
  read(value, path, found) {
    const read = roles.read(value, path, found);
    if (read !== undefined && Object.keys(value as object).length === 0)
      found.refuse(path, "パートを 1 つ以上書いてください");
    return read;
  },
};

// ---- the page and the commands -----------------------------------------------

/**
 * What the person decides now, a manifest no longer: whether a page or a
 * palette entry is shown (`when`, and the file kinds it named). Refused,
 * naming the fix.
 */
const NO_WHEN = gone(
  `${NO_LONGER_WRITTEN}ページは人が開いたときに表示され（show_page:<owner/repo>、専用のペーン）、パレットの項目は拡張機能が動く場所ならどこでも並びます。削除してください`,
);

export const page = record({
  title: text(),
  icon: optional(text()),
  when: NO_WHEN,
  // Neither is a page's place the manifest's.
  placement: gone(`${NO_LONGER_WRITTEN}${PAGE_OPENS}削除してください`),
});

/** Its id is a subcommand of its own. */
const entry = { id: textLike(ID, "サブコマンドの id"), title: text() };

export const paletteEntry = record({ ...entry, when: NO_WHEN });

export const taskEntry = record({
  ...entry,
  /** One lower-case letter or digit, pressed in the task's action area. */
  key: optional(
    where(textLike(/^[a-z0-9]$/u, "英小文字か数字 1 文字"), (key) =>
      RESERVED_TASK_KEYS.includes(key)
        ? `${key} はタスクの操作欄が使うキーです`
        : undefined,
    ),
  ),
  when: optional(record({ taskHas: oneOf(TASK_HAS) })),
});

export const fileTreeEntry = record({
  ...entry,
  when: optional(record({ pathIs: oneOf(FILE_TREE_PATH_IS) })),
});

const roleWords = joined(PART_ROLES.join("、"), "のどれか");

export const command = record({
  /** Named as a Vim user command is. */
  ex: optional(
    textLike(
      /^[A-Z][A-Za-z0-9]*$/u,
      "ex コマンドの名前（英大文字で始まり、英字と数字が続くもの）",
    ),
  ),
  /** Absent, the `ui` part, else the first. */
  part: optional(oneOf(PART_ROLES, roleWords)),
  palette: or(listOf("{ id, title }", paletteEntry), []),
  /**
   * In a task's action area (the Orchestrator's popover) and the command line,
   * run with the task's context (`TaskCommandContext`).
   */
  task: or(listOf("{ id, title, key?, when? }", taskEntry), []),
  /**
   * Of the file tree's right-click menu, run with the paths it was opened on
   * (`FileTreeCommandContext`).
   */
  fileTree: or(listOf("{ id, title, when? }", fileTreeEntry), []),
});

// ---- when it starts, its secrets, its settings -------------------------------

const EVENTS = "startup、language:<id>";

const activationEvent = textOf<DeclaredActivationEvent>(
  (event): event is DeclaredActivationEvent => {
    const language = languageOf(event);
    return language === undefined
      ? event === "startup"
      : LANGUAGE_ID.test(language);
  },
  (event) =>
    event === "page" || event === "command"
      ? `"${event}" は書かなくても含まれます。どの拡張機能もページが開かれたときやコマンドが実行されたときに起動します。削除してください（activation に書くのは、それより早く起動させるもの: ${EVENTS}）`
      : `"${event}" は activation のイベントではありません（使えるもの: ${EVENTS}）`,
);

export const NO_SUCH_PART = "拡張機能のパートのどれかを指定してください";

export const secret = record({
  slot: textLike(ID, "スロット名"),
  description: text(),
  part: textOf<PartRole>(
    (role): role is PartRole => isOneOf(PART_ROLES, role),
    () => NO_SUCH_PART,
  ),
});

const SETTING_TYPES = {
  string: { type: "string" },
  integer: { type: "number", integer: true },
  number: { type: "number" },
  boolean: { type: "boolean" },
} as const satisfies Record<string, Partial<Schema>>;

type SettingType = keyof typeof SETTING_TYPES;

const TYPE_NAMES = Object.keys(SETTING_TYPES) as readonly SettingType[];

/** Widest first; no `window`: an extension has none of its own. */
const EXTENSION_SCOPES: readonly SettingScope[] = BUFFER_SCOPES;

const scopes = made(
  where(texts(text()), (names) => {
    const other = names.find((name) => !isOneOf(EXTENSION_SCOPES, name));
    if (other !== undefined)
      return `${JSON.stringify(other)} は範囲ではありません（使える範囲: ${EXTENSION_SCOPES.join(", ")}）`;
    return names.includes("global")
      ? undefined
      : "global を含めてください。どの設定も設定ファイルに値を持ちます";
  }),
  (names) => EXTENSION_SCOPES.filter((one) => names.includes(one)),
);

export const setting: Shape<Omit<SettingDeclaration, "key">> = made(
  record({
    type: oneOf(TYPE_NAMES, `${TYPE_NAMES.join("、")} のどれか`),
    default: {
      // Of the setting's type, which is looked at below.
      kind: "shape",
      read: (value: unknown) => ({ value }),
    } satisfies Shape<{ value: unknown }>,
    description: text(),
    scopes: or<readonly SettingScope[]>(scopes, ["global"]),
    /** As a server's `personOnly`. */
    scope: retired,
  }),
  ({ type, default: given, description, scopes }, path, found) => {
    if (type === undefined || description === undefined) return undefined;
    const schema: Schema = SETTING_TYPES[type];
    const checked = checkValue(schema, given?.value);
    if (checked.kind === "refused") {
      found.refuse(path.at("default"), mustBe(type));
      return undefined;
    }
    if (scopes === undefined) return undefined;
    return {
      scopes,
      schema,
      default: given?.value as SettingValue,
      description,
    };
  },
);

// ---- the whole ---------------------------------------------------------------

/** An extension written for API `api`, as the person is told it. */
export function otherApiSentence(subject: string, api: number): string {
  const own = String(EXTENSION_API_VERSION);
  return joined(
    subject,
    `は拡張 API ${String(api)} 向けです。この DevHub は API ${own} です。`,
    api < EXTENSION_API_VERSION
      ? `設定の「${SETTINGS_SECTION_NAMES.Extensions}」で API ${own} 向けの版に上げてください。その版がまだ出ていなければ、出るまでこの拡張機能は動きません。`
      : "DevHub を更新してください。",
  );
}

const apiVersion: Shape<typeof EXTENSION_API_VERSION> = {
  kind: "shape",
  read(value, path, found) {
    if (value === EXTENSION_API_VERSION) return EXTENSION_API_VERSION;
    if (typeof value === "number")
      found.refuse(path, otherApiSentence("この拡張機能", value), value);
    else
      found.refuse(
        path,
        `拡張 API の番号にしてください。この DevHub の API は ${String(EXTENSION_API_VERSION)} です`,
      );
    return undefined;
  },
};

export const manifest = record({
  files: NO_WHEN,
  /** Its name in the command line's info and log rows: lower case, digits and `-`. */
  name: textLike(/^[a-z][a-z0-9-]*$/u, "英小文字・数字・`-`（先頭は英字）"),
  apiVersion,
  title: text(),
  version: textLike(
    /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u,
    "1.2.0 のようなバージョン",
  ),
  parts,
  /**
   * An Editor extension: its page works on the Editor's own buffers and
   * windows. Only such an extension's page may be placed in the Editor.
   */
  editor: optional(mark),
  page: optional(page),
  command: optional(command),
  activation: or(texts(activationEvent), []),
  secrets: or(listOf("{ slot, description, part }", secret), []),
  settings: or(
    byName(setting, (name) =>
      ID.test(name) ? undefined : "設定名は id の形にしてください",
    ),
    {},
  ),
});
