import { isArgument } from "../agentProfile.js";
import { LSP_CLIENT_FEATURES, isGlob } from "../languageServerTable.js";
import { itemAt } from "../tomlPath.js";
import {
  FILE_SETTINGS,
  LANGUAGE_FILE_SETTINGS,
  filePath,
} from "../editorSettings.js";
import {
  type SettingValue,
  type LayerValues,
  LANGUAGE_ID,
  LANGUAGE_SECTION,
  type SettingDeclaration,
  type SettingScope,
} from "../settingLayers.js";
import type { TomlValue } from "../tomlValue.js";
import {
  settingsFilesWhere,
  USER_SETTINGS,
  READ_WHEN_TRUSTED,
} from "../workspaceSettings.js";
import {
  ruled,
  setting,
  type ConfigPart,
  type ConfigSetting,
  type NamedKeys,
  type TableKeys,
  type ValueRefusal,
  type ValuesOf,
} from "./declare.js";
import { SETTINGS_SECTION_NAMES } from "../settingsSections.js";
import { isNamesOnly } from "../pathNames.js";

export const SERVER_OPTIONS_WRITTEN = `サーバーのオプションは設定ツリー、${settingsFilesWhere()} に、VS Code の設定 ID を TOML のキーとして書く（\`rust-analyzer.check.command = "clippy"\`、\`[gopls]\`。引用した \`"a.b"\` は 1 つのキーで、どの設定も指さない）`;

const ONE_NAMES_GLOB = "1 つの名前のグロブ（`/` は不可）";

export const INIT_OPTIONS_SECTION_IS =
  "設定ツリーのうち、サーバーが `initializationOptions` として受け取るセクション";

const NOT_TAKEN = {
  code: "invalid_language_server",
} as const satisfies ValueRefusal;

const SERVER_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const SERVER_NAME_RULE =
  "言語サーバーの名前には英字、数字、`.`、`_`、`-` を使い、英字か数字で始めてください。";

/**
 * `[editor.language_servers.<name>]` (`docs/language-servers.md`,
 * "Configuration").
 */
const LANGUAGE_SERVERS = {
  kind: "named",
  named: (name: string) =>
    SERVER_NAME.test(name)
      ? undefined
      : { ...NOT_TAKEN, hint: SERVER_NAME_RULE },
  each: ruled(
    {
      kind: "table",
      keys: {
        command: setting(
          { type: "list", of: { type: "string" } },
          {
            default: [],
            refused: NOT_TAKEN.code,
            takes: "プログラムとその引数",
            rule: (command) =>
              command[0] === ""
                ? NOT_TAKEN
                : command.every(isArgument)
                  ? undefined
                  : { code: "invalid_string" },
            typeNote: "（`package` がなければ必須）",
            means: `言語サーバーの argv。サーバーごとに \`[editor.language_servers.<name>]\` の表を 1 つ。プログラムはマスター自身のプログラムと同じくツールチェーンで解決する。組み込みのサーバーはない（よく使うものは設定の「${SETTINGS_SECTION_NAMES.Editor}」からボタンで追加できる）。変更は動いているすべてのホストにすぐ届き、定義が変わったサーバーは再起動する。各サーバーの状態は \`:lsp info\` で見る。`,
            example: ["rust-analyzer"],
            machine: true,
          },
        ),
        package: setting(
          { type: "string" },
          {
            refused: NOT_TAKEN.code,
            takes: "mason-registry のパッケージ名",
            rule: (name) => (SERVER_NAME.test(name) ? undefined : NOT_TAKEN),
            means: `サーバーを提供する mason-registry（Neovim の Mason のレジストリ）のパッケージ。DevHub がこのマシンでダウンロードし、各ファイルを sha256 で固定して、サーバーの場所（SSH ホスト、コンテナ）に届ける。そこにインターネットは要らない。パッケージの bin が 1 つなら \`command\` は省ける。書くなら最初の語がパッケージの bin のどれかを指す。github、generic、npm、pypi のパッケージは入れられ、golang はその場所の \`go\` でビルドし、cargo などは理由を添えて断る。`,
            example: "lua-language-server",
          },
        ),
        version: setting(
          { type: "string" },
          {
            refused: NOT_TAKEN.code,
            takes: "空白を含まないパッケージのバージョン",
            // It names a folder of the install's (some packages' versions hold a
            // `/`), so no part of it leads out of the packages' own.
            rule: (version) =>
              /\s/u.test(version) || !isNamesOnly(version)
                ? NOT_TAKEN
                : undefined,
            means:
              "パッケージのバージョン。なし: 最初に入れたときに DevHub が固定したもの、なければ固定したレジストリのもの。書き換えるとパッケージを更新する。",
            example: "3.19.2",
          },
        ),
        languages: setting(
          { type: "list", of: { type: "string" } },
          {
            required: true,
            refused: NOT_TAKEN.code,
            takes: "1 つ以上の言語 ID",
            rule: (languages) =>
              languages.length === 0 || languages.includes("")
                ? NOT_TAKEN
                : undefined,
            means:
              "サーバーが受け持つ言語。エディタの言語 id（バッファの `editor.language`）で: Monaco にあるすべての言語（`c`、`cpp`、`csharp`、`java`、`kotlin`、`lua`、`python`、`ruby`、`shell` …）と DevHub 自身の `gitcommit`、`json`、`jsonc`、`toml`、`nim`、`terraform`（`.tf`）、`terraform-vars`（`.tfvars`）、`hcl`。この id はサーバーに伝える `languageId` にもなる。",
            example: ["rust"],
          },
        ),
        root_markers: setting(
          { type: "list", of: { type: "string" } },
          {
            default: [],
            refused: NOT_TAKEN.code,
            takes: `ファイル名か、${ONE_NAMES_GLOB}`,
            rule: (markers) =>
              markers.some(
                (marker) =>
                  marker === "" || (isGlob(marker) && marker.includes("/")),
              )
                ? NOT_TAKEN
                : undefined,
            means: `これを持つ最も近い祖先がサーバーのルート。書かないか見つからなければワークスペースのフォルダ。\`*\`、\`?\`、\`[\`、\`{\` を含むものは${ONE_NAMES_GLOB}で、各フォルダの中身と照らし合わせる。`,
            example: ["*.csproj", "*.sln", ".git"],
          },
        ),
        root_required: setting(
          { type: "boolean" },
          {
            default: false,
            means:
              "`root_markers` のどれかの下にあるファイルのときだけサーバーを始める（lspconfig の `workspace_required`）: 見つからなければ、ワークスペースのフォルダで始めず、サーバーなし。`root_markers` が要る。",
            example: true,
          },
        ),
        disable: setting(
          { type: "list", of: { type: "enum", values: LSP_CLIENT_FEATURES } },
          {
            default: [],
            refused: NOT_TAKEN.code,
            typeNote: "（それぞれ 1 回ずつ）",
            takes: `LSP の機能をそれぞれ 1 回ずつ（${LSP_CLIENT_FEATURES.join("、")}）`,
            rule: (features) =>
              new Set(features).size === features.length
                ? undefined
                : NOT_TAKEN,
            means:
              "このサーバーには決して求めない機能: DevHub が持つと伝える capabilities から外し、要求せず、登録からも受け取らない。名前は LSP の `textDocument` のクライアント capabilities で、まだどのサーバーにも求めていないものも書ける。",
            example: [
              "semanticTokens",
              "inlayHint",
              "codeLens",
              "documentHighlight",
            ],
          },
        ),
        init_options_section: setting(
          { type: "string" },
          {
            means: `${INIT_OPTIONS_SECTION_IS}。空: すべて。なし: 渡さない。${SERVER_OPTIONS_WRITTEN}。\`workspace/configuration\` の要求にもそこから答える。`,
            example: "rust-analyzer",
          },
        ),
        person_only: {
          kind: "removed",
          removed: `${READ_WHEN_TRUSTED}。キーを並べておく必要はありません。`,
        },
        settings: {
          kind: "moved",
          moved: `${SERVER_OPTIONS_WRITTEN}。`,
        },
        init_options: {
          kind: "moved",
          moved: (path: readonly string[]) =>
            `サーバーの \`initializationOptions\` は、このファイルの隣の \`${USER_SETTINGS}\` の、ここの \`init_options_section\` が指すセクションに書きます（\`init_options_section = "${path[2] ?? ""}"\` と、そちらの \`[${path[2] ?? ""}]\` テーブル）。`,
        },
      },
    },
    (server) => {
      const wrong = (key: string, hint: string) => ({
        ...NOT_TAKEN,
        at: [key],
        hint,
      });
      if (server.package === undefined) {
        if (server.version !== undefined)
          return wrong(
            "version",
            "`version` は `package` のバージョンです。`package` と一緒に書いてください。",
          );
        if (server.command.length === 0)
          return wrong(
            "command",
            "`command` に実行するプログラムを書くか、`package` を書いてください。",
          );
      }
      return server.root_required && server.root_markers.length === 0
        ? wrong(
            "root_required",
            "`root_required` には `root_markers` が必要です。",
          )
        : undefined;
    },
  ),
} as const satisfies NamedKeys;

export type LanguageServerConfig = ValuesOf<typeof LANGUAGE_SERVERS.each>;

const SCOPE_WORDS: Readonly<Record<SettingScope, string>> = {
  global: "全体",
  language: "言語",
  window: "ウインドウ",
  buffer: "バッファ",
};

/**
 * Each is unset without its key: a value written in the file is the file's even
 * when it equals the default (`:set` says `settings.toml` as its source), so
 * the default is said in `means`.
 */
function editorKeys(
  settings: readonly SettingDeclaration[],
  means: (setting: SettingDeclaration) => string,
): TableKeys["keys"] {
  const keys: Record<
    string,
    ConfigSetting | { kind: "table"; keys: typeof keys }
  > = {};
  for (const one of settings) {
    const path = filePath(one.key);
    let at = keys;
    for (const part of path.slice(0, -1)) {
      const table = (at[part] ??= { kind: "table", keys: {} });
      if (table.kind !== "table")
        throw new Error(`${one.key} is under ${part}, which is a setting`);
      at = table.keys;
    }
    at[path[path.length - 1] as string] = {
      kind: "setting",
      schema: one.schema,
      means: means(one),
      example: typeof one.default === "boolean" ? !one.default : one.default,
    };
  }
  return keys;
}

export const EDITOR: ConfigPart = {
  kind: "table",
  name: "editor",
  docs: "docs/editor.md",
  keys: {
    ...editorKeys(FILE_SETTINGS, ({ description, default: value, scopes }) => {
      const narrower = scopes.filter((one) => one !== "global");
      return `${description}デフォルトは ${JSON.stringify(value)}。${
        narrower.length > 0
          ? `エディタの \`:set\` で設定した${narrower.map((one) => SCOPE_WORDS[one]).join("・")}の値が優先される。`
          : ""
      }`;
    }),
    language_servers: LANGUAGE_SERVERS,
  },
};

export const LANGUAGE_PART: ConfigPart = {
  kind: "named",
  name: LANGUAGE_SECTION,
  header: "[language.<id>.editor]",
  docs: "docs/editor.md",
  note: "言語ごとに表を 1 つ、エディタの言語 id（`editor.language`: `go`、`markdown`、`gitcommit`）で: language のスコープを取る [editor] の設定について、その言語のバッファでの値。[editor] より優先する（`:setlanguage --persist` がここに書く）。拡張機能の設定も設定ツリーで同じ形を取る: `[language.markdown.copilot] enabled = false`。",
  named: (language) =>
    LANGUAGE_ID.test(language) ? undefined : { code: "invalid_type" },
  each: {
    kind: "table",
    keys: {
      editor: {
        kind: "table",
        keys: editorKeys(
          LANGUAGE_FILE_SETTINGS,
          ({ description }) =>
            `${description} この言語のバッファでの値。なし: [editor] のもの。`,
        ),
      },
    },
  },
};

/** Values of the Editor's settings, by key (`editor.tab_width`). */
type EditorValues = LayerValues["global"];

/**
 * What the file says of the Editor: the file layer of the one resolver, and its
 * language servers.
 */
export interface EditorConfig extends LayerValues {
  readonly language_servers: ValuesOf<typeof LANGUAGE_SERVERS>;
}

export interface EditorTables {
  readonly editor: Readonly<Record<string, unknown>>;
  readonly language: Readonly<
    Record<string, { readonly editor?: Readonly<Record<string, unknown>> }>
  >;
}

function valuesByKey(
  table: unknown,
  settings: readonly SettingDeclaration[],
): EditorValues {
  return Object.fromEntries(
    settings.flatMap(({ key }) => {
      const value = itemAt(table, filePath(key));
      return value === undefined ? [] : [[key, value as SettingValue]];
    }),
  );
}

export function editorOf({ editor, language }: EditorTables): EditorConfig {
  return {
    global: valuesByKey(editor, FILE_SETTINGS),
    languages: Object.fromEntries(
      Object.entries(language)
        .map(
          ([id, section]) =>
            [id, valuesByKey(section.editor, LANGUAGE_FILE_SETTINGS)] as const,
        )
        .filter(([, values]) => Object.keys(values).length > 0),
    ),
    language_servers: editor[
      "language_servers"
    ] as EditorConfig["language_servers"],
  };
}

function editorTable(values: EditorValues): Record<string, TomlValue> {
  const table: Record<string, TomlValue> = {};
  for (const [key, value] of Object.entries(values)) {
    const path = filePath(key);
    let at = table;
    for (const part of path.slice(0, -1))
      at = (at[part] ??= {}) as Record<string, TomlValue>;
    at[path[path.length - 1] as string] = value;
  }
  return table;
}

export function editorTables({
  global,
  languages,
  language_servers,
}: EditorConfig): EditorTables {
  return {
    editor: { ...editorTable(global), language_servers },
    language: Object.fromEntries(
      Object.entries(languages).map(([id, values]) => [
        id,
        { editor: editorTable(values) },
      ]),
    ),
  };
}
