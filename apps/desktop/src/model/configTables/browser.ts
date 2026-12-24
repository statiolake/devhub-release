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
      means:
        'エージェントが内蔵ブラウザでしてよいことの既定。エージェントごとに、マスターがそのエージェントのステータスバーのブラウザの項目（またはコマンド browser_access_*）でチェックを付け外しした許可はそのエージェントだけのもので（DevHub を終えるまで続き、保存されない）、ほかの許可はいつもこの値に従う（この値の変更は、動いているエージェントにもすぐ届く）: "full_session"（Full Session: マスターのサインインを保つプロファイルのタブとクッキー）、"private"（プライベート: エージェント自身のプライベートコンテナ）、"send_files"（ページに送るファイルを確かめずに送る。ワークスペースのフォルダの中からだけ）、"receive_files"（ページからのダウンロードを聞かずにワークスペースの .devhub/downloads に保存する。マスターがいつも拒否すると決めたサイトは除く）、"fill_logins"（ログイン情報を入力する: ページのログインフォームに、[credentials] sources のログイン情報の入力を頼める。入力のたびにマスターが承認し、値はエージェントに渡らない。docs/secrets.md）。"full_session" か "private" がなければ、エージェントはブラウザを使えない。マスター自身はいつでもどのコンテナも開ける。',
      example: ["private"],
    }),
    sleep_minutes: setting(
      { type: "number", minimum: 0 },
      {
        default: 60,
        means:
          "内蔵ブラウザのタブは、どのペーンにも表示されずにこの時間がたつと眠り、ページのメモリを解放する。表示するかエージェントが操作すると、同じページを読み込み直す。音を出しているタブ、エージェントが使っているタブ、何かを入力したままのタブ、ダウンロードの途中のブラウザのタブは眠らない。",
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
