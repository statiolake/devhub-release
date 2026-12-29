/**
 * `/devhub-config`: the skill that teaches an Agent every DevHub setting, so
 * it can read and edit the person's `settings.toml` for them — which is how
 * the person mostly changes settings, more than through the Settings window.
 *
 * Generated, never hand-written: the keys, types, defaults and examples are
 * `model/configReference.ts` (held to the parser by its test), the keys
 * and words refused by name are the parser's own (`retiredLines`), and the permissions with their strictest values
 * are the parser's own list (`closedPermissions`). It is
 * written beside `/devhub` in the same skill root on every start
 * (`writeDevhubSkill`), so every Claude Agent DevHub starts on this machine
 * has it through the same `--add-dir`, and a Codex GUI thread is pointed at it
 * (`codexDevhubInstructions`). `devhub --tell skill --config` prints it.
 */

import { STATE_FILE } from "../../model/stateFile.js";
import { THEMES } from "../../model/configTables/themes.js";
import {
	DEFAULT_PROFILE,
	PROFILE_ENVIRONMENT_VARIABLE,
	profileLocations,
} from "../../model/profile.js";
import { CONFIG_SKILL_NAME } from "../../model/skillFile.js";
import { RELOAD_LABEL } from "../../model/pendingChange.js";
import { closedPermissions } from "../../model/configPermissions.js";
import { retiredLines } from "../../model/retiredKeys.js";
import {
	CONFIG_REFERENCE,
	type ConfigKeyReference,
} from "../../model/configReference.js";
import { injectedTextsDoc } from "../../model/injectedTexts.js";
import {
	INIT_OPTIONS_SECTION_IS,
	SERVER_OPTIONS_WRITTEN,
} from "../../model/configTables/editor.js";
import {
	SETTINGS_SECTION_NAMES,
	REMOVE_ENTRY_LABEL,
} from "../../model/settingsSections.js";
import {
	SETTINGS_FILE_NAME,
	USER_SETTINGS,
} from "../../model/workspaceSettings.js";
import { USER_COMMANDS_FILE } from "../../model/keybindings.js";
import {
	configPathsIn,
	RETIRED_CONFIG_FILES,
} from "../../model/configPaths.js";

/** What a key's line ends with whose value is one machine's. */
const THIS_MACHINE_ONLY = "(このマシン)";

/** When it is for: in its own frontmatter, which Claude is shown, and in the pointer Codex is given. */
export const CONFIG_SKILL_WHEN = `DevHub の設定 (${SETTINGS_FILE_NAME}。テーマ、フォント、エージェントのプロファイル、Smart Button、Orchestrator、キー割り当て…) を変える・説明する・確かめるよう頼まれたとき`;

function keyLine(entry: ConfigKeyReference, section: string): string {
	const name = entry.key.startsWith(`${section}.`)
		? entry.key.slice(section.length + 1)
		: entry.key.startsWith(`${section}[].`)
			? entry.key.slice(section.length + 3)
			: entry.key;
	const fallback =
		entry.default === undefined ? "" : `。既定 \`${entry.default}\``;
	return `- \`${name} = ${entry.example}\` ${entry.type}${fallback}。${entry.means}${entry.machine === true ? ` ${THIS_MACHINE_ONLY}` : ""}`;
}

/** The section's own prefix, for shortening its keys' names: its first key's table. */
function sectionPrefix(keys: readonly ConfigKeyReference[]): string {
	const first = keys[0]?.key ?? "";
	if (first.includes("[].")) return first.split("[].")[0] ?? "";
	return first.split(".").slice(0, -1).join(".");
}

/** The settings file of `profile`, as a person writes the path. */
const settingsOf = (profile: string): string =>
	configPathsIn(profileLocations(profile, "~", {}).configDirectory).file;

export function configSkillText(cli: string): string {
	const sections = CONFIG_REFERENCE.map((section) => {
		const prefix = sectionPrefix(section.keys);
		return [
			`### ${section.header}${section.docs === undefined ? "" : ` (${section.docs})`}`,
			...(section.note === undefined ? [] : [section.note]),
			...section.keys.map((entry) => keyLine(entry, prefix)),
		].join("\n");
	});
	const retired = Object.keys(RETIRED_CONFIG_FILES)
		.map((name) => `\`${name}\``)
		.join(" や ");
	return `---
name: ${CONFIG_SKILL_NAME}
description: DevHub のすべての設定 - ${SETTINGS_FILE_NAME} のキー (セクション、型、取れる値、既定、例)、名前で断るキーとその置き換え、ファイルの場所、編集後の確かめ方。マスターに ${CONFIG_SKILL_WHEN}に使う。
---

# /${CONFIG_SKILL_NAME} - DevHub の設定

## ファイル

- \`${settingsOf(DEFAULT_PROFILE)}\` (\`$XDG_CONFIG_HOME\` があれば \`$XDG_CONFIG_HOME/devhub/\`。既定でない DevHub プロファイル \`${PROFILE_ENVIRONMENT_VARIABLE}=<p>\` は \`${settingsOf("<p>")}\` を読む)。DevHub 自身の設定ファイルはこれだけで、重ね合わせはない。古い ${retired} は読まない。書かない。
- 知らないキーや受け付けない値は、その項目だけを使わずに言う (通知は件数を言い、キーと理由は設定ウインドウの「${SETTINGS_SECTION_NAMES.Advanced}」に出る)。ほかの項目はそのまま使う。プロファイルなど [[...]] の要素は、そのどれかのキーが悪ければ要素ごと使わない。許可にあたるキーは別で、キーやそれを含む表が読み取れないあいだは、デフォルトではなく、いちばん厳しい値にする (${closedPermissions()})。DevHub は保存した編集をすぐ読むが、適用はしない: 設定が変わる編集は、マスターが DevHub の通知 (か設定ウインドウ) で差分を見て「${RELOAD_LABEL}」を押すまで待ち、それまで DevHub はこれまでの設定で動く。TOML として読めないファイルなら最後に使っていた設定のまま動く (起動時ならデフォルト。ただし、許可にあたるキーは同じく、いちばん厳しい値)。使えない項目は書かれたままファイルに残り、DevHub からの書き込み (設定ウインドウの保存など) を妨げない: 書き込みは変えたところだけを変え、使えない項目が消えるのは、マスターがそのキーに値を設定したとき、設定ウインドウで「${REMOVE_ENTRY_LABEL}」を押したとき、その画面をデフォルトに戻したときだけ。読み取れない値の代わりに中身のある表やリストが書かれている項目へは、値を設定しても上書きせずに断る: 残すものを移してから「${REMOVE_ENTRY_LABEL}」する。TOML として読めないファイルへの書き込みだけは断る。
- 言語サーバーに伝えるもの (サーバーのオプション) はここにはない: ${SERVER_OPTIONS_WRITTEN}。ここの \`[editor.language_servers.<name>]\` はサーバーの動かし方 (\`command\`、\`languages\`、\`root_markers\`、\`init_options_section\`: ${INIT_OPTIONS_SECTION_IS}) を言う。
- テーマは同じファイルの \`${THEMES.header}\` の表 (${THEMES.docs})。実行時の状態 (DevHub のユーザーデータの \`${STATE_FILE}\`) は DevHub のもの: 手で編集しない。

## 編集する

- マスターのためにファイルを自分で編集する: DevHub がひとりでに書き換えることはない。書くのは、ファイルがないときの起動 (設定は何も書かず、版とコメントだけ) と、マスターが DevHub の中で設定を変えたとき (設定ウインドウの保存、会話の既定のモデルの選択など。変えたキーだけを書き、コメントと順序を保つ。裏で変わったファイルは上書きしない) だけ。
- まずヘッダーのコメントも含めてファイルを読む: 設定ファイルがほかから生成されている (マスターの dotfiles など) なら、生成されたファイルではなく元を編集する。そう書いたヘッダーがないか確かめる。
- 頼まれたキーだけを変え、コメントと順序を保つ。ファイルにないキーは既定のまま動いている (既定は下の一覧に)。既定に戻すには、キーを消すか、既定の値を書く。
- 編集しただけでは設定は変わらない。確かめたあと、マスターに「DevHub の通知に差分が出ているので、よければ「${RELOAD_LABEL}」を押してください」と伝える。隣の \`${USER_SETTINGS}\` と \`${USER_COMMANDS_FILE}\` も同じ。
- それから必ず確かめる:

      "${cli}" --tell settings check                 # DevHub が読むとおりに ${SETTINGS_FILE_NAME} と ${USER_SETTINGS} を
      "${cli}" --tell settings check --workspace W   # ...とワークスペース W 自身の設定ファイルを
      "${cli}" --tell settings check --file PATH     # 名前で 1 つのファイルを
      "${cli}" --tell settings check --file DRAFT --as ${SETTINGS_FILE_NAME}   # 下書きを、なる予定のファイルとして

  どのファイルも DevHub と同じに読み、OK、断り (キーか行、なぜか、何なら書けるか)、または採られないものを出す。断られるか採られないものがあれば 0 以外で終わる。OK になるまで直して実行し直す。

## キー

キーごとに 1 行: \`key = 例\`、型と取れる値、既定 (なし: 未設定)、意味。「${THIS_MACHINE_ONLY}」: 1 台のマシンでだけ正しいパスやプログラム。\`[[...]]\` は表の配列で、1 項目に 1 つ。

${sections.join("\n\n")}

## 差し込み文面 (\`[orchestrator.texts]\`)

名前 ({プレースホルダー}): 何か。既定。

${injectedTextsDoc()}

## 名前で断るキー

これを書いても、知らないキーと同じくそのキーだけが使われず、移った先かなくなった理由を言う (ほかの設定は使われる)。消して、置き換えたものを使う。

${retiredLines()
	.map((line) => `- ${line}`)
	.join("\n")}
`;
}
