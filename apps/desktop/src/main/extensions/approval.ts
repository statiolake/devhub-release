/**
 * The approval (`docs/editor-extensions.md`, "Capabilities"): what a
 * version asks for is shown in Settings ▸ Extensions, and its Allow writes
 * it to the lock (`recordApproval`); a version that asks for more than was
 * approved does not run until allowed again. Nothing asks at launch or at
 * activation.
 *
 * What is approved is each part's `effectiveCapabilities` (a `ui` part's
 * server counts as `host.exec`), the set the broker checks.
 */

import type { ExtensionAskWire } from "../../ipc/extensions.js";
import {
	effectiveCapabilities,
	HOST_SENSITIVE,
	PART_ROLES,
	type Capability,
	type ExtensionManifest,
	type PartRole,
} from "../../ipc/extensionManifest.js";
import type { LockEntry } from "./lock.js";

export type Approved = Readonly<
	Partial<Record<PartRole, readonly Capability[]>>
>;

/** Each part's effective capabilities: what Allow approves. */
export function asked(manifest: ExtensionManifest): Approved {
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
): Approved | null {
	const approved = entry?.approved;
	if (approved === undefined) return null;
	for (const [role, capabilities] of Object.entries(asked(manifest))) {
		const given = approved[role] ?? [];
		if (!capabilities.every((capability) => given.includes(capability))) {
			return null;
		}
	}
	return approved as Approved;
}

/** Each capability in a person's words (`docs/editor-extensions.md`, "Capabilities"). */
const CAPABILITY_WORDS: Readonly<Record<Capability, string>> = {
	"ui.read": "アクティブなエディタとワークスペースの情報を読む",
	"ui.notify": "通知を表示",
	"ui.ask": "クイックピックで選択や入力を求める",
	page: "自分のページを表示",
	"editor.read": "ワークスペースのバッファを読む",
	"editor.write": "ワークスペースのファイルを開く・編集する",
	terminal: "ワークスペースのマシンでコマンドを実行",
	layout: "ペーンを並べ替える・開く・閉じる",
	languages: "宣言した言語サーバーを使う",
	"clipboard.write": "この Mac のクリップボードに書き込む",
	"browser.open": "この Mac のブラウザで URL を開く",
	links: "エージェントの横で開かれるファイルリンクを受け取る",
	"settings.read": "ワークスペースのエディタ設定を読む",
	"settings.write": "ワークスペースのエディタ設定を書き込む",
	workspaces: "ほかのワークスペースの一覧を見て操作する",
	"workspaces.attach": "ワークスペースをコンテナーにアタッチする",
	"agents.send": "エージェントにマスターの言葉として送る",
	"links.open": "devhub: リンクを DevHub の中で開く",
	"browser.pick": "ブラウザーのページの要素を選んでもらう",
	"clipboard.read": "この Mac のクリップボードを読む",
	secrets: "DevHub に保存した秘密情報を読む",
	"host.fs": "この Mac の宣言したパスのファイルを扱う",
	"host.exec": "この Mac で宣言したプログラムを実行",
	"host.net": "この Mac から宣言した送信先に接続",
};

/** `${extension}/bin/<os-arch>/<name>`: one binary the asset ships per platform. */
const BUNDLED_BINARY = /^\$\{extension\}\/bin\/[^/]+\/(.+)$/u;

/** A place as the person reads it: the Workspace's folder, its Git directories, the asset. */
function placeWords(path: string): string {
	if (path === "${root}") return "ワークスペースのフォルダー";
	if (path === "${git}") return "ワークスペースの Git ディレクトリ";
	if (path.startsWith("${root}/")) {
		return `ワークスペースの ${path.slice("${root}/".length)}`;
	}
	if (path.startsWith("${extension}/")) {
		return `同梱の ${path.slice("${extension}/".length)}`;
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
export function asks(manifest: ExtensionManifest): ExtensionAskWire[] {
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
			const program = server.command
				.map((word) =>
					word.startsWith("${extension}/") ? placeWords(word) : word,
				)
				.find((word) => !word.startsWith("${") && !word.startsWith("-"));
			return program === undefined
				? `サーバー ${server.id} を起動`
				: `サーバー ${server.id} を起動（${program}）`;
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
