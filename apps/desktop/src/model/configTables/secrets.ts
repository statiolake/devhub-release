import { secretRefName } from "../secretRef.js";
import { PROGRAM_GRANTS } from "../grants.js";
import { agentAccess } from "./agentAccess.js";
import { setting, type ConfigTable } from "./declare.js";
import { SOURCES, sourcesRule } from "./secretReferences.js";
import { SETTINGS_SECTION_NAMES } from "../settingsSections.js";

/**
 * `[secrets]` (`docs/secrets.md`): settings of DevHub's secrets as a whole.
 * Each reference is named only in a setting the person writes; these say
 * which of them an Agent may ask for, and how long a value is kept.
 */
export const SECRETS = {
  name: "secrets",
  docs: "docs/secrets.md",
  note: `シークレットの値はどの設定にも書かない。設定に書くのは参照だけ: devhub://<名前空間>/<名前>（DevHub の保存先。macOS ではキーチェーン、ほかでは 0600 のファイル）か op://<保管庫>/<項目>/<フィールド>（1Password。DevHub が [runtimes] op の 1Password CLI で読む。読むたびに 1Password が承認を求めることがあり、[secrets] remember_until_quit に保管庫を書けば DevHub を終えるまで値を覚える）。DevHub の保存先の値は、マスターが DevHub の設定の「${SETTINGS_SECTION_NAMES.Secrets}」で登録し、入れ直し、削除する（エージェントは参照を伝えて頼む。値は受け取らない）。\`devhub --tell secrets refs\` は設定が名指す参照とその場所を、\`devhub --tell secrets migrate\` は参照より前の形（名前だけのシークレット、api_key_secret、プロファイルの secrets）を参照に移す。`,
  keys: {
    /**
     * The references an Agent may ask DevHub to use at run time, by name (a
     * command, a field that is not a login). Only a reference listed here is
     * ever given for an Agent's own request; what the person configured (an
     * API key, a profile's `secret_env`, an extension's slot) needs no entry.
     */
    for_agents: setting(
      { type: "list", of: { type: "string" } },
      {
        default: [],
        secret: ({ ref }) => ({
          kind: "for-agents",
          name: secretRefName(ref),
        }),
        means:
          "エージェントが自分の求めで DevHub に使ってもらえる参照（コマンドに渡す値など）。ここにないものはエージェントの求めでは使わない。マスターが設定に書いたもの（API キー、プロファイルの secret_env、拡張機能のスロット）にはいらない。エージェントがブラウザの欄に入れるよう頼める（browser fill-secret。ブラウザの許可「ログイン情報を入力する」が要り、入力のたびにマスターが承認する）。",
        typeNote: "（シークレットの参照）",
        example: ["devhub://local/github-token"],
      },
    ),
    /**
     * Sources whose values, once resolved, are kept in DevHub until it
     * quits, rather than read again at each use.
     */
    remember_until_quit: setting(
      { type: "list", of: { type: "string" } },
      {
        default: [],
        rule: sourcesRule,
        means:
          "一度読んだ値を DevHub が終わるまで覚えておく出どころ。ないもの（既定）は使うたびに読み直す。登録、入れ直し、削除、設定の変更で覚えた値は捨てる。",
        typeNote: SOURCES,
        example: ["devhub://work"],
      },
    ),
    /**
     * The grants beside the browser's every Agent holds until the person
     * checks or unchecks one of its own: none by default
     * (`docs/decisions/secrets.md`, record 8).
     */
    agent_access: agentAccess(PROGRAM_GRANTS, {
      default: [],
      means:
        'エージェントのブラウザの外の許可の既定（[browser] agent_access のブラウザの許可と同じ仕組み）。エージェントごとに、マスターがそのエージェントのステータスバーの許可の項目（またはコマンド agent_access_secrets_for_programs）でチェックを付け外しした許可はそのエージェントだけのもので（DevHub を終えるまで続き、保存されない）、ほかの許可はいつもこの値に従う（この値の変更は、動いているエージェントにもすぐ届く）: "secrets_for_programs"（コマンドにシークレットを渡す: [secrets] for_agents のシークレットをコマンドに環境変数か標準入力で渡すよう頼める。渡すたびにマスターが承認する）。ssh の許可は [ssh] agent_access。決めるのはマスター: エージェントは頼まれずにこのキーを書かない。',
      example: ["secrets_for_programs"],
    }),
  },
} as const satisfies ConfigTable;
