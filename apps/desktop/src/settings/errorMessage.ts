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
import { MIGRATE_SECRETS, SAVE_CLIPBOARD_AS_SECRET } from "../model/secretRef";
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
    case "retired_key":
      return "DevHub は使われなくなったキーを、黙って無視せずに拒否します。";
    case "invalid_orchestrator_purpose":
      return `orchestrator.purposes に指定できるのは ${PURPOSES.join(", ")} だけで、それぞれ GUI で表示するエージェントプロファイルの ID か、その順序付きリスト: Orchestrator 側は GUI エージェントしか起動しないので、GUI のある種類のプロファイル（custom 以外）でなければならない。`;
    case "invalid_orchestrator_text":
      return "orchestrator.texts には DevHub が差し込む文面を名前で指定し、それぞれ自身のプレースホルダーだけを使う（/devhub-config スキルが一覧する）。";
    case "ambiguous_date_token":
      return DATE_TOKEN_RULE;
    case "invalid_exclusion":
      return EXCLUDE_NAME_RULE;
    case "invalid_environment_key":
      return ENVIRONMENT_NAME_RULE;
    case "plaintext_secret":
      return `キーを平文で設定に書くことはできません（プロファイルの env や args、[orchestrator] env も同じ）: ここでも起動時のコマンドラインでも平文になるため。${secretRuleSentence()} 継承したキーを取り除くだけの空の値は問題ない。ファイルにすでにあるキーは書かれたまま保持し、ここでは「${PLAINTEXT_KEPT}」と表示する。ここで変更・移動・追加はできない。プロファイルのキーは DevHub の保存先に入れ（キーをコピーし、コマンドラインの「${SAVE_CLIPBOARD_AS_SECRET}」で devhub://local/cursor-api-key に保存する）、settings.toml のプロファイルの secret_env に参照で書く（設定画面では secret_env を編集しない）: secret_env = { CURSOR_API_KEY = "devhub://local/cursor-api-key" }。Orchestrator の Claude Code には不要: ほかの場所と同じようにサインインする。`;
    case "plaintext_mark_in_file":
      return `settings.toml 自体がここに値として「${PLAINTEXT_KEPT}」を書いています: これはこのウインドウがキーの代わりに表示する文字列なので、保存時にファイルの値と保持しているキーを区別できません。settings.toml でその値を変更し、もう一度保存してください。`;
    case "invalid_profile_secret":
      return 'プロファイルの secret_env は変数をシークレットの参照に対応付ける（例: secret_env = { CURSOR_API_KEY = "devhub://local/cursor-api-key" }）。変数は env か secret_env のどちらか一方に置く。';
    case "invalid_ssh":
      return "`[ssh]` の agent は ssh-agent のソケットの絶対パスか ~/ のパス。`[[ssh.keys]]` の各項目は key (秘密鍵の参照) か file (鍵のファイルの絶対パスか ~/ のパス) のどちらか一方と、要るなら passphrase (パスフレーズの参照) を持つ。hosts は key の鍵だけに書け、ホスト名 (build.example.com) を 1 つ以上並べる。";
    case "invalid_secret_reference":
      return `シークレットの参照は devhub://<名前空間>/<名前>（DevHub の保存先。名前空間と名前は英小文字・数字・. _ - で 64 文字まで）か op://<保管庫>/<項目>/<フィールド>（1Password）で書く。以前の形（名前だけ）はコマンドラインの「${MIGRATE_SECRETS}」で参照に書き換えられる。`;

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
      return "`[agents.claude]` と `[agents.codex]`: `model` は 1 つのモデル名（`opus` のような別名か完全な ID）、Claude の `effort` は low、medium、high、xhigh、max のいずれか、Codex のものは `medium` のような小文字の 1 語、`mode` は Claude なら default、acceptEdits、plan、auto、dontAsk、bypassPermissions、Codex なら read-only、auto、full-access のいずれかです。";
    case "invalid_string":
      return "その値にヌル文字（NUL）を含めることはできません。";
    case "invalid_keybinding":
      return "`[[keybindings]]`: `keys` は Vim 記法のキー列（例: `<D-q><D-j>`、`gd`、`<C-w>n`）、`in` は場所（`global`、領域名、Editor のモード）、`on` は OS（`mac`、`windows`、`linux`。なければすべて）、`command` は DevHub・拡張・`user:` のコマンドか Editor の `<kind>:<id>`、`keys` です。";
    case "unknown_command":
      return "DevHub にないコマンドです。キーボードのセクションにすべて一覧しています。";

    // Things about the file rather than a value in it.
    case "parse":
      return `${file} のその位置は TOML として正しくありません。`;
    case "invalid_utf8":
      return `${file} は正しい UTF-8 ではありません。`;
    case "unknown_key":
      return "DevHub が知らないキーです。綴りを確認してください — 未知のキーは黙って無視せずにここで言うので、綴り間違いが黙って何もしないことはありません。";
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

/**
 * What a refusal adds: a retired key's sentences as they are (they name the
 * keys), any other hint about the key at `path`.
 */
function hintOf(diagnostic: SettingsDiagnosticWire): string {
  if (diagnostic.hint === undefined) return "";
  return diagnostic.code === "retired_key"
    ? diagnostic.hint
    : ` ${diagnostic.hint}${/[。.]$/u.test(diagnostic.hint) ? "" : "。"}`;
}

/** `invalid_command (workspace_sources[0].command)`, or with a position. */
function where(diagnostic: SettingsDiagnosticWire): string {
  const at =
    diagnostic.line === undefined
      ? undefined
      : diagnostic.column === undefined
        ? `${String(diagnostic.line)} 行目`
        : `${String(diagnostic.line)} 行目、${String(diagnostic.column)} 列目`;
  // A retired key's sentences name every key refused: the code alone.
  const path = diagnostic.code === "retired_key" ? undefined : diagnostic.path;
  return [diagnostic.code, path, at]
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
  return `${SETTINGS_FILE_NAME} を読み取れないため、この起動で最後に読み取れた版（なければデフォルト）で動作しています。ファイルは書き換えません。${ruleMessage(diagnostic.code)}${hintOf(diagnostic)}（${where(diagnostic)}）`;
}

/**
 * Entries of the file DevHub runs without: each with its rule and where, then
 * that the rest of the file is in use and the file is not written until they
 * are fixed (a write would lose them).
 */
export function leftOutMessage(
  leftOut: readonly SettingsDiagnosticWire[],
): string {
  const each = leftOut
    .map(
      (diagnostic) =>
        `${diagnostic.path ?? SETTINGS_FILE_NAME}${diagnostic.entry === undefined ? "" : `（${diagnostic.entry} ごと）`}: ${ruleMessage(diagnostic.code)}${hintOf(diagnostic)}（${where(diagnostic)}）`,
    )
    .join(" ");
  return `${SETTINGS_FILE_NAME} の次の項目は読み取れないため使わず、ほかの設定で動作しています。${each} 直すまで、ここからの保存はしません（保存するとこれらの項目が消えるため）。${SETTINGS_FILE_NAME} で直してから再読み込みしてください。`;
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
