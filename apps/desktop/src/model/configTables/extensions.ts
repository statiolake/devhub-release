import { parseRepositoryName } from "../github.js";
import { parseHostGrants } from "../extensions/capabilities.js";
import { settingsFilesWhere, USER_SETTINGS } from "../workspaceSettings.js";
import {
  setting,
  type ConfigPart,
  type ValueRefusal,
  type ValuesOf,
} from "./declare.js";
import { secretReference } from "./names.js";
import { SETTINGS_SECTION_NAMES } from "../settingsSections.js";

const NOT_TAKEN = { code: "invalid_extension" } as const satisfies ValueRefusal;

/**
 * `[extensions."owner/repo"]` (`docs/extensions.md` "Settings"). Main
 * checks `secrets` and `hosts` against the installed manifest;
 * the shape is checked here.
 */
export const EXTENSIONS = {
  name: "extensions",
  header: '[extensions."owner/repo"]',
  docs: "docs/extensions.md",
  note: `拡張機能ごとに表を 1 つ、GitHub のリポジトリの名前で。DevHub はマスターの \`gh\` で取得して sha256 で固定する。この表が言うのはどのリリースか、どう設定するかだけ。拡張機能の設定は設定ツリー（${settingsFilesWhere()}）のマニフェストの名前の下に書き（\`[docker] interval = 3000\`）、\`person\` のものはマスターのファイルか信頼したフォルダのファイルでだけ。ここに \`settings\` のキーを書くと断る。`,
  named: (name: string) =>
    parseRepositoryName(name) === undefined
      ? {
          ...NOT_TAKEN,
          hint: "拡張機能の名前は、その GitHub リポジトリ（`owner/repo`）です。",
        }
      : undefined,
  each: {
    /** The keys and the capabilities' names; against the installed manifest, main's `checkHostGrants`. */
    rule: ({
      hosts,
    }: {
      readonly hosts: Readonly<Record<string, readonly string[]>>;
    }) => {
      // Each host's line alone: one that cannot be read costs itself.
      for (const [host, granted] of Object.entries(hosts)) {
        const [problem] = parseHostGrants({ [host]: granted }).problems;
        if (problem !== undefined)
          return {
            ...NOT_TAKEN,
            at: ["hosts", host],
            hint: `${problem.message}。`,
          };
      }
      return undefined;
    },
    keys: {
      /** A release tag; required, there is no "latest". */
      version: setting(
        { type: "string" },
        {
          required: true,
          refused: NOT_TAKEN.code,
          takes: "空白を含まないリリースのタグ",
          rule: (value) =>
            value === "" || /\s/u.test(value) ? NOT_TAKEN : undefined,
          means: '動かすリリースのタグ。"latest" はない。',
          example: "v1.2.0",
        },
      ),
      enabled: setting(
        { type: "boolean" },
        {
          default: true,
          means: "false は入れたまま、どの部品も読み込まない。",
          example: false,
        },
      ),
      /** Slot → the secret reference that fills it (`model/secretRef.ts`). */
      secrets: {
        each: secretReference(({ path }) => ({
          kind: "extension",
          repository: String(path[1]),
          slot: String(path[path.length - 1]),
        })),
        named: (slot: string) =>
          slot === ""
            ? { ...NOT_TAKEN, hint: "スロットの名前は空にできません。" }
            : undefined,
        type: "table of slot = secret reference",
        means: `拡張機能が宣言する各スロットを、どのシークレットの参照で埋めるか: devhub://<名前空間>/<名前>（DevHub の保存先。値は DevHub の設定の「${SETTINGS_SECTION_NAMES.Secrets}」で登録する）か op://<保管庫>/<項目>/<フィールド>（1Password。DevHub が op で読む）。拡張機能が値を書けるのは devhub:// のスロットだけ。値はファイルには書かない。`,
        example: { token: "devhub://local/docker-hub-token" },
      },
      /** Host → the host-sensitive capabilities granted a remote part there. */
      hosts: {
        each: setting(
          { type: "list", of: { type: "string" } },
          { means: "", example: ["clipboard.read"] },
        ),
        type: "table of host = array of capabilities",
        means:
          "リモートのホスト（`local` か SSH ホストの名前。コンテナには `/toolchain` を付ける）で拡張機能の部品に与える、ホストによって危うい capabilities。既定ではなし。",
        example: { "build-box": ["clipboard.read"] },
      },
      // An extension's settings are the settings tree's, as a server's are.
      settings: {
        moved: `拡張機能の設定は、このファイルの隣の \`${USER_SETTINGS}\` に、拡張機能の名前（マニフェストの \`name\`）の下に書きます（\`[<name>] <setting> = ...\`）。`,
      },
      // An extension's page is a pane's page (docs/decisions/layout.md).
      page: {
        removed:
          "拡張機能のページは、残したり隠したりするタブではなく、ペーンになりました。`show_page:<owner/repo>` でフォーカス中のペーンの右に開き、そのペーンと一緒に閉じます。",
      },
    },
  },
} as const satisfies ConfigPart;

export type ExtensionConfig = ValuesOf<typeof EXTENSIONS.each>;
