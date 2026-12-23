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

import { closedPermissions } from "../../model/configPermissions.js";
import { retiredLines } from "../../model/retiredKeys.js";
import {
	CONFIG_REFERENCE,
	type ConfigKeyReference,
} from "../../model/configReference.js";
import { injectedTextsDoc } from "../../model/injectedTexts.js";
import { settingsFilesWhere } from "../../model/workspaceSettings.js";
import { SETTINGS_SECTION_NAMES } from "../../model/settingsSections.js";

export const CONFIG_SKILL_NAME = "devhub-config";

function keyLine(entry: ConfigKeyReference, section: string): string {
	const name = entry.key.startsWith(`${section}.`)
		? entry.key.slice(section.length + 1)
		: entry.key.startsWith(`${section}[].`)
			? entry.key.slice(section.length + 3)
			: entry.key;
	const fallback =
		entry.default === undefined ? "" : `。既定 \`${entry.default}\``;
	return `- \`${name} = ${entry.example}\` ${entry.type}${fallback}。${entry.means}${entry.machine === true ? " (このマシン)" : ""}`;
}

/** The section's own prefix, for shortening its keys' names: its first key's table. */
function sectionPrefix(keys: readonly ConfigKeyReference[]): string {
	const first = keys[0]?.key ?? "";
	if (first.includes("[].")) return first.split("[].")[0] ?? "";
	return first.split(".").slice(0, -1).join(".");
}

export function configSkillText(cli: string): string {
	const sections = CONFIG_REFERENCE.map((section) => {
		const prefix = sectionPrefix(section.keys);
		return [
			`### ${section.header}${section.docs === undefined ? "" : ` (${section.docs})`}`,
			...(section.note === undefined ? [] : [section.note]),
			...section.keys.map((entry) => keyLine(entry, prefix)),
		].join("\n");
	});
	return `---
name: ${CONFIG_SKILL_NAME}
description: DevHub のすべての設定 - settings.toml のキー (セクション、型、取れる値、既定、例)、名前で断るキーとその置き換え、ファイルの場所、編集後の確かめ方。マスターが DevHub の設定 (テーマ、フォント、エージェントのプロファイル、Smart Button、Orchestrator、キー割り当て…) を変える・説明する・確かめるよう頼んだときに使う。
---

# /devhub-config - DevHub の設定

## ファイル

- \`~/.config/devhub/settings.toml\` (\`$XDG_CONFIG_HOME\` があれば \`$XDG_CONFIG_HOME/devhub/\`。既定でない DevHub プロファイル \`DEVHUB_PROFILE=<p>\` は \`~/.config/devhub-<p>/settings.toml\` を読む)。DevHub 自身の設定ファイルはこれだけで、重ね合わせはない。古い \`settings.local.toml\` や \`config.toml\` は読まない。書かない。
- 知らないキーや受け付けない値は、その項目だけを使わずに言う (通知は件数を言い、キーと理由は設定ウインドウの「${SETTINGS_SECTION_NAMES.Advanced}」に出る)。ほかの項目はそのまま使う。プロファイルなど [[...]] の要素は、そのどれかのキーが悪ければ要素ごと使わない。許可にあたるキーは別で、キーやそれを含む表が読み取れないあいだは、既定ではなくいちばん厳しい値にする (${closedPermissions()})。DevHub は保存した編集をすぐ読むが、適用はしない: 設定が変わる編集は、マスターが DevHub の通知 (か設定ウインドウ) で差分を見て「再読み込み」を押すまで待ち、それまで DevHub はこれまでの設定で動く。TOML として読めないファイルなら最後に使っていた設定のまま動く (起動時ならデフォルト。ただし、許可にあたるキーは同じく、いちばん厳しい値)。使えない項目は書かれたままファイルに残り、DevHub からの書き込み (設定ウインドウの保存など) を妨げない: 書き込みは変えたところだけを変え、使えない項目が消えるのは、マスターがそのキーに値を設定したとき、設定ウインドウで「削除」を押したとき、その画面をデフォルトに戻したときだけ。読み取れない値の代わりに中身のある表やリストが書かれている項目へは、値を設定しても上書きせずに断る: 残すものを移してから「削除」する。TOML として読めないファイルへの書き込みだけは断る。
- 言語サーバーに伝えるもの (VS Code の設定を TOML のキーで: \`rust-analyzer.check.command = "clippy"\`、\`[gopls]\`。引用した \`"a.b"\` は 1 つのキーで、どの設定も指さない) はここにはない: 設定ツリー、${settingsFilesWhere()} にある。ここの \`[editor.language_servers.<name>]\` はサーバーの動かし方 (\`command\`、\`languages\`、\`root_markers\`、\`init_options_section\`: ツリーのうち \`initializationOptions\` として渡すセクション) を言う。そこに \`init_options\` や \`settings\` のキーを書くと断る。
- テーマは同じファイルの \`[themes."<name>"]\` の表 (docs/themes.md)。実行時の状態 (DevHub のユーザーデータの \`state.json\`) は DevHub のもの: 手で編集しない。

## 編集する

- マスターのためにファイルを自分で編集する: DevHub がひとりでに書き換えることはない。書くのは、ファイルがないときの起動 (設定は何も書かず、版とコメントだけ) と、マスターが設定ウインドウで保存したとき (変えたキーだけを書き、コメントと順序を保つ。裏で変わったファイルは上書きしない) だけ。
- まずヘッダーのコメントも含めてファイルを読む: 設定ファイルがほかから生成されている (マスターの dotfiles など) なら、生成されたファイルではなく元を編集する。そう書いたヘッダーがないか確かめる。
- 頼まれたキーだけを変え、コメントと順序を保つ。ファイルにないキーは既定のまま動いている (既定は下の一覧に)。既定に戻すには、キーを消すか、既定の値を書く。
- 編集しただけでは設定は変わらない。確かめたあと、マスターに「DevHub の通知に差分が出ているので、よければ「再読み込み」を押してください」と伝える。隣の \`editor-settings.toml\` と \`commands.ts\` も同じ。
- それから必ず確かめる:

      "${cli}" --tell settings check                 # DevHub が読むとおりに settings.toml と editor-settings.toml を
      "${cli}" --tell settings check --workspace W   # ...とワークスペース W 自身の設定ファイルを
      "${cli}" --tell settings check --file PATH     # 名前で 1 つのファイルを
      "${cli}" --tell settings check --file DRAFT --as settings.toml   # 下書きを、なる予定のファイルとして

  どのファイルも DevHub と同じに読み、OK、断り (キーか行、なぜか、何なら書けるか)、または採られないものを出す。断られるか採られないものがあれば 0 以外で終わる。OK になるまで直して実行し直す。

## キー

キーごとに 1 行: \`key = 例\`、型と取れる値、既定 (なし: 未設定)、意味。「(このマシン)」: 1 台のマシンでだけ正しいパスやプログラム。\`[[...]]\` は表の配列で、1 項目に 1 つ。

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
