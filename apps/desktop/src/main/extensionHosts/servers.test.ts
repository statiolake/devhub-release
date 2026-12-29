/** The servers a host is told it runs: the settings', then the parts' (`servers.ts`). */

import { nextMoment } from "../../model/waiting.testKit.js";
import { aBrokerExtension } from "../../ipc/extensionBroker.testKit.js";
import type { HostedServer } from "../../model/hostedServer.js";
import { describe, expect, it } from "vitest";

import type { BrokerExtension } from "../../ipc/extensionBroker.js";
import type { ExtensionManifest } from "../../model/extensions/manifest.js";
import { pathMapFromMounts } from "../runtime/pathMap.js";
import type { ToolchainRuntime } from "../runtime/runtime.js";
import {
	languageServersWire,
	partServersWire,
	uiServersWire,
} from "./servers.js";
import { Refusal } from "../../model/refusal.js";
import { fakeOf } from "../../model/fake.testKit.js";

type SettingsServers = Parameters<typeof languageServersWire>[0];

const container = fakeOf<ToolchainRuntime>("ToolchainRuntime", {
	names: { container: "box" },
	paths: pathMapFromMounts([
		{ type: "bind", source: "/Users/me/w", destination: "/workspaces/w" },
	]),
});

function extension(
	repository: string,
	parts: ExtensionManifest["parts"],
	approved: BrokerExtension["approved"],
): BrokerExtension {
	return aBrokerExtension({
		repository,
		manifest: { parts, version: "0.3.0" } as unknown as ExtensionManifest,
		approved,
		directory: "/mac/dir",
	});
}

const part = (id: string, command: string[]) =>
	({
		main: "p.js",
		capabilities: [],
		servers: [
			{
				id,
				command,
				languages: ["pahcer"],
				initializationOptions: {},
				settings: {},
			},
		],
	}) as unknown as NonNullable<ExtensionManifest["parts"]["toolchain"]>;

describe("the servers a host runs", () => {
	it("are the settings' for a toolchain host alone, a package's resolved by the packages", async () => {
		const editor: SettingsServers = {
			language_servers: {
				ra: {
					command: ["rust-analyzer"],
					languages: ["rust"],
					root_markers: ["Cargo.toml"],
					root_required: false,
					disable: [],
				},
				lua: {
					command: [],
					package: "lua-language-server",
					languages: ["lua"],
					root_markers: [],
					root_required: false,
					disable: [],
				},
			},
		};
		const place = { names: { host: "box" } } as never;
		const asked: string[] = [];
		const packages = {
			installed: (
				server: HostedServer,
				wanted: { readonly package: string },
			) => {
				asked.push(`${server.name}:${wanted.package}`);
				return Promise.resolve({
					...server,
					command: ["/home/x/.devhub-server/language-servers/abc/bin/lua"],
				});
			},
		};
		expect(
			await languageServersWire(editor, ["machine"], place, packages),
		).toEqual([]);
		expect(asked).toEqual([]);
		expect(
			await languageServersWire(editor, ["toolchain"], place, packages),
		).toEqual([
			{
				name: "ra",
				source: { kind: "settings" },
				command: ["rust-analyzer"],
				languages: ["rust"],
				rootMarkers: ["Cargo.toml"],
				rootRequired: false,
				disable: [],
				// The settings tree's alone: no defaults of its own.
				settings: {},
				initOptions: {},
			},
			{
				name: "lua",
				source: { kind: "settings" },
				command: ["/home/x/.devhub-server/language-servers/abc/bin/lua"],
				languages: ["lua"],
				rootMarkers: [],
				rootRequired: false,
				disable: [],
				settings: {},
				initOptions: {},
			},
		]);
		expect(asked).toEqual(["lua:lua-language-server"]);
	});

	it("say a package still being installed, and are asked for again once it has ended", async () => {
		const editor: SettingsServers = {
			language_servers: {
				gopls: {
					command: [],
					package: "gopls",
					languages: ["go"],
					root_markers: ["go.mod"],
					root_required: false,
					disable: [],
				},
			},
		};
		const place = { id: "box", names: { host: "box" } } as never;
		let finish: (wire: HostedServer) => void = () => undefined;
		const packages = {
			installed: () => {
				return new Promise<HostedServer>((resolve) => {
					finish = resolve;
				});
			},
		};
		let told = 0;
		const first = await languageServersWire(
			editor,
			["toolchain"],
			place,
			packages,
			() => {
				told += 1;
			},
			1,
			() => new Date(2026, 0, 1, 10, 0, 0),
		);
		expect(first.map((one) => [one.name, one.installing])).toEqual([
			[
				"gopls",
				"DevHub が box のパッケージ gopls をインストールしています（10:00:00 から）。終わると言語サーバーが起動します",
			],
		]);
		expect(told).toBe(0);
		finish({ ...first[0]!, installing: undefined, unavailable: "no go" });
		await nextMoment();
		expect(told).toBe(1);
	});

	it("resolve a part's server's package as a settings server's, the part its source (decision 23)", async () => {
		const asked: unknown[] = [];
		const said: string[] = [];
		const source = {
			config: () => ({
				extensions: [
					extension(
						"o/python",
						{
							toolchain: {
								main: "p.js",
								capabilities: [],
								servers: [
									{
										id: "ruff",
										package: "ruff",
										version: "0.17.6",
										command: ["ruff", "server", "--config=${root}/ruff.toml"],
										languages: ["python"],
										initOptionsSection: "ruff",
										initializationOptions: { editor: "${devhub.version}" },
										settings: { ruff: { nullable: null } },
									},
								],
							},
						} as unknown as ExtensionManifest["parts"],
						{ toolchain: [] },
					),
				],
			}),
			deliver: () => Promise.resolve("/ext"),
		};
		const packages = {
			installed: (server: HostedServer, wanted: unknown) => {
				asked.push({ server, wanted });
				return Promise.resolve({
					...server,
					// A Python bin: DevHub's Python first, then the part's words.
					command: [
						"/delivered/python",
						"-I",
						"/delivered/ruff",
						...server.command.slice(1),
					],
					delivered: 3,
				});
			},
		};
		const servers = await partServersWire(
			source,
			["toolchain"],
			container,
			"/Users/me/w",
			new Set(),
			"9.9.9",
			(line) => said.push(line),
			packages,
		);
		expect(servers).toEqual([
			expect.objectContaining({
				name: "ruff",
				source: { kind: "part", extension: "o/python" },
				command: [
					"/delivered/python",
					"-I",
					"/delivered/ruff",
					"server",
					"--config=/workspaces/w/ruff.toml",
				],
				delivered: 3,
				// The word that named `${root}`, where the package put it.
				rooted: [4],
				// The manifest's own options, filled, reach the wire.
				initOptions: { editor: "9.9.9" },
				settings: { ruff: { nullable: null } },
			}),
		]);
		expect(asked).toEqual([
			{
				server: expect.objectContaining({
					name: "ruff",
					source: { kind: "part", extension: "o/python" },
					command: ["ruff", "server", "--config=/workspaces/w/ruff.toml"],
					languages: ["python"],
					initOptionsSection: "ruff",
				}) as unknown,
				wanted: expect.objectContaining({
					package: "ruff",
					version: "0.17.6",
				}) as unknown,
			},
		]);
		// No packages to install with: not run, unavailable with why (the
		// host shows it failed for each document of its languages), and said.
		expect(
			(
				await partServersWire(
					source,
					["toolchain"],
					container,
					"/Users/me/w",
					new Set(),
					"9.9.9",
					(line) => said.push(line),
				)
			).map((one) => [one.name, one.unavailable]),
		).toEqual([
			[
				"ruff",
				"パッケージ ruff を指定していますが、コンテナ box にはパッケージをインストールできません",
			],
		]);
		expect(said).toEqual([
			"o/python の言語サーバー ruff は実行しません: パッケージ ruff を指定していますが、コンテナ box にはパッケージをインストールできません",
		]);
	});

	it("do not run a part's server whose ${root} names a folder not mounted in the place", async () => {
		const said: string[] = [];
		const servers = await partServersWire(
			{
				config: () => ({
					extensions: [
						extension(
							"o/tools",
							{ toolchain: part("tool-ls", ["ls", "--root=${root}"]) },
							{ toolchain: [] },
						),
						extension(
							"o/plain",
							{ toolchain: part("plain-ls", ["${extension}/ls"]) },
							{ toolchain: [] },
						),
					],
				}),
				deliver: (repository) => Promise.resolve(`/ext/${repository}`),
			},
			["toolchain"],
			container,
			"/Users/me/elsewhere",
			new Set(),
			"9.9.9",
			(line) => said.push(line),
		);
		expect(servers.map((one) => [one.name, one.unavailable])).toEqual([
			[
				"tool-ls",
				"${root} はワークスペースのフォルダ /Users/me/elsewhere を指していますが、コンテナ box にマウントされていません",
			],
			["plain-ls", undefined],
		]);
		expect(servers[1]!.command).toEqual(["/ext/o/plain/ls"]);
		expect(said).toEqual([
			"o/tools の言語サーバー tool-ls は実行しません: ${root} はワークスペースのフォルダ /Users/me/elsewhere を指していますが、コンテナ box にマウントされていません",
		]);
	});

	it("join an approved part's, its variables resolved in the place, by role, a taken name and a failed delivery said", async () => {
		const said: string[] = [];
		const delivered: string[] = [];
		const servers = await partServersWire(
			{
				config: () => ({
					extensions: [
						extension(
							"o/tools",
							{
								toolchain: part("tool-ls", [
									"${extension}/server/ls",
									// Climbing out: not the extension's own (a
									// manifest with it is refused too).
									"${extension}/../theirs/cfg",
									"--root=${root}",
								]),
								machine: part("machine-ls", ["m"]),
							},
							{ toolchain: [] },
						),
						extension("o/unapproved", { toolchain: part("x", ["x"]) }, {}),
						extension(
							"o/dup",
							{ toolchain: part("ra", ["ra"]) },
							{ toolchain: [] },
						),
						extension(
							"o/far",
							{ toolchain: part("far", ["f"]) },
							{ toolchain: [] },
						),
					],
				}),
				deliver: (repository) => {
					delivered.push(repository);
					return repository === "o/far"
						? Promise.reject(new Refusal("ssh dropped"))
						: Promise.resolve(`/home/x/.devhub-server/ext/${repository}`);
				},
			},
			["toolchain"],
			container,
			"/Users/me/w",
			new Set(["ra"]),
			"9.9.9",
			(line) => said.push(line),
		);
		expect(servers).toEqual([
			{
				name: "tool-ls",
				source: { kind: "part", extension: "o/tools" },
				command: [
					"/home/x/.devhub-server/ext/o/tools/server/ls",
					"/home/x/.devhub-server/ext/o/tools/../theirs/cfg",
					"--root=/workspaces/w",
				],
				languages: ["pahcer"],
				rootMarkers: [],
				rootRequired: false,
				disable: [],
				settings: {},
				initOptions: {},
				// The word that named `${root}`: judged at the spawn.
				rooted: [2],
				// The delivered extension's own file.
				extensionWords: ["/home/x/.devhub-server/ext/o/tools/server/ls"],
			},
			// Not delivered: unavailable with why, not left out.
			{
				name: "far",
				source: { kind: "part", extension: "o/far" },
				command: ["f"],
				languages: ["pahcer"],
				rootMarkers: [],
				rootRequired: false,
				disable: [],
				settings: {},
				initOptions: {},
				unavailable:
					"コンテナ box で拡張機能 o/far を配置できませんでした: ssh dropped",
			},
		]);
		expect(delivered).toEqual(["o/tools", "o/dup", "o/far"]);
		expect(said).toEqual([
			"o/dup の言語サーバー ra は実行しません: 同じ名前の言語サーバーがほかにあります",
			"o/far の言語サーバー far は実行しません: コンテナ box で拡張機能 o/far を配置できませんでした: ssh dropped",
		]);
	});

	it("are a ui part's for the UI host: approved, ${root} and a taken name refused, said", async () => {
		const said: string[] = [];
		const ui = (id: string, command: string[]) =>
			({
				main: "ui.js",
				capabilities: [],
				servers: [
					{
						id,
						command,
						languages: ["*"],
						initializationOptions: {},
						settings: {},
					},
				],
			}) as unknown as NonNullable<ExtensionManifest["parts"]["ui"]>;
		let asked = 0;
		const servers = await uiServersWire(
			[
				extension(
					"o/ghost",
					{ ui: ui("ghost", ["ghost-ls", "${extension}/x"]) },
					{
						ui: ["host.exec"],
					},
				),
				extension("o/unapproved", { ui: ui("nope", ["nope"]) }, {}),
				extension(
					"o/rooted",
					{ ui: ui("rooted", ["r", "${root}"]) },
					{
						ui: ["host.exec"],
					},
				),
				extension(
					"o/again",
					{ ui: ui("ghost", ["${node}", "g.js"]) },
					{
						ui: ["host.exec"],
					},
				),
			],
			() => {
				asked += 1;
				return Promise.resolve({
					kind: "resolved",
					path: "/node",
					environment: {},
				});
			},
			"9.9.9",
			(line) => said.push(line),
		);
		expect(
			servers.map((one) => [one.name, one.command, one.unavailable]),
		).toEqual([
			["ghost", ["ghost-ls", "/mac/dir/x"], undefined],
			[
				"rooted",
				["r", "${root}"],
				"ui パートの言語サーバーはすべてのワークスペースに使われるため、${root} は何も指しません",
			],
		]);
		expect(asked).toBe(0);
		expect(said).toEqual([
			"o/rooted の言語サーバー rooted は実行しません: ui パートの言語サーバーはすべてのワークスペースに使われるため、${root} は何も指しません",
			"o/again の言語サーバー ghost は実行しません: 同じ名前の言語サーバーがほかにあります",
		]);
	});
	it("carry a part's initializationOptions and settings, DevHub's and the extension's versions filled", async () => {
		const servers = await uiServersWire(
			[
				extension(
					"o/copilot",
					{
						ui: {
							main: "ui.js",
							capabilities: [],
							servers: [
								{
									id: "copilot",
									command: ["${node}", "${extension}/server/ls.js"],
									languages: ["*"],
									initializationOptions: {
										editorInfo: {
											name: "DevHub",
											version: "${devhub.version}",
										},
										editorPluginInfo: {
											name: "copilot.devhub",
											version: "v${extension.version}",
										},
										list: ["${devhub.version}", 1, true, null],
									},
									settings: { http: { proxy: "" } },
									statusCommand: "dashboard",
								},
							],
						} as unknown as NonNullable<ExtensionManifest["parts"]["ui"]>,
					},
					{ ui: ["host.exec"] },
				),
			],
			() =>
				Promise.resolve({ kind: "resolved", path: "/node", environment: {} }),
			"9.9.9",
			() => {
				throw new Error("nothing to say");
			},
		);
		expect(servers.map((one) => [one.initOptions, one.settings])).toEqual([
			[
				{
					editorInfo: { name: "DevHub", version: "9.9.9" },
					editorPluginInfo: { name: "copilot.devhub", version: "v0.3.0" },
					list: ["9.9.9", 1, true, null],
				},
				{ http: { proxy: "" } },
			],
		]);
		// Its status command, as a binding names it.
		expect(servers[0]?.statusCommand).toBe("ext:o/copilot:dashboard");
	});
	it("carry a server's status page as its extension's repository", async () => {
		const servers = await uiServersWire(
			[
				extension(
					"o/copilot",
					{
						ui: {
							main: "ui.js",
							capabilities: [],
							servers: [
								{
									id: "copilot",
									command: ["copilot-ls"],
									languages: ["*"],
									initializationOptions: {},
									settings: {},
									statusPage: true,
								},
							],
						} as unknown as NonNullable<ExtensionManifest["parts"]["ui"]>,
					},
					{ ui: ["host.exec"] },
				),
			],
			() =>
				Promise.resolve({ kind: "resolved", path: "/node", environment: {} }),
			"9.9.9",
			() => {
				throw new Error("nothing to say");
			},
		);
		expect(servers[0]?.statusPage).toBe("o/copilot");
		expect(servers[0]?.statusCommand).toBeUndefined();
	});
});
