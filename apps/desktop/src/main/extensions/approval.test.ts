import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseManifest } from "../../model/extensions/manifestCheck.js";
import type { ExtensionManifest } from "../../model/extensions/manifest.js";
import { approvedFor, asked, asks } from "./approval.js";
import { ExtensionLock } from "./lock.js";

function manifest(uiCapabilities: readonly string[]): ExtensionManifest {
	const parsed = parseManifest(
		JSON.stringify({
			name: "sample",
			title: "Sample",
			version: "1.0.0",
			apiVersion: 5,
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
		}),
	);
	if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
	return parsed.manifest;
}

let scratch: string;
beforeEach(() => {
	scratch = mkdtempSync(join(tmpdir(), "devhub-approval-"));
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

describe("the approval", () => {
	it("lists each part's role, flags and capabilities, remote host-sensitive ones marked", () => {
		expect(asks(manifest(["ui.read"]))).toEqual([
			{
				role: "ui",
				items: [
					{
						text: "アクティブなエディタ（ワークスペースのフォルダにあるファイルだけ）とワークスペースの情報、テーマ、エージェントの一覧を読む",
						capability: "ui.read",
					},
					{
						text: "このマシンで宣言したプログラムを実行",
						capability: "host.exec",
					},
					{ text: "サーバー s を起動（srv）" },
				],
			},
			{
				role: "machine",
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
		const parsed = parseManifest(
			JSON.stringify({
				name: "relay",
				title: "Relay",
				version: "1.0.0",
				apiVersion: 5,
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
			}),
		);
		if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
		expect(
			asks(parsed.manifest).map((ask) => ask.items.map((item) => item.text)),
		).toEqual([
			[
				"通知を表示",
				"このマシンで宣言したプログラムを実行",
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

	it("covers a version once recorded, and not one that asks for more", () => {
		const lock = new ExtensionLock(join(scratch, "lock.json"));
		lock.record({
			repository: "me/s",
			tag: "v1",
			sha256: "a".repeat(64),
			installedAt: "now",
		});
		const first = manifest(["ui.read"]);
		expect(approvedFor(lock.get("me/s"), first)).toBeNull();
		lock.recordApproval("me/s", asked(first));
		expect(approvedFor(lock.get("me/s"), first)).toEqual({
			ui: ["ui.read", "host.exec"],
			machine: ["clipboard.read"],
		});
		expect(
			new ExtensionLock(join(scratch, "lock.json")).get("me/s")?.approved,
		).toEqual(asked(first));
		// The same version asking for more is not covered.
		expect(
			approvedFor(lock.get("me/s"), manifest(["ui.read", "clipboard.write"])),
		).toBeNull();
	});
});
