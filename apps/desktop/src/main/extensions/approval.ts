/**
 * The approval (`docs/extensions.md`, "Capabilities"): what a
 * version asks for is shown in Settings ▸ Extensions, and its Allow writes
 * it to the lock (`recordApproval`); a version that asks for more than was
 * approved does not run until allowed again. Nothing asks at launch or at
 * activation.
 *
 * What is approved is each part's `effectiveCapabilities` (a `ui` part's
 * server counts as `host.exec`), the set the broker checks.
 */

import type { ExtensionAsk } from "../../model/extensions/status.js";
import type {
	Capability,
	PartRole,
} from "../../../../../packages/extension-api/devhub.js";
import {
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
	WORKSPACE_FOLDER,
} from "../../model/extensions/manifest.js";
import type { LockEntry } from "./lock.js";
import { isWithin, pathBelow } from "../../model/pathWithin.js";

/** Each part's effective capabilities: what Allow approves. */
export function asked(manifest: ExtensionManifest): ApprovedCapabilities {
	const out: Partial<Record<PartRole, readonly Capability[]>> = {};
	for (const role of PART_ROLES) {
		const part = manifest.parts[role];
		if (part !== undefined) out[role] = effectiveCapabilities(role, part);
	}
	return out;
}

/**
 * What the lock approved for this version, when it covers every part's
 * capabilities; `null` when it has not been allowed (never, or the version
 * asks for more).
 */
export function approvedFor(
	entry: LockEntry | undefined,
	manifest: ExtensionManifest,
): ApprovedCapabilities | null {
	const approved = entry?.approved;
	if (approved === undefined) return null;
	const asks = asked(manifest);
	for (const role of PART_ROLES) {
		const given = approved[role] ?? [];
		if (!(asks[role] ?? []).every((capability) => given.includes(capability)))
			return null;
	}
	return approved;
}

/** Each capability in a person's words (`docs/extensions.md`, "Capabilities"). */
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
		"宣言した言語サーバーを使う（その言語でマスターが開いたファイルは、ワークスペースのフォルダの外のものも、サーバーとフックが本文を見る）",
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
	secrets: "DevHub に保存した秘密情報を読む",
	"host.fs": `このマシンの宣言したパスのファイルを扱う`,
	"host.exec": `このマシンで宣言したプログラムを実行`,
	"host.net": `このマシンから宣言した送信先に接続`,
};

/** `${extension}/bin/<os-arch>/<name>`: one binary the asset ships per platform. */
const BUNDLED_BINARY = /^\$\{extension\}\/bin\/[^/]+\/(.+)$/u;

/** A place as the person reads it: the Workspace's folder, its Git directories, the asset. */
function placeWords(path: string): string {
	if (path === WORKSPACE_FOLDER) return "ワークスペースのフォルダ";
	if (path === GIT_DIRECTORIES) return "ワークスペースの Git のフォルダ";
	for (const [start, words] of [
		[WORKSPACE_FOLDER, "ワークスペースの"],
		[EXTENSION_DIRECTORY, "同梱の"],
	] as const) {
		const below = pathBelow(path, start);
		if (below) return `${words} ${below}`;
	}
	return path;
}

/** `words` and a particle, a space between them after a path or a name. */
function withParticle(words: string, particle: string): string {
	return /[\x21-\x7e]$/u.test(words)
		? `${words} ${particle}`
		: `${words}${particle}`;
}

/**
 * Programs a part runs: a binary shipped once per platform is one line
 * ("同梱バイナリ review-relay を実行（4 プラットフォーム）"), the rest one each.
 */
function execWords(programs: readonly string[]): string[] {
	const bundled = new Map<string, number>();
	const others: string[] = [];
	for (const program of programs) {
		const name = BUNDLED_BINARY.exec(program)?.[1];
		if (name === undefined) others.push(program);
		else bundled.set(name, (bundled.get(name) ?? 0) + 1);
	}
	return [
		...[...bundled].map(([name, count]) =>
			count === 1
				? `同梱バイナリ ${name} を実行`
				: `同梱バイナリ ${name} を実行（${count} プラットフォーム）`,
		),
		...others.map((program) => withParticle(placeWords(program), "を実行")),
	];
}

/**
 * What a version asks for, part by part, as the settings window shows it
 * before Allow: each part's effective capabilities in words (the
 * host-sensitive ones of parts that may run remotely marked as needing a
 * per-host grant there), its `node` flags and the servers it starts.
 */
export function asks(manifest: ExtensionManifest): ExtensionAsk[] {
	return PART_ROLES.flatMap((role) => {
		const part = manifest.parts[role];
		if (part === undefined) return [];
		const capabilities = effectiveCapabilities(role, part).map(
			(capability) => ({
				text:
					role !== "ui" && HOST_SENSITIVE.has(capability)
						? `${CAPABILITY_WORDS[capability]}（リモートホストでは個別の許可が必要）`
						: CAPABILITY_WORDS[capability],
				capability,
			}),
		);
		const node = part.node;
		const flags =
			node === undefined
				? []
				: [
						...node.fs.read.map((path) =>
							withParticle(placeWords(path), "を読む"),
						),
						...node.fs.write.map((path) =>
							withParticle(placeWords(path), "に書き込む"),
						),
						...execWords(node.exec),
						...(node.worker ? ["Worker を起動"] : []),
						...(node.net
							? ["ネットワークを使う（実行時には制限されない）"]
							: []),
					];
		const servers = part.servers.map((server) => {
			// Whole: what a program is told to do is as much of it as its name.
			const command = server.command
				.map((word) =>
					word === NODE_PROGRAM
						? "Node"
						: isWithin(word, EXTENSION_DIRECTORY)
							? placeWords(word)
							: word,
				)
				.join(" ");
			return command === ""
				? `サーバー ${server.id} を起動`
				: `サーバー ${server.id} を起動（${command}）`;
		});
		const items = [
			...capabilities,
			...[...flags, ...servers].map((text) => ({ text })),
		];
		return [
			{
				role,
				items:
					items.length === 0
						? [{ text: "自身の拡張機能以外には何もなし" }]
						: items,
			},
		];
	});
}
