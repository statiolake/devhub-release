/**
 * `/devhub-config`: the skill that teaches an Agent every DevHub setting, so
 * it can read and edit the person's `settings.toml` for them — which is how
 * the person mostly changes settings, more than through the Settings window.
 *
 * Generated, never hand-written: the keys, types, defaults and examples are
 * `model/configReference.ts` (held to the parser by its test), the keys
 * refused by name are the parser's own `REFUSED_KEYS` and
 * `RETIRED_EVENT_TYPES`. It is
 * written beside `/devhub` in the same skill root on every start
 * (`writeDevhubSkill`), so every Claude Agent DevHub starts on this machine
 * has it through the same `--add-dir`, and a Codex GUI thread is pointed at it
 * (`codexDevhubInstructions`). `devhub --tell skill --config` prints it.
 */

import { REFUSED_KEYS, retiredKeySentences } from "../../model/config.js";
import {
	CONFIG_REFERENCE,
	type ConfigKeyReference,
} from "../../model/configReference.js";
import { RETIRED_EVENT_TYPES } from "../../model/orchestratorSettings.js";
import { injectedTextsDoc } from "../../model/injectedTexts.js";
import { settingsFilesWhere } from "../../model/workspaceSettings.js";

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
	const retired = [
		...Object.keys(REFUSED_KEYS).map((key) => `- ${retiredKeySentences(key)}`),
		...Object.entries(RETIRED_EVENT_TYPES).map(
			([type, replacement]) =>
				`- \`orchestrator.events\` のパターン \`${type}\`: ${replacement}`,
		),
	];
	return `---
name: ${CONFIG_SKILL_NAME}
description: DevHub のすべての設定 - settings.toml のキー (セクション、型、取れる値、既定、例)、名前で断るキーとその置き換え、ファイルの場所、編集後の確かめ方。マスターが DevHub の設定 (テーマ、フォント、エージェントのプロファイル、Smart Button、Orchestrator、キー割り当て…) を変える・説明する・確かめるよう頼んだときに使う。
---

# /devhub-config - DevHub の設定

## ファイル

- \`~/.config/devhub/settings.toml\` (\`$XDG_CONFIG_HOME\` があれば \`$XDG_CONFIG_HOME/devhub/\`。既定でない DevHub プロファイル \`DEVHUB_PROFILE=<p>\` は \`~/.config/devhub-<p>/settings.toml\` を読む)。DevHub 自身の設定ファイルはこれだけで、重ね合わせはない。古い \`settings.local.toml\` や \`config.toml\` は読まない。書かない。
- 知らないキーや受け付けない値は、その項目だけを使わずに言う (キーと理由が通知とウインドウに出る)。ほかの項目はそのまま使う。プロファイルなど [[...]] の要素は、そのどれかのキーが悪ければ要素ごと使わない。DevHub は保存した編集をすぐ読み、TOML として読めないファイルなら最後に読めた設定 (起動時ならデフォルト) のまま動く。どちらでもファイルは書き換えず、使えない項目が残っているあいだは DevHub からの書き込み (設定ウインドウの保存など) を断る。
- 言語サーバーに伝えるもの (VS Code の設定を TOML のキーで: \`rust-analyzer.check.command = "clippy"\`、\`[gopls]\`。引用した \`"a.b"\` は 1 つのキーで、どの設定も指さない) はここにはない: 設定ツリー、${settingsFilesWhere()} にある。ここの \`[editor.language_servers.<name>]\` はサーバーの動かし方 (\`command\`、\`languages\`、\`root_markers\`、\`init_options_section\`: ツリーのうち \`initializationOptions\` として渡すセクション) を言う。そこに \`init_options\` や \`settings\` のキーを書くと断る。
- テーマは同じファイルの \`[themes."<name>"]\` の表 (docs/themes.md)。実行時の状態 (DevHub のユーザーデータの \`state.json\`) は DevHub のもの: 手で編集しない。

## 編集する

- マスターのためにファイルを自分で編集する: DevHub がひとりでに書き換えることはない。書くのは最初の起動 (既定) と、マスターが設定ウインドウで保存したとき (コメントと順序を保ち、裏で変わったファイルは上書きしない) だけ。
- まずヘッダーのコメントも含めてファイルを読む: 設定ファイルがほかから生成されている (マスターの dotfiles など) なら、生成されたファイルではなく元を編集する。そう書いたヘッダーがないか確かめる。
- 頼まれたキーだけを変え、コメントと順序を保つ。既定にするにはキーを書かない。
- それから必ず確かめる:

      "${cli}" --tell settings check                 # DevHub が読むとおりに settings.toml と editor-settings.toml を
      "${cli}" --tell settings check --workspace W   # ...とワークスペース W 自身の設定ファイルを
      "${cli}" --tell settings check --file PATH     # 名前で 1 つのファイルを
      "${cli}" --tell settings check --file DRAFT --as settings.toml   # 下書きを、なる予定のファイルとして

  どのファイルも DevHub と同じに読み、OK、断り (コード、キー、行)、または採られないものを出す。断られるか採られないものがあれば 0 以外で終わる。OK になるまで直して実行し直す。

## キー

キーごとに 1 行: \`key = 例\`、型と取れる値、既定 (なし: 未設定)、意味。「(このマシン)」: 1 台のマシンでだけ正しいパスやプログラム。\`[[...]]\` は表の配列で、1 項目に 1 つ。

${sections.join("\n\n")}

## 差し込み文面 (\`[orchestrator.texts]\`)

名前 ({プレースホルダー}): 何か。既定。

${injectedTextsDoc()}

## 名前で断るキー

これを書いても、知らないキーと同じくそのキーだけが使われず、移った先かなくなった理由を言う (ほかの設定は使われる)。消して、置き換えたものを使う。

${retired.join("\n")}
`;
}
