/**
 * What the settings' descriptions and an Agent's instructions list in words
 * of their own, each against the code that holds the list: one added there is
 * to be said here too, and one gone is to go.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { configKeyReferences } from "../../model/configReference.js";
import { figureFenceWords, TEXT_FILES } from "../../model/figures.js";
import {
	PANE_DECLARATION,
	PANE_DECLARATIONS,
} from "../../model/paneCommands.js";
import { TERMINAL_GRANTS } from "../../model/grants.js";
import { GENERAL } from "../../model/configTables/general.js";
import { shippedSources } from "../../model/sourceImports.testKit.js";
import { VERB_CARDS, type VerbCard } from "../../model/verbCards.js";
import type { NotifyKind } from "../shell/agentNotifications.js";
import type { quickReadings } from "../shell/quickReadings.js";
import { RICH_OUTPUT_INSTRUCTIONS } from "./conversation/linkInstructions.js";

const source = (path: string): string =>
	readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

const found = (text: string, pattern: RegExp): string[] =>
	[...new Set([...text.matchAll(pattern)].map((one) => one[1]!))].sort();

/** What the setting whose key ends in `key` means, as its description says. */
function means(key: string): string {
	const one = configKeyReferences().filter((each) => each.key.endsWith(key));
	expect(one.map((each) => each.key)).toHaveLength(1);
	return one[0]!.means;
}

describe("a list the settings' descriptions write by hand", () => {
	it("names every language DevHub registers beside Monaco's", () => {
		const own = /DevHub 自身の (.+?)。/u.exec(
			means("language_servers.*.languages"),
		)?.[1];
		expect(found(own ?? "", /`([a-z][a-z-]*)`/gu)).toEqual(
			found(
				source("editor/monaco/load.ts"),
				/registerLanguage\(\s*\{\s*id: "([^"]+)"/gu,
			),
		);
	});

	it("names every kind of package DevHub installs or refuses", () => {
		const said = means("language_servers.*.package");
		for (const kind of found(
			source("main/languageServers/registry.ts"),
			/^\t\tcase "([a-z]+)":/gmu,
		))
			expect(said).toContain(kind);
	});

	it("says what every condition of a tab's sleep keeps awake", () => {
		const body =
			/\tmayRest\(tab: BrowserTab\): boolean \{([^]*?)\n\t\}\n/u.exec(
				source("main/browser/workspaceBrowser.ts"),
			)?.[1];
		const conditions = /return \(([^]*)\);/u
			.exec(body ?? "")?.[1]
			?.replace(/^\s*\/\/.*$/gmu, "")
			.split(/&&\n/u)
			.map((one) => one.replace(/\s+/gu, " ").trim());
		// What a condition is said as; none: nothing is lost by its passing
		// (no page, one already ended, one still loading or being pictured).
		const said: Readonly<Record<string, string | undefined>> = {
			"hasPage(own)": undefined,
			"own.container === FULL_SESSION": "プライベートコンテナのタブ",
			"own.popupWindow === undefined": "ポップアップが開いているタブ",
			"own.typedIn === undefined": "何かを入力したままのタブ",
			"this.handedOut(own)": "どのペーンにも表示されずに",
			"this.agentOf(own) === undefined": "エージェントが使っているタブ",
			"!own.mux.hasClients()": "エージェントが使っているタブ",
			"!own.mux.guard.locked()": "エージェントが使っているタブ",
			"this.dialogs.of(own) === undefined": "ダイアログか",
			"!this.choosers.has(own.id)": "ファイル選択か",
			"!this.tabList.some( (one) => one.openerId === own.id && one.popupWindow !== undefined, )":
				"ポップアップが開いているタブ",
			'!this.downloads.all().some((one) => one.state === "progressing")':
				"ダウンロードの途中のブラウザのタブ",
			"!contents.isDestroyed()": undefined,
			"!isBlankTab(contents.getURL())": undefined,
			"!contents.isLoading()": undefined,
			"!contents.isCurrentlyAudible()": "音を出しているタブ",
			"!contents.isBeingCaptured()": undefined,
			"!contents.isDevToolsOpened()": "開発者ツールを開いたタブ",
		};
		expect([...(conditions ?? [])].sort()).toEqual(Object.keys(said).sort());
		for (const words of Object.values(said))
			if (words !== undefined)
				expect(means("browser.sleep_minutes")).toContain(words);
	});

	it("says every occasion of a desktop notification", () => {
		const { means: meant, row } = GENERAL.keys.notify_on_idle;
		const ofAnAgent: Readonly<Record<NotifyKind, string>> = {
			finished: "終わったか",
			cut: "途中で切れたか",
			waiting: "助けを求めたとき",
			background: "バックグラウンドの作業が",
		};
		// Every place that tells the person by the setting, as the text says it.
		const told: Readonly<Record<string, string>> = {
			"main/shell/systemNotifications.ts #tellOfEscalation":
				"エスカレーションが届いたか",
			"main/shell/appController.ts troubleRaised": "困りごとが上がったとき",
			"main/shell/systemNotifications.ts tellAway":
				"ほかのアプリにいるあいだに DevHub が質問するか、したことが失敗したとき",
		};
		const calls = shippedSources().flatMap(({ path, text }) =>
			[...text.matchAll(/\.tellPerson\(/gu)].map(({ index }) => {
				const before = text.slice(0, index);
				const within = [
					...before.matchAll(/^\t+(#?\w+)(?:\(.*\): void|: \(.*\) =>) \{$/gmu),
				].at(-1)?.[1];
				return `${path} ${within ?? "?"}`;
			}),
		);
		expect(calls.sort()).toEqual(
			[
				...Object.keys(told),
				"main/shell/systemNotifications.ts #tellOfAgent",
			].sort(),
		);
		for (const words of [...Object.values(ofAnAgent), ...Object.values(told)])
			expect(`${meant}${row.help}`).toContain(words);
	});

	it("says every use of the quick_text profile", () => {
		const uses: Record<
			Exclude<keyof ReturnType<typeof quickReadings>, "screener">,
			readonly string[]
		> = {
			relatedEscalations: ["言葉での答えが関わるもの"],
			summarize: ["メンバーの長い番を判断する", "ワークフローのどの状態"],
			troubleReading: ["なぜうまくいかなかったか"],
			troubleSame: ["もう開いているものと同じか"],
			wordsReading: ["マスター宛てのもの"],
			memoryReading: ["リーダーの記憶に残すこと"],
		};
		const said = means("purposes.quick_text");
		for (const words of Object.values(uses).flat())
			expect(said).toContain(words);
	});
});

describe("a list written by hand for an Agent or the person", () => {
	it("names every fence and file a conversation draws", () => {
		const said = RICH_OUTPUT_INSTRUCTIONS;
		for (const word of [
			...figureFenceWords(true),
			...figureFenceWords(false),
			...Object.keys(TEXT_FILES),
		])
			expect(said).toContain(`\`\`\`${word}`);
		for (const [extension] of Object.values(TEXT_FILES))
			expect(said).toContain(extension);
	});

	it("names every grant of a terminal in `pane access`", () => {
		const said = PANE_DECLARATION.signatures?.find(({ positionals }) =>
			JSON.stringify(positionals).includes('"access"'),
		)?.title;
		for (const grant of TERMINAL_GRANTS) expect(said).toContain(`--${grant}`);
	});

	it("names no `devhub --tell` command there is not", () => {
		const spelled = Object.values(VERB_CARDS).map((card) => card.spelled);
		const declared = PANE_DECLARATIONS.map((one) => one.name);
		const unknown = shippedSources().flatMap(({ path, text }) =>
			[
				...text.matchAll(
					/devhub --tell (?:--json )?([a-z][a-z-]*(?: [a-z][a-z-]*)*)/gu,
				),
			]
				.map((one) => one[1]!)
				.filter(
					(said) =>
						!declared.some((one) => said.split(" ")[0] === one) &&
						// The verb with what follows it, or a noun its verbs begin with.
						!spelled.some(
							(one) =>
								`${said} `.startsWith(`${one} `) ||
								`${one} `.startsWith(`${said} `),
						),
				)
				.map((said) => `${path}: ${said}`),
		);
		expect(unknown).toEqual([]);
	});

	it("gives no `devhub --tell` command a flag it does not take", () => {
		// The longest first: `task new` before `task`.
		const cards = (Object.values(VERB_CARDS) as readonly VerbCard[])
			.flatMap((card) =>
				// Those of `pane` and `term` are read by their own reader.
				"takes" in card && card.takes.own !== true
					? [
							{
								spelled: card.spelled,
								flags: [
									"json",
									"help",
									...(card.takes.flags ?? []).map((one) => one.name),
								],
							},
						]
					: [],
			)
			.sort((a, b) => b.spelled.length - a.spelled.length);
		const typed = shippedSources().flatMap(({ path, text }) =>
			// Up to what is no part of a command: a bracket, another after `/`,
			// a sentence's own words. A quoted word after a space is its value.
			[
				...text.matchAll(
					/devhub --tell (?:--json )?([a-z](?:(?<=[ =])\\?"[^"\n]*"|<[^<>\n]*>|\$?\{[^{}\n]*\}|[\w .:=[\]-])*)/gu,
				),
			].flatMap(([, line]) => {
				const card = cards.find((one) =>
					`${line!} `.startsWith(`${one.spelled} `),
				);
				if (card === undefined) return [];
				return found(line!, /(?<![\w-])--([a-z][a-z-]*)/gu).map((flag) => ({
					said: `${path}: ${card.spelled} --${flag}`,
					takes: card.flags.includes(flag),
				}));
			}),
		);
		// It reads the flags the texts type, not none of them.
		expect(typed.length).toBeGreaterThan(100);
		expect(typed.filter((one) => !one.takes).map((one) => one.said)).toEqual(
			[],
		);
	});
});
