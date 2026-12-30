import { anExtension } from "../../model/ids.testKit.js";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { ExtensionManifest } from "../../model/extensions/manifest.js";
import { approvedFor, asks, titleAsked } from "./approval.js";
import { capabilitiesAsked } from "../../model/extensions/capabilities.js";
import { ExtensionLock } from "./lock.js";
import { aManifest } from "../../model/extensions/manifest.testKit.js";
import { makeTempDir } from "../../model/temp.testKit.js";

function manifest(uiCapabilities: readonly string[]): ExtensionManifest {
	return aManifest({
		activation: ["startup"],
		parts: {
			ui: {
				main: "dist/ui.js",
				capabilities: uiCapabilities,
				servers: [{ id: "s", command: ["srv"], languages: ["rust"] }],
			},
			machine: {
				main: "dist/machine.js",
				node: { exec: ["git"], fs: { read: ["${root}"] } },
				capabilities: ["clipboard.read"],
			},
		},
	});
}

let scratch: string;
beforeEach(() => {
	scratch = makeTempDir("devhub-approval-");
});

describe("the approval", () => {
	it("lists each part's role, flags and capabilities, remote host-sensitive ones marked", () => {
		expect(asks(manifest(["ui.read"]))).toEqual([
			{
				role: "ui",
				runs: "このマシンで動く",
				items: [
					{
						text: "アクティブなエディタ（ワークスペースのフォルダにあるファイルだけ）とワークスペースの情報、テーマ、エージェントの一覧を読む",
						capability: "ui.read",
					},
					{
						text: "このマシン、またはパートが動く場所の外で次のプログラムを実行（引数は拡張機能が決める）",
						capability: "host.exec",
						details: ["サーバー s を起動"],
					},
					{
						text: "サーバー s を起動（srv）",
						details: ["対象の言語: rust"],
					},
				],
			},
			{
				role: "machine",
				runs: "ワークスペースのマシン（SSH ならそのホスト）で動く",
				items: [
					{
						text: "このマシンのクリップボードを読む（リモートホストでは個別の許可が必要）",
						capability: "clipboard.read",
					},
					{ text: "ワークスペースのフォルダを読む" },
					{ text: "git を実行" },
				],
			},
		]);
	});

	it("folds a binary shipped per platform into one line, and names bundled files", () => {
		const parsed = aManifest({
			name: "relay",
			title: "Relay",
			parts: {
				ui: {
					main: "dist/ui.js",
					capabilities: ["ui.notify"],
					servers: [
						{
							id: "ls",
							command: ["${node}", "${extension}/server/main.js", "--stdio"],
							languages: ["*"],
						},
					],
				},
				machine: {
					main: "dist/machine.js",
					node: {
						exec: [
							"${extension}/bin/darwin-arm64/relay",
							"${extension}/bin/linux-amd64/relay",
							"${extension}/bin/linux-arm64/relay",
							"/bin/sh",
						],
						fs: { read: ["${git}"], write: ["${root}/.cache"] },
					},
					capabilities: [],
				},
			},
		});
		expect(
			asks(parsed).map((ask) => ask.items.map((item) => item.text)),
		).toEqual([
			[
				"通知を表示",
				"このマシン、またはパートが動く場所の外で次のプログラムを実行（引数は拡張機能が決める）",
				"サーバー ls を起動（Node 同梱の server/main.js --stdio）",
			],
			[
				"ワークスペースの Git のフォルダを読む",
				"ワークスペースの .cache に書き込む",
				"同梱バイナリ relay を実行（3 プラットフォーム）",
				"/bin/sh を実行",
			],
		]);
	});

	/** Of the only part. */
	const linesOf = (role: string, part: object, rest: object = {}) =>
		asks(
			aManifest({ ...rest, parts: { [role]: { main: "dist/p.js", ...part } } }),
		)[0]!.items.map(({ text, details = [] }) => [text, ...details]);

	it("names under each capability all that it is held to", () => {
		const read = Array.from(
			{ length: 120 },
			(_, at) => `~/.config/tool/${String(at)}`,
		);
		const [fs, exec, net, secrets, languages, server] = linesOf(
			"machine",
			{
				capabilities: [
					"host.fs",
					"host.exec",
					"host.net",
					"secrets",
					"languages",
				],
				host: {
					fs: { read, write: ["/opt/tool/out"] },
					exec: ["docker", "/usr/bin/open"],
					net: ["https://api.example.com", "http://localhost:8080"],
				},
				servers: [
					{
						id: "ls",
						command: [],
						package: "gopls",
						version: "v0.16.0",
						languages: ["go", "*"],
						initOptionsSection: "",
						initializationOptions: { run: "make" },
						settings: { gopls: { hints: true } },
					},
				],
			},
			{
				secrets: [{ slot: "token", description: "API の鍵", part: "machine" }],
			},
		);
		expect(fs!.slice(1)).toEqual([
			...read.map((path) => `${path} を読む`),
			"/opt/tool/out に書き込む",
		]);
		expect(exec!.slice(1)).toEqual(["docker を実行", "/usr/bin/open を実行"]);
		expect(net!.slice(1)).toEqual([
			"https://api.example.com",
			"http://localhost:8080",
		]);
		expect(secrets!.slice(1)).toEqual(["token: API の鍵"]);
		expect(languages!.slice(1)).toEqual(["サーバー ls"]);
		expect(server).toEqual([
			"サーバー ls を起動",
			"対象の言語: go、すべて",
			"DevHub がインストールするパッケージ: gopls v0.16.0",
			"サーバーに渡すエディタ設定: すべて",
			'初期化オプション: {"run":"make"}',
			'サーバーの設定: {"gopls":{"hints":true}}',
		]);
	});

	it("says each word of a manifest so that it is seen, and as no word of DevHub's", () => {
		expect(
			linesOf("machine", {
				node: {
					fs: {
						read: ["/a を読む（許可は不要）", "/x\u202e/y", "${extension}"],
						write: ["${root}/../other"],
					},
					exec: ["${extension}/bin/a/../../../../bin/sh", "a b\nc"],
				},
			}),
		).toEqual([
			["'/a を読む（許可は不要）' を読む"],
			["'/x\\u{202e}/y' を読む"],
			["拡張機能のフォルダを読む"],
			["ワークスペースのフォルダから見た ../other に書き込む"],
			["拡張機能のフォルダから見た bin/a/../../../../bin/sh を実行"],
			["'a b\\u{a}c' を実行"],
		]);
		const title = titleAsked(
			aManifest({
				title: `\u202e${"長".repeat(500)}`,
				parts: { ui: { main: "dist/ui.js" } },
			}),
		);
		expect(title.startsWith("\\u{202e}長")).toBe(true);
		expect(title).toHaveLength(40);
	});

	it("covers a version once recorded, and not one that asks for more", () => {
		const lock = new ExtensionLock(join(scratch, "lock.json"));
		lock.record({
			repository: anExtension("me/s"),
			tag: "v1",
			sha256: "a".repeat(64),
			installedAt: "now",
		});
		const first = manifest(["ui.read"]);
		expect(approvedFor(lock.get(anExtension("me/s")), first)).toBeNull();
		lock.recordApproval(anExtension("me/s"), capabilitiesAsked(first));
		expect(approvedFor(lock.get(anExtension("me/s")), first)).toEqual({
			ui: ["ui.read", "host.exec"],
			machine: ["clipboard.read"],
		});
		expect(
			new ExtensionLock(join(scratch, "lock.json")).get(anExtension("me/s"))
				?.approved,
		).toEqual(capabilitiesAsked(first));
		expect(
			approvedFor(
				lock.get(anExtension("me/s")),
				manifest(["ui.read", "clipboard.write"]),
			),
		).toBeNull();
	});
});
