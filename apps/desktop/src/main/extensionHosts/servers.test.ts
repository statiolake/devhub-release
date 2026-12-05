/** The servers a host is told it runs: the settings', then the parts' (`servers.ts`). */

import { describe, expect, it } from "vitest";

import type { BrokerExtension } from "../../ipc/extensionBroker.js";
import type { ExtensionManifest } from "../../ipc/extensionManifest.js";
import { pathMapFromMounts } from "../runtime/pathMap.js";
import type { ToolchainRuntime } from "../runtime/runtime.js";
import {
	languageServersWire,
	partServersWire,
	uiServersWire,
} from "./servers.js";

const container = {
	where: " in box",
	paths: pathMapFromMounts([
		{ type: "bind", source: "/Users/me/w", destination: "/workspaces/w" },
	]),
} as unknown as ToolchainRuntime;

function extension(
	repository: string,
	parts: ExtensionManifest["parts"],
	approved: BrokerExtension["approved"],
): BrokerExtension {
	return {
		repository,
		manifest: { parts, version: "0.3.0" } as unknown as ExtensionManifest,
		tag: "v1",
		approved,
		grants: [],
		directory: "/mac/dir",
		secrets: {},
	};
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
		const editor = {
			options: {},
			languageServers: {
				ra: {
					command: ["rust-analyzer"],
					languages: ["rust"],
					rootMarkers: ["Cargo.toml"],
					rootRequired: false,
					disable: [],
				},
				lua: {
					command: [],
					package: "lua-language-server",
					languages: ["lua"],
					rootMarkers: [],
					rootRequired: false,
					disable: [],
				},
			},
		} as never;
		const place = { where: " on box" } as never;
		const asked: string[] = [];
		const packages = {
			serverWire: (name: string, server: { package: string }) => {
				asked.push(`${name}:${server.package}`);
				return Promise.resolve({
					name,
					source: { kind: "settings" as const },
					command: ["/home/x/.devhub-server/language-servers/abc/bin/lua"],
					languages: ["lua"],
					rootMarkers: [],
					rootRequired: false,
					disable: [],
					settings: {},
					initOptions: {},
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
				// The settings tree's alone (decision 24): no defaults of its own.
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
			serverWire: (
				name: string,
				server: unknown,
				_place: unknown,
				from: unknown,
			) => {
				asked.push({ name, server, from });
				return Promise.resolve({
					name,
					source: from as never,
					// A Python bin: DevHub's Python first, then the part's words.
					command: [
						"/delivered/python",
						"-I",
						"/delivered/ruff",
						"server",
						"--config=/workspaces/w/ruff.toml",
					],
					delivered: 3,
					languages: ["python"],
					rootMarkers: [],
					rootRequired: false,
					disable: [],
					settings: {},
					initOptions: {},
					initOptionsSection: "ruff",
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
				// The manifest's own options, filled, reach the wire (CP2's).
				initOptions: { editor: "9.9.9" },
				settings: { ruff: { nullable: null } },
			}),
		]);
		expect(asked).toEqual([
			{
				name: "ruff",
				server: {
					command: ["ruff", "server", "--config=/workspaces/w/ruff.toml"],
					package: "ruff",
					version: "0.17.6",
					languages: ["python"],
					rootMarkers: [],
					rootRequired: false,
					disable: [],
					initOptionsSection: "ruff",
				},
				from: { kind: "part", extension: "o/python" },
			},
		]);
		// No packages to install with: not run, and said.
		expect(
			await partServersWire(
				source,
				["toolchain"],
				container,
				"/Users/me/w",
				new Set(),
				"9.9.9",
				(line) => said.push(line),
			),
		).toEqual([]);
		expect(said).toEqual([
			"the server ruff of o/python is not run in box: it names the package ruff, and no package can be installed here",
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
		expect(servers.map((one) => one.command)).toEqual([["/ext/o/plain/ls"]]);
		expect(said).toEqual([
			"the server tool-ls of o/tools is not run in box: its ${root} names the Workspace's folder, /Users/me/elsewhere, which is not mounted there",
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
						extension("o/unapproved", { toolchain: part("x", ["x"]) }, null),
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
						? Promise.reject(new Error("ssh dropped"))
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
		]);
		expect(delivered).toEqual(["o/tools", "o/dup", "o/far"]);
		expect(said).toEqual([
			"the server ra of o/dup is not run: another server is named ra",
			"the servers of o/far (far) are not run in box: it could not be delivered: ssh dropped",
		]);
	});

	it("are a ui part's for the UI host: approved, ${root} and a taken name refused, said (LS14)", async () => {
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
				extension("o/unapproved", { ui: ui("nope", ["nope"]) }, null),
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
		expect(servers.map((one) => [one.name, one.command])).toEqual([
			["ghost", ["ghost-ls", "/mac/dir/x"]],
		]);
		expect(asked).toBe(0);
		expect(said).toEqual([
			"the server rooted of o/rooted is not run: a ui part's server serves every Workspace, so ${root} names nothing",
			"the server ghost of o/again is not run: another server is named ghost",
		]);
	});
	it("carry a part's initializationOptions and settings, DevHub's and the extension's versions filled (CP2)", async () => {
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
	});
});
