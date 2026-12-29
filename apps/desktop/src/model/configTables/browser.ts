import { BROWSER_GRANTS } from "../grants.js";
import { agentAccess } from "./agentAccess.js";
import { type ConfigTable, setting } from "./declare.js";

/**
 * `[browser]`: what every Agent may do with its Workspace's built-in browser
 * until the person checks or unchecks a grant of its own (nothing by default),
 * and when a tab no one uses is put to sleep.
 */
export const BROWSER = {
  name: "browser",
  keys: {
    agent_access: agentAccess(BROWSER_GRANTS, {
      default: [],
      of: "エージェントが内蔵ブラウザでしてよいことの既定",
      commands: "コマンド browser_access_*",
      besides:
        '"fill_logins" のログイン情報は [credentials] sources のもの（docs/secrets.md）。"full_session" か "private" がなければ、エージェントはブラウザを使えない。マスター自身はいつでもどのコンテナも開ける。',
      example: ["private"],
    }),
    sleep_minutes: setting(
      { type: "number", minimum: 0 },
      {
        default: 60,
        means:
          "内蔵ブラウザのタブは、どのペーンにも表示されずにこの時間がたつと眠り、ページのメモリを解放する。表示するかエージェントが操作すると、同じページを読み込み直す。眠らないのは、プライベートコンテナのタブ、音を出しているタブ、エージェントが使っているタブ、何かを入力したままのタブ、ダイアログかファイル選択かポップアップが開いているタブ、開発者ツールを開いたタブ、ダウンロードの途中のブラウザのタブ。",
        example: 180,
        row: {
          label: "使っていないタブを眠らせるまで",
          help: "0 なら眠らせない。",
          unit: "分",
          most: 10_080,
        },
      },
    ),
    mode: {
      moved:
        '`[browser] agent_access` に、エージェントに許可することの名前の並びで書きます: `"full"` は `["full_session", "private"]`、`"secret"` は `["private"]` です。`"off"` は既定と同じなので、何も書く必要はありません。',
    },
  },
} as const satisfies ConfigTable;
