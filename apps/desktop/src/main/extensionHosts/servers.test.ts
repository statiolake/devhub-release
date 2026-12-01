/** The servers a host is told it runs: the settings', then the parts' (`servers.ts`). */

import { describe, expect, it } from "vitest";

import type { BrokerExtension } from "../../ipc/extensionBroker.js";
import type { ExtensionManifest } from "../../ipc/extensionManifest.js";
import { pathMapFromMounts } from "../runtime/pathMap.js";
import type { ToolchainRuntime } from "../runtime/runtime.js";
import { languageServersWire, partServersWire } from "./servers.js";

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
		manifest: { parts } as unknown as ExtensionManifest,
		tag: "v1",
		bundled: false,
		approved,
		grants: [],
		directory: "/mac/dir",
		settings: {},
		secrets: {},
	};
}

const part = (id: string, command: string[]) =>
	({
		main: "p.js",
		capabilities: [],
		servers: [{ id, command, languages: ["pahcer"] }],
	}) as unknown as NonNullable<ExtensionManifest["parts"]["toolchain"]>;

describe("the servers a host runs", () => {
	it("are the settings' for a toolchain host alone", () => {
		const editor = {
			options: {},
			languageServers: {
				ra: {
					command: ["rust-analyzer"],
					languages: ["rust"],
					rootMarkers: ["Cargo.toml"],
					settings: { a: 1 },
					initOptions: {},
				},
			},
		} as never;
		expect(languageServersWire(editor, ["machine"])).toEqual([]);
		expect(languageServersWire(editor, ["toolchain"])).toEqual([
			{
				name: "ra",
				source: { kind: "settings" },
				command: ["rust-analyzer"],
				languages: ["rust"],
				rootMarkers: ["Cargo.toml"],
				settings: { a: 1 },
				initOptions: {},
			},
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
			(line) => said.push(line),
		);
		expect(servers).toEqual([
			{
				name: "tool-ls",
				source: { kind: "part", extension: "o/tools" },
				command: [
					"/home/x/.devhub-server/ext/o/tools/server/ls",
					"--root=/workspaces/w",
				],
				languages: ["pahcer"],
				rootMarkers: [],
				settings: {},
				initOptions: {},
			},
		]);
		expect(delivered).toEqual(["o/tools", "o/dup", "o/far"]);
		expect(said).toEqual([
			"the server ra of o/dup is not run: another server is named ra",
			"the servers of o/far (far) are not run in box: it could not be delivered: ssh dropped",
		]);
	});
});
