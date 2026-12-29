/**
 * What is said of a diagnostic of the settings (`configError.ts`), to whoever
 * reads it: the refusal itself, `devhub --tell settings check`, main's
 * notices and the Settings window all say it from here. Its code is DevHub's
 * name for the rule, which is for a bug report.
 */

import { COMMAND_FORMS } from "./keybindings.js";
import { PLATFORMS } from "./keyNotation.js";
import { ANSI_COLOURS } from "./themes/color.js";
import { CONFIG_SKILL_NAME } from "./skillFile.js";
import { locationWords } from "./amounts.js";
import { SETTINGS_FILE_NAME } from "./workspaceSettings.js";
import { THEME_PAIR_FORM } from "./themes/selection.js";
import { DEFAULT_SCRATCH_DAILY } from "./scratchDay.js";
import { hasStop, othersWords } from "./cutText.js";
import {
  HOME_OR_ABSOLUTE_WORDS,
  ABSOLUTE_OR_BELOW_HOME_WORDS,
} from "./homePath.js";
import type { ConfigDiagnostic, ValidationCode } from "./configError.js";
import { AGENT_PROFILES } from "./configTables/agentProfiles.js";
import { AGENTS } from "./configTables/agents.js";
import { EDITOR } from "./configTables/editor.js";
import { EXTENSIONS } from "./configTables/extensions.js";
import { APPEARANCE } from "./configTables/appearance.js";
import { CLAUDE } from "./configTables/claude.js";
import { takenSentence } from "./configTables/declare.js";
import { SOCKET_NAME, TMUX_ARGUMENTS } from "./configTables/runtimes.js";
import { VOICE } from "./configTables/voice.js";
import {
  WORKSPACE_DEPTH_RULE,
  WORKSPACE_TIMEOUT_RULE,
} from "./configTables/sourceKeys.js";
import {
  ENVIRONMENT_NAME_RULE,
  reservedProfileIdRule,
  TERMINAL_KINDS,
} from "./agentProfile.js";
import { SLUG_WORDS } from "./ids.js";
import { FONT_FAMILY_RULE } from "./fontFamily.js";
import { PURPOSES } from "./orchestratorPurposes.js";
import { PLAINTEXT_KEPT, secretRuleSentence } from "./profileSecrets.js";
import { MIGRATE_SECRETS, REFERENCE_FORMS } from "./secretRef.js";
import { SSH_KEYS_RULE } from "./sshKeys.js";
import type { Wording } from "./notice.js";
import { joined } from "./japaneseSpacing.js";
import { spelled } from "./tomlPath.js";
import { settingsPath } from "./menuPath.js";
import { SETTINGS_SECTION_NAMES, PHONE_PAGE } from "./settingsSections.js";

/**
 * A diagnostic whole: where in the file it is (the key, else the line), and
 * why the value is not used. A key DevHub does not know, or no longer takes,
 * is named by its own sentences (`unknownKeyText`).
 */
export function diagnosticText(diagnostic: ConfigDiagnostic): string {
  const { location } = diagnostic;
  const path =
    diagnostic.path === undefined ? undefined : spelled(diagnostic.path);
  const line = location === undefined ? undefined : locationWords(location);
  const said = unknownKeyText(diagnostic);
  if (said !== undefined)
    return `${line === undefined ? "" : `${line}: `}${said}`;
  const at =
    path === undefined || line === undefined
      ? (path ?? line)
      : `${path}（${line}）`;
  return `${at === undefined ? "" : `${at}: `}${diagnosticReason(diagnostic)}`;
}

/** Whether `diagnosticText` says where it is by its key alone, before why. */
export function placedByKey(diagnostic: ConfigDiagnostic): boolean {
  return (
    diagnostic.path !== undefined &&
    diagnostic.location === undefined &&
    unknownKeyText(diagnostic) === undefined
  );
}

/**
 * Why DevHub does not use what the settings file has, and what it takes
 * instead, in whole sentences: those of whoever checked the value, where they
 * say it whole, else the rule and then the bare reason they gave.
 */
export function diagnosticReason(
  diagnostic: Pick<ConfigDiagnostic, "code" | "hint">,
): string {
  const { code, hint } = diagnostic;
  return (
    hintSentences(diagnostic) ??
    `${ruleMessage(code)}${hint === undefined ? "" : `${hint}。`}`
  );
}

/**
 * The hint where it says all there is to say, in whole sentences (what was
 * wrong and what to do); undefined where it is a bare reason (`フォルダです`)
 * or there is none.
 */
export function hintSentences({
  hint,
}: Pick<ConfigDiagnostic, "hint">): string | undefined {
  return hint !== undefined && hasStop(hint) ? hint : undefined;
}

/**
 * The rule a refused value broke, by the refusal's code: what the key takes.
 *
 * A setting that is declared (`configTables/`) says itself what it takes
 * (`takenSentence`). None names its key: where it is said without its row,
 * the key is before it (`diagnosticText`). The
 * `switch` has no `default`, so a code without a sentence fails the typecheck.
 */
export function ruleMessage(code: ValidationCode): string {
  switch (code) {
    // The rules a field states while you type.
    case "invalid_font_family":
      return FONT_FAMILY_RULE;
    case "invalid_runtime":
      return `ランタイムは PATH から探すコマンド名か、${ABSOLUTE_OR_BELOW_HOME_WORDS}です。空にはできません。`;
    case "invalid_socket_name":
      return `tmux のソケット名は${SOCKET_NAME}で、空にはできません。`;
    case "forbidden_tmux_argument":
      return `使える tmux のオプションは ${[...TMUX_ARGUMENTS.keys()].join(" と ")} だけです。ほかのオプションでは、DevHub が別のサーバーを向く可能性があります。`;
    case "invalid_id":
      return `識別子は${SLUG_WORDS}にしてください。`;
    case "duplicate_identity":
      return "2 つの項目が同じ識別子です。識別子はそれぞれ一意にしてください。";
    case "reserved_profile_id":
      return `${reservedProfileIdRule()} このプロファイルに別の ID を付けてください。`;
    case "invalid_workspace_path":
      return `フォルダは${HOME_OR_ABSOLUTE_WORDS}で書いてください。`;
    case "invalid_date_template":
      return "日付のパスの角括弧は開きと閉じが対になるようにしてください。括弧内の文字列はそのまま使います。";
    case "invalid_scratch_daily":
      return `日付トークン（YYYY、MM、DD、…。[text] はそのままの文字列）で 1 日 1 フォルダを指す、${ABSOLUTE_OR_BELOW_HOME_WORDS}（例: ${DEFAULT_SCRATCH_DAILY}）です。`;
    case "invalid_project_directory":
      return `${HOME_OR_ABSOLUTE_WORDS}で書いてください。書いたとおりに使います。`;
    case "invalid_resume_message":
      return "使用上限のリセット後に送るメッセージは空にできず、ヌル文字も使えません。";
    case "invalid_orchestrator":
      return `\`[orchestrator]\` のそのキーには、その値を書けません。書けるものは \`/${CONFIG_SKILL_NAME}\` スキルにキーごとにあります。`;
    case "retired_key":
      return "使われなくなったキーです。このキーは削除してください。";
    case "invalid_orchestrator_purpose":
      return `用途に指定できるのは ${PURPOSES.join("、")} だけで、値は GUI で表示するエージェントプロファイルの ID か、その順序付きリストです。Orchestrator は GUI エージェントしか起動しないので、GUI のある種類のプロファイル（${TERMINAL_KINDS} 以外）にしてください。`;
    case "invalid_orchestrator_text":
      return `orchestrator.texts には DevHub が差し込む文面を名前で指定し、それぞれ自身のプレースホルダーだけを使ってください（/${CONFIG_SKILL_NAME} スキルに一覧があります）。`;
    case "ambiguous_date_token":
      return "日付でないフォルダ名は角括弧で囲んでください: `summaries` は `mm` を含むので展開されますが、`[summaries]` ならそのまま使います。";
    case "invalid_exclusion":
      return "除外する名前は単なるフォルダ名です。スラッシュやワイルドカードは使えません。";
    case "invalid_environment_key":
      return ENVIRONMENT_NAME_RULE;
    case "plaintext_secret":
      return `キーを平文で設定に書くことはできません（プロファイルの env や args、[orchestrator] env も同じです）。設定ファイルにも起動のコマンドラインにも平文で残るためです。${secretRuleSentence()}継承したキーを取り除くだけの空の値は書けます。ファイルにすでにあるキーは書かれたまま残し、設定ウインドウでは「${PLAINTEXT_KEPT}」と表示します。設定ウインドウで変更・移動・追加はできません。プロファイルのキーは「${SETTINGS_SECTION_NAMES.Secrets}」のページで devhub://local/cursor-api-key として登録し、${SETTINGS_FILE_NAME} のプロファイルの secret_env に参照で書いてください（設定画面では secret_env を編集しません）: secret_env = { CURSOR_API_KEY = "devhub://local/cursor-api-key" }。Orchestrator の Claude Code には要りません。ほかの場所と同じようにサインインします。`;
    case "plaintext_mark_in_file":
      return `${SETTINGS_FILE_NAME} 自体がここに値として「${PLAINTEXT_KEPT}」を書いています: これは設定ウインドウがキーの代わりに表示する文字列なので、保存時にファイルの値と保持しているキーを区別できません。${SETTINGS_FILE_NAME} でその値を変更し、もう一度保存してください。`;
    case "invalid_profile_secret":
      return 'プロファイルの secret_env は変数をシークレットの参照に対応付けます（例: secret_env = { CURSOR_API_KEY = "devhub://local/cursor-api-key" }）。変数は env か secret_env のどちらか一方に書いてください。';
    case "invalid_ssh":
      return SSH_KEYS_RULE;
    case "invalid_secret_reference":
      return `シークレットの${REFERENCE_FORMS}以前の形（名前だけ）は、コマンドラインの「${MIGRATE_SECRETS}」で参照に書き換えられます。`;

    // Rules no single field owns.
    case "invalid_command":
      return "コマンドソースには少なくとも 1 つの引数（実行するプログラム）が必要です。";
    case "invalid_timeout":
      return WORKSPACE_TIMEOUT_RULE;
    case "invalid_workspace_depth":
      return WORKSPACE_DEPTH_RULE;
    case "invalid_workspace_kind":
      return "ソースはフォルダか Git のチェックアウトのどちらか一方を探し、何も探さないことはできません。";
    case "invalid_profile":
      return "エージェントプロファイルには名前が必要で、引数にヌル文字は使えません。";
    case "invalid_profile_kind":
      return takenSentence(AGENT_PROFILES, code);
    case "invalid_appearance":
      return takenSentence(APPEARANCE, code);
    case "invalid_theme":
      return `テーマ名か ${THEME_PAIR_FORM} です。[themes.<name>] テーブルではすべての色を #rrggbb（または #rgb）で指定し、palette はちょうど ${String(ANSI_COLOURS)} 色です。名前にカンマは使えず、light: や dark: で始めることもできません。`;
    case "invalid_mac_option_is_meta":
      return 'DevHub のターミナルで Option を Meta にするなら `true`、左 Option だけなら `"left"`、しないなら `false` です。';
    case "invalid_language_server":
      return takenSentence(EDITOR, code);
    case "invalid_extension":
      return takenSentence(EXTENSIONS, code);
    case "invalid_voice_model":
      return takenSentence(VOICE, code);
    case "invalid_web_host":
      return `${PHONE_PAGE}は、そのアドレスでは待ち受けられません。`;
    case "invalid_claude":
      return takenSentence(CLAUDE, code);
    case "invalid_cli_default":
      return takenSentence(AGENTS, code);
    case "invalid_ask_command":
      return `各項目はコマンドの先頭の語（例: \`ssh\`、\`git push\`）で、語は空白 1 つで区切り、\`*\` や括弧、引用符は使えません。`;
    case "invalid_string":
      return "その値にヌル文字（NUL）を含めることはできません。";
    case "invalid_keybinding":
      return `\`[[keybindings]]\`: \`keys\` は Vim 記法のキー列（例: \`<D-q><D-j>\`、\`gd\`、\`<C-w>n\`）、\`in\` は場所（\`global\`、領域名、Editor のモード）、\`on\` は OS（${PLATFORMS.map((one) => `\`${one}\``).join("、")}。なければすべて）、\`command\` は DevHub・拡張・\`user:\` のコマンドか Editor の \`${COMMAND_FORMS.editor}\`、\`keys\` です。`;
    case "unknown_command":
      return `DevHub にないコマンドです。${settingsPath("Keyboard")} にすべて一覧しています。`;

    // Things about the file rather than a value in it.
    case "parse":
      return "TOML として正しくないため、設定ファイルを読み込めませんでした。";
    case "invalid_utf8":
      return "正しい UTF-8 でないため、設定ファイルを読み込めませんでした。";
    case "unknown_key":
      return "DevHub が知らないキーです。綴りを確認してください。";
    case "missing_required_field":
      return "そのキーは省略できません。必ず書いてください。";
    case "invalid_type":
      return "そのキーには、違う種類の値が書かれています。";
    case "unsupported_version":
      return "この DevHub が読めないスキーマバージョンが書かれています。";
    case "io":
      return "DevHub の設定ファイルを読み書きできませんでした。";
    case "state_unavailable":
      return "DevHub はそのファイルにアクセスできませんでした。";
    case "serialization":
      return "DevHub はそのファイルに書き込めませんでした。";
    case "unread_content":
      return "その項目には、DevHub が読み取れない内容が書かれています。上書きすると内容がなくなるため、ファイルは変更していません。";
    case "gone":
      return "その項目は、ほかで削除されたか名前が変わったため、もうありません。";
    case "conflict":
      return "設定ファイルが、読み込んだ後に DevHub の外で変更されたため、保存しませんでした。再読み込みすると、その変更の差分が出て、適用するかを選べます。";
  }
}

/**
 * What is said of a key of the settings file that this DevHub does not know,
 * whole: that it has no effect, and that it can go. A retired one's words are
 * its declaration's (`retiredKeysSentences`). Undefined: a key it knows.
 */
export function unknownKeyText(
  diagnostic: Pick<ConfigDiagnostic, "path" | "hint" | "entry"> & {
    readonly code: string;
  },
): string | undefined {
  const { code, hint } = diagnostic;
  if (code === "retired_key") return hint;
  if (code !== "unknown_key") return undefined;
  const path = spelled(diagnostic.path ?? []);
  const entry =
    diagnostic.entry === undefined ? undefined : spelled(diagnostic.entry);
  return entry === undefined
    ? `${path} は、このバージョンの DevHub にない項目なので効果がなく、綴り間違いでなければ削除してかまいません。`
    : `${path} は、このバージョンの DevHub にない項目です。これがあるあいだ ${entry} は使われません。綴り間違いでなければ、${path} を削除すると ${entry} を使えます。`;
}

/** That what holds the key goes with it, where it does; nothing where `unknownKeyText` says so. */
export function wholeEntryText(diagnostic: ConfigDiagnostic): string {
  return diagnostic.entry === undefined ||
    unknownKeyText(diagnostic) !== undefined
    ? ""
    : `${spelled(diagnostic.entry)} ごと使いません。`;
}

/**
 * The entries of `file` DevHub runs without (one at least), for a notice of
 * any window: one, by its key and why; more, the first's key and how many
 * others, each with its why and what can be done where they are listed
 * (`SETTINGS_SECTION_NAMES.Advanced`), which the notice's button shows. No error where
 * each is only a key DevHub does not know.
 */
export function leftOutNotice(
  file: string,
  leftOut: readonly ConfigDiagnostic[],
): Wording {
  const [first, ...others] = leftOut;
  if (first === undefined) throw new Error("leftOutNotice: nothing left out");
  const why =
    others.length > 0
      ? ""
      : `${unknownKeyText(first) ?? diagnosticReason(first)}${wholeEntryText(first)}`;
  return {
    level: leftOut.every(
      (one) => one.entry === undefined && unknownKeyText(one) !== undefined,
    )
      ? "info"
      : "error",
    summary: `${joined(file, "の", spelled(first.path ?? []), others.length === 0 ? "" : othersWords(others.length), "を使っていません")}。`,
    detail: `${why}ほかの設定は使っています。`,
  };
}
