import { joined } from "../../model/japaneseSpacing.js";
import { cutTo, NAME_CHARS } from "../../model/cutText.js";
import { goesUp } from "../../model/pathNames.js";
import { shellQuote } from "../../model/shellQuote.js";
import { unseenSpelled } from "../../model/unseenCharacters.js";
import type {
	ExtensionAsk,
	ExtensionAskItem,
} from "../../model/extensions/status.js";
import type {
	Capability,
	PartRole,
} from "../../../../../packages/extension-api/devhub.js";
import {
	capabilitiesAsked,
	effectiveCapabilities,
	HOST_SENSITIVE,
	type ApprovedCapabilities,
} from "../../model/extensions/capabilities.js";
import {
	EXTENSION_DIRECTORY,
	type ExtensionManifest,
	GIT_DIRECTORIES,
	NODE_PROGRAM,
	PART_ROLES,
	type PartManifest,
	type ServerDeclaration,
	WORKSPACE_FOLDER,
} from "../../model/extensions/manifest.js";
import type { LockEntry } from "./lock.js";
import { isWithin, pathBelow } from "../../model/pathWithin.js";

/**
 * What the lock approved for this version; `null` when that does not cover
 * every part's capabilities.
 */
export function approvedFor(
	entry: LockEntry | undefined,
	manifest: ExtensionManifest,
): ApprovedCapabilities | null {
	const approved = entry?.approved;
	if (approved === undefined) return null;
	const asks = capabilitiesAsked(manifest);
	for (const role of PART_ROLES) {
		const given = approved[role] ?? [];
		if (!(asks[role] ?? []).every((capability) => given.includes(capability)))
			return null;
	}
	return approved;
}

const CAPABILITY_WORDS: Readonly<Record<Capability, string>> = {
	"ui.read":
		"アクティブなエディタ（ワークスペースのフォルダにあるファイルだけ）とワークスペースの情報、テーマ、エージェントの一覧を読む",
	"ui.notify": "通知を表示",
	"ui.ask": "クイックピックで選択や入力を求める",
	page: "自分のページを表示",
	"editor.read": "ワークスペースのフォルダにあるファイルのバッファを読む",
	"editor.write": "ワークスペースのフォルダにあるファイルを開く・編集する",
	terminal: "ワークスペースのターミナルでコマンドを実行",
	layout:
		"ペーンを並べ替える・開く・閉じる、開いているものの名前（ターミナルやページの題）を見る（コマンドは実行しない）",
	languages:
		"次の言語サーバーを使う（その言語でマスターが開いたファイルは、ワークスペースのフォルダの外のものも、サーバーとフックが本文を見る）",
	"clipboard.write": `このマシンのクリップボードに書き込む`,
	"browser.open": `このマシンのブラウザで URL を開く`,
	links: "エージェントの横で開かれるファイルリンクを受け取る",
	"settings.read": "ワークスペースのエディタ設定を読む",
	"settings.write": "ワークスペースのエディタ設定を書き込む",
	workspaces: "ほかのワークスペースの一覧を見て操作する",
	"workspaces.attach": "ワークスペースをコンテナーにアタッチする",
	"agents.send": "エージェントにマスターの言葉として送る",
	"links.open": "devhub: リンクを DevHub の中で開く",
	"browser.pick": "ブラウザのページの要素を選んでもらう",
	"clipboard.read": `このマシンのクリップボードを読む`,
	secrets:
		"設定で次の名前に割り当てた秘密情報を読む、DevHub に保存したものは書き換える",
	"host.fs": "このマシンの次のファイルを扱う",
	"host.exec":
		"このマシン、またはパートが動く場所の外で次のプログラムを実行（引数は拡張機能が決める）",
	"host.net": "このマシンから次の送信先に接続",
};

const RUNS: Readonly<Record<PartRole, string>> = {
	ui: "このマシンで動く",
	machine: "ワークスペースのマシン（SSH ならそのホスト）で動く",
	toolchain: "ワークスペースのコンテナー（なければそのマシン）で動く",
};

/** `${extension}/bin/<os-arch>/<name>`: one binary the asset ships per platform. */
const BUNDLED_BINARY = /^\$\{extension\}\/bin\/[^/]+\/(.+)$/u;

/**
 * A word of the manifest as it is written there, set apart from the words
 * around it: one with a space or anything but ASCII is in quotes, so that none
 * reads as DevHub's own sentence going on.
 */
function given(word: string): string {
	return /^[!-~]+$/u.test(word) ? word : unseenSpelled(shellQuote(word));
}

function placeWords(path: string): string {
	if (path === GIT_DIRECTORIES) return "ワークスペースの Git のフォルダ";
	for (const [start, folder, inside] of [
		[WORKSPACE_FOLDER, "ワークスペースのフォルダ", "ワークスペースの"],
		[EXTENSION_DIRECTORY, "拡張機能のフォルダ", "同梱の"],
	] as const) {
		const below = pathBelow(path, start);
		if (below === undefined) continue;
		if (below === "") return folder;
		// Not inside it, however it starts.
		return goesUp(below)
			? `${folder}から見た ${given(below)}`
			: `${inside} ${given(below)}`;
	}
	return given(path);
}

function fsWords(fs: {
	readonly read: readonly string[];
	readonly write: readonly string[];
}): string[] {
	return [
		...fs.read.map((path) => joined(placeWords(path), "を読む")),
		...fs.write.map((path) => joined(placeWords(path), "に書き込む")),
	];
}

function execWords(programs: readonly string[]): ExtensionAskItem[] {
	const bundled = new Map<string, string[]>();
	const others: string[] = [];
	for (const program of programs) {
		const name = goesUp(program)
			? undefined
			: BUNDLED_BINARY.exec(program)?.[1];
		if (name === undefined) others.push(program);
		else bundled.set(name, [...(bundled.get(name) ?? []), program]);
	}
	return [
		...[...bundled].map(([name, paths]) => {
			const text = joined("同梱バイナリ", given(name), "を実行");
			return paths.length === 1
				? { text }
				: {
						text: `${text}（${String(paths.length)} プラットフォーム）`,
						details: paths.map(placeWords),
					};
		}),
		...others.map((program) => ({
			text: joined(placeWords(program), "を実行"),
		})),
	];
}

const serverName = ({ id }: ServerDeclaration): string => `サーバー ${id}`;

function serverItem(server: ServerDeclaration): ExtensionAskItem {
	// Whole: what a program is told to do is as much of it as its name.
	const command = server.command
		.map((word) =>
			word === NODE_PROGRAM
				? "Node"
				: isWithin(word, EXTENSION_DIRECTORY)
					? placeWords(word)
					: given(word),
		)
		.join(" ");
	const start = `${serverName(server)} を起動`;
	const { package: installed, version, initOptionsSection: section } = server;
	const options = (name: string, value: object) =>
		Object.keys(value).length === 0
			? []
			: [`${name}: ${unseenSpelled(JSON.stringify(value))}`];
	return {
		text: command === "" ? start : `${start}（${command}）`,
		details: [
			`対象の言語: ${server.languages.map((one) => (one === "*" ? "すべて" : given(one))).join("、")}`,
			...(installed === undefined
				? []
				: [
						joined(
							"DevHub がインストールするパッケージ:",
							given(installed),
							version === undefined ? "" : given(version),
						),
					]),
			...(section === undefined
				? []
				: [
						`サーバーに渡すエディタ設定: ${section === "" ? "すべて" : given(section)}`,
					]),
			...options("初期化オプション", server.initializationOptions),
			...options("サーバーの設定", server.settings),
		],
	};
}

/** What a capability is held to by the rest of the manifest, all of it. */
function reachOf(
	capability: Capability,
	manifest: ExtensionManifest,
	role: PartRole,
	part: PartManifest,
): readonly string[] {
	switch (capability) {
		case "host.fs":
			return fsWords(part.host?.fs ?? { read: [], write: [] });
		case "host.exec":
			return [
				...execWords(part.host?.exec ?? []).map(({ text }) => text),
				// Started on this Mac, which is what makes it this capability's.
				...(role === "ui"
					? part.servers.map((server) => `${serverName(server)} を起動`)
					: []),
			];
		case "host.net":
			return part.host?.net.map(given) ?? [];
		case "languages":
			return part.servers.map(serverName);
		case "secrets":
			return manifest.secrets
				.filter((secret) => secret.part === role)
				.map(
					({ slot, description }) =>
						`${given(slot)}: ${unseenSpelled(description)}`,
				);
		default:
			return [];
	}
}

export function asks(manifest: ExtensionManifest): ExtensionAsk[] {
	return PART_ROLES.flatMap((role) => {
		const part = manifest.parts[role];
		if (part === undefined) return [];
		const capabilities = effectiveCapabilities(role, part).map(
			(capability): ExtensionAskItem => {
				const details = reachOf(capability, manifest, role, part);
				return {
					text:
						role !== "ui" && HOST_SENSITIVE.has(capability)
							? `${CAPABILITY_WORDS[capability]}（リモートホストでは個別の許可が必要）`
							: CAPABILITY_WORDS[capability],
					capability,
					...(details.length === 0 ? {} : { details }),
				};
			},
		);
		const node = part.node;
		const flags: readonly ExtensionAskItem[] =
			node === undefined
				? []
				: [
						...fsWords(node.fs).map((text) => ({ text })),
						...execWords(node.exec),
						...(node.worker ? [{ text: "Worker を起動" }] : []),
						...(node.net
							? [{ text: "ネットワークを使う（実行時には制限されない）" }]
							: []),
					];
		const items = [...capabilities, ...flags, ...part.servers.map(serverItem)];
		return [
			{
				role,
				runs: RUNS[role],
				items:
					items.length === 0
						? [{ text: "自身の拡張機能以外には何もなし" }]
						: items,
			},
		];
	});
}

/**
 * What the extension calls itself, where DevHub asks about it: a name's length
 * of it, so that it never takes the question's place.
 */
export const titleAsked = (manifest: ExtensionManifest): string =>
	cutTo(unseenSpelled(manifest.title), NAME_CHARS);
