/**
 * What a refused save says.
 *
 * A refusal has to answer three questions, and it has to answer all three every
 * time: **which field**, **what the rule was**, and **what DevHub called it**.
 * Dropping any of them has happened twice now. The first time the window said
 * only "that value is not one DevHub can use" — no field, no rule, nothing to
 * act on. The second time it named a TOML path and stopped, which tells a
 * person where the trouble is and still not what would have been right.
 *
 * So the shape is fixed here, once, and the diagnostic code is always in it.
 * The code is not for the person: it is for the report they paste into an
 * issue, and it is the difference between "Settings is broken" and a defect
 * somebody can look up.
 *
 * The rule sentence is a `switch` over the code with **no `default`**. That is
 * deliberate and load-bearing: a diagnostic added to
 * `SettingsDiagnosticCodeWire` without a sentence here fails the typecheck, so
 * the dead-end sentence cannot come back by way of a code nobody thought
 * about. `errorMessage.test.ts` walks every code and asserts as much.
 */

import {
  SETTINGS_FILE_NAME,
  type SettingsDiagnosticCodeWire,
  type SettingsDiagnosticWire,
  type SettingsError,
} from "../ipc/settings";
import {
  PLAINTEXT_KEPT,
  reservedProfileIdRule,
  secretRuleSentence,
} from "../model/domain";
import { FONT_FAMILY_RULE } from "../model/fontFamily";
import {
  ORCHESTRATOR_EVENTS_RULE,
  ORCHESTRATOR_GITHUB_RULE,
  ORCHESTRATOR_PROMPT_RULE,
  ORCHESTRATOR_ROOT_RULE,
  ORCHESTRATOR_TIMER_RULE,
  ORCHESTRATOR_MAX_RUNNING_RULE,
  ORCHESTRATOR_AUTO_OFF_RULE,
  ORCHESTRATOR_SAVING_THRESHOLD_RULE,
  PURPOSES,
} from "../model/orchestratorSettings";
import {
  DUPLICATE_RULE,
  ENVIRONMENT_NAME_RULE,
  EXCLUDE_NAME_RULE,
  ID_RULE,
  RUNTIME_RULE,
  SOCKET_RULE,
  DATE_TEMPLATE_RULE,
  SCRATCH_DAILY_RULE,
  PROJECT_DIRECTORY_RULE,
  RESUME_MESSAGE_RULE,
  DATE_TOKEN_RULE,
  TMUX_ARGUMENT_RULE,
  WORKSPACE_PATH_RULE,
} from "./rules";

/**
 * The rule the value broke, in the words the field itself uses.
 *
 * Where a field states a rule (`rules.ts`), that same sentence is used here, so
 * a rule is never described one way while you are typing and another way once
 * the save comes back.
 */
export function ruleMessage(code: SettingsDiagnosticCodeWire): string {
  const file = SETTINGS_FILE_NAME;
  switch (code) {
    // The rules a field states while you type.
    case "invalid_font_family":
      return FONT_FAMILY_RULE;
    case "invalid_runtime":
      return RUNTIME_RULE;
    case "invalid_socket_name":
      return SOCKET_RULE;
    case "forbidden_tmux_argument":
      return TMUX_ARGUMENT_RULE;
    case "invalid_id":
      return ID_RULE;
    case "duplicate_identity":
      return DUPLICATE_RULE;
    case "reserved_profile_id":
      return `${reservedProfileIdRule()} このプロファイルに別の ID を付けてください。`;
    case "invalid_workspace_path":
      return WORKSPACE_PATH_RULE;
    case "invalid_date_template":
      return DATE_TEMPLATE_RULE;
    case "invalid_scratch_daily":
      return SCRATCH_DAILY_RULE;
    case "invalid_project_directory":
      return PROJECT_DIRECTORY_RULE;
    case "invalid_resume_message":
      return RESUME_MESSAGE_RULE;
    case "invalid_orchestrator":
      return `${ORCHESTRATOR_ROOT_RULE} orchestrator.effort は low、medium、high、xhigh、max のいずれか、orchestrator.purposes の各項目（${PURPOSES.join(", ")}）はプロファイル ID のリスト。${ORCHESTRATOR_PROMPT_RULE} ${ORCHESTRATOR_EVENTS_RULE} ${ORCHESTRATOR_SAVING_THRESHOLD_RULE} ${ORCHESTRATOR_MAX_RUNNING_RULE} ${ORCHESTRATOR_AUTO_OFF_RULE} ${ORCHESTRATOR_GITHUB_RULE} ${ORCHESTRATOR_TIMER_RULE}`;
    case "retired_orchestrator_profile":
      return "orchestrator.profile は廃止: Orchestrator は常に Claude Code で動く。自身のセッションには orchestrator.model と orchestrator.effort を、環境には orchestrator.env を設定する（起動するセッションのプロファイルは orchestrator.purposes で指定する）。";
    case "retired_orchestrator_tiers":
      return `[orchestrator.tiers] と orchestrator.tier_limit_percent は廃止: 代わりに用途ごとにプロファイルを対応付ける。[orchestrator.purposes] に ${PURPOSES.join(", ")} を（それぞれプロファイル ID かその順序付きリスト、例: solver = ["claude-max", "codex-pro"]）、それと orchestrator.usage_limit_percent を使う。`;
    case "retired_orchestrator_presentation":
      return "orchestrator.presentation は廃止: Orchestrator は、それが起動するものすべてと同じく、常に GUI エージェントとして動く。";
    case "retired_orchestrator_delivery":
      return "orchestrator.delivery は廃止: 配信は常にリーダーのセッションのフォークになった（リーダーの Context、憲章、種類を共有する）。このキーを削除する。フォークは orchestrator.model と orchestrator.effort で動く。";
    case "retired_orchestrator_handler":
      return "orchestrator.purposes.handler と orchestrator.purposes.screener は廃止: リーダーのターン（メンバーのエスカレーションの審査を含む）はすべて、orchestrator.model と orchestrator.effort で動くリーダーのフォーク。このキーを削除する（そのモデルを使いたければそちらに移す）。";
    case "retired_orchestrator_review":
      return "orchestrator.review は廃止: フォークはすべて要約をメインリーダーに返し、それをレビューするものはありません。このキーを削除してください。";
    case "invalid_orchestrator_purpose":
      return `orchestrator.purposes に指定できるのは ${PURPOSES.join(", ")} だけで、それぞれ GUI で表示するエージェントプロファイルの ID か、その順序付きリスト: Orchestrator 側は GUI エージェントしか起動しないので、GUI で表示する Claude か Codex のプロファイルでなければならない（その presentation、または [agents] default_presentation）。`;
    case "invalid_orchestrator_text":
      return "orchestrator.texts には DevHub が差し込む文面を名前で指定し、それぞれ自身のプレースホルダーだけを使う（/devhub-config スキルが一覧する）。";
    case "ambiguous_date_token":
      return DATE_TOKEN_RULE;
    case "invalid_exclusion":
      return EXCLUDE_NAME_RULE;
    case "invalid_environment_key":
      return ENVIRONMENT_NAME_RULE;
    case "plaintext_secret":
      return `キーを平文で設定に書くことはできません（プロファイルの env や args、[orchestrator] env も同じ）: ここでも起動時のコマンドラインでも平文になるため。${secretRuleSentence()} 継承したキーを取り除くだけの空の値は問題ない。ファイルにすでにあるキーは書かれたまま保持し、ここでは「${PLAINTEXT_KEPT}」と表示する。ここで変更・移動・追加はできない。プロファイルのキーは DevHub のシークレットストアに入れ（pbpaste | devhub --tell secrets set cursor-api-key）、settings.toml のプロファイルの secrets で名前を指定する（設定画面では secrets を編集しない）: secrets = { CURSOR_API_KEY = "cursor-api-key" }。Orchestrator の Claude Code には不要: ほかの場所と同じようにサインインする。`;
    case "plaintext_mark_in_file":
      return `settings.toml 自体がここに値として「${PLAINTEXT_KEPT}」を書いています: これはこのウインドウがキーの代わりに表示する文字列なので、保存時にファイルの値と保持しているキーを区別できません。settings.toml でその値を変更し、もう一度保存してください。`;
    case "invalid_profile_secret":
      return 'プロファイルの secrets は変数を DevHub のシークレットストアの名前（小文字、数字、. _ -、64 文字以内）に対応付ける（例: secrets = { CURSOR_API_KEY = "cursor-api-key" }）。変数は env か secrets のどちらか一方に置く。';

    // Rules no single field owns.
    case "invalid_command":
      return "コマンドソースには少なくとも 1 つの引数（実行するプログラム）が必要です。";
    case "invalid_timeout":
      return "タイムアウトは 100 から 30000 ミリ秒の間です。";
    case "invalid_workspace_depth":
      return "最大の深さは最小の深さ以上、16 以下にしてください。";
    case "invalid_workspace_kind":
      return "ソースはフォルダか Git のチェックアウトのどちらか一方を探し、何も探さないことはできません。";
    case "invalid_profile":
      return "エージェントプロファイルには名前が必要で、引数にヌル文字は使えません。";
    case "unknown_action":
      return "DevHub にないアクションです。アクションは組み込みで、設定できるのは文面だけです。";
    case "invalid_profile_kind":
      return "エージェントプロファイルが実行するのは Codex、Claude、Cursor、または DevHub が状態を読まないその他のものです。";
    case "invalid_appearance":
      return "フォントサイズは 9〜24、行の高さは 1〜2、余白は 0〜64、サイドバーの密度はコンパクトかゆったりです。";
    case "invalid_theme":
      return "`appearance.theme` はテーマ名か light:<name>,dark:<name> です。[themes.<name>] テーブルではすべての色を #rrggbb（または #rgb）で指定し、palette はちょうど 16 色です。名前にカンマは使えず、light: や dark: で始めることもできません。";
    case "invalid_mac_option_is_meta":
      return 'DevHub のターミナルで Option を Meta にするなら `true`、左 Option だけなら `"left"`、しないなら `false` です。';
    case "invalid_language_server":
      return "`[editor.language_servers.<name>]`: 名前は英字、数字、`.`、`_`、`-`。`command` はプログラムとその引数（mason-registry のパッケージ名 `package` があれば省略でき、`version` は空白を含まないパッケージのバージョン）、`languages` は 1 つ以上の言語 ID、`root_markers` はファイル名か 1 つの名前のグロブ（`/` は不可）、`root_required` には `root_markers` が必要、`disable` は LSP の機能をそれぞれ 1 回ずつ指定する（`semanticTokens`、`inlayHint`、`codeLens`、`documentHighlight`、…）。";
    case "invalid_extension":
      return '`[extensions."owner/repo"]` の名前はその GitHub リポジトリ、`version` は空白を含まないリリースタグ、`secrets` の各項目はスロットと DevHub のストアのシークレット名（小文字、数字、`.`、`_`、`-`）、`hosts` は各ホストとそこで許可する機能です。';
    case "invalid_voice_model":
      return '`voice.model` は `"small"` か `"large-v3-turbo"` です。';
    case "invalid_claude":
      return "`[claude]`: `_env` のキーは ANTHROPIC_API_KEY 以外の変数名、`_secret` のキーはシークレット名（小文字、数字、`.`、`_`、`-`、64 文字以内）、`api_monthly_budget_usd` は 0 より大きい値、`api_switch_weekly_percent` は 1 から 100 までの整数です。";
    case "invalid_cli_default":
      return "`[agents.claude]` と `[agents.codex]`: `model` は 1 つのモデル名（`opus` のような別名か完全な ID）、Claude の `effort` は low、medium、high、xhigh、max のいずれか、Codex のものは `medium` のような小文字の 1 語です。";
    case "invalid_string":
      return "その値にヌル文字（NUL）を含めることはできません。";
    case "invalid_keybinding":
      return "`[[keybindings]]`: `keys` は Vim 記法のキー列（例: `<D-q><D-j>`、`gd`、`<C-w>n`）、`in` は場所（`global`、領域名、Editor のモード）、`command` は DevHub・拡張・`user:` のコマンドか Editor の `<kind>:<id>`、`keys` です。";
    case "unknown_command":
      return "DevHub にないコマンドです。キーボードのセクションにすべて一覧しています。";

    // Things about the file rather than a value in it.
    case "parse":
      return `${file} のその位置は TOML として正しくありません。`;
    case "invalid_utf8":
      return `${file} は正しい UTF-8 ではありません。`;
    case "unknown_key":
      return "DevHub が知らないキーです。綴りを確認してください — 未知のキーは無視せずに拒否するので、綴り間違いが黙って何もしないことはありません。";
    case "missing_required_field":
      return "そのキーは省略できません。必ず書いてください。";
    case "invalid_type":
      return "そのキーには、違う種類の値が書かれています。";
    case "unsupported_version":
      return `${file} はこの DevHub が読めないスキーマバージョンを指定しています。`;
    case "io":
      return `${file} を読み書きできませんでした。`;
    case "state_unavailable":
      return "DevHub はそのファイルにアクセスできませんでした。";
    case "serialization":
      return "DevHub はそのファイルに書き込めませんでした。";
    case "conflict":
      return `${file} はこのウインドウが読み込んだ後に変更されました。`;
  }
}

/** ` It moved to …`: what a moved key's refusal adds. */
function hintOf(diagnostic: SettingsDiagnosticWire): string {
  return diagnostic.hint === undefined
    ? ""
    : ` そのキーは ${diagnostic.hint}。`;
}

/** `invalid_command (workspace_sources[0].command)`, or with a position. */
function where(diagnostic: SettingsDiagnosticWire): string {
  const at =
    diagnostic.line === undefined
      ? undefined
      : diagnostic.column === undefined
        ? `${String(diagnostic.line)} 行目`
        : `${String(diagnostic.line)} 行目、${String(diagnostic.column)} 列目`;
  return [diagnostic.code, diagnostic.path, at]
    .filter((part) => part !== undefined)
    .join(", ");
}

/**
 * A problem with the file itself, rather than with a change somebody made.
 *
 * Same three answers, different framing: nothing was being saved, so saying
 * "that change was not saved" would name an act nobody performed. What is true
 * is that DevHub is running on the last file that parsed.
 */
export function fileDiagnosticMessage(
  diagnostic: SettingsDiagnosticWire,
): string {
  return `${SETTINGS_FILE_NAME} に読み取れない問題があるため、最後に解析できた版で動作しています。${ruleMessage(diagnostic.code)}${hintOf(diagnostic)}（${where(diagnostic)}）`;
}

export function errorMessage(error: SettingsError): string {
  switch (error.code) {
    case "external_edit_conflict":
      return `${SETTINGS_FILE_NAME} が設定画面の外で変更されました。再読み込みすると新しいファイルを表示します。`;
    case "invalid_config": {
      // Every refusal names its field and its code, whatever came back. A
      // diagnostic with neither a path nor a position is still a diagnostic
      // with a code, and the code is what makes it reportable.
      const diagnostic = error.diagnostic;
      if (!diagnostic) {
        return "その変更は保存されず、どの値が拒否されたかも示されませんでした。報告してください。";
      }
      const field = diagnostic.path
        ? `${diagnostic.path} は保存されませんでした。`
        : "その変更は保存されませんでした。";
      return `${field} ${ruleMessage(diagnostic.code)}${hintOf(diagnostic)} (${where(diagnostic)})`;
    }
    case "invalid_file":
      return `${SETTINGS_FILE_NAME} を読み書きできませんでした。`;
    case "runtime_unavailable":
      return "DevHub はランタイムを調べられませんでした。";
    case "permission_denied":
      return "DevHub にはその操作の権限がありません。";
    case "unexpected_failure":
      return `設定画面でその操作ができませんでした: ${
        error.detail === undefined || error.detail.length === 0
          ? "理由が示されませんでした。診断情報をコピーして報告してください。"
          : error.detail
      }`;
    case "native_busy":
      return "別の操作がまだ終わっていません。少し待ってからもう一度お試しください。";
    case "native_timed_out":
      return "その操作はタイムアウトしました。まだ処理中の可能性があります。";
  }
}
