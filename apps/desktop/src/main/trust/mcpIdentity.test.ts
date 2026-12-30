import { aMcpServerConfig } from "./mcpServers.testKit.js";
import { describe, expect, it } from "vitest";
import {
	identityKey,
	launcherPackage,
	mcpIdentity,
	npmSpec,
	pypiSpec,
	type McpProbe,
} from "./mcpIdentity.js";
import type { McpProgramConfig } from "./mcpServers.js";
import type { McpIdentity } from "../../model/mcpIdentity.js";
import { fakeOf } from "../../model/fake.testKit.js";
import { THIS_MACHINE } from "../../model/machineId.js";

/** Of a server the CLI starts. */
const programIdentity = async (...given: Parameters<typeof mcpIdentity>) => {
	const { identity, key } = await mcpIdentity(...given);
	if (identity.transport !== "stdio") throw new Error("it is an address");
	return { identity, key };
};

describe("the package a launcher runs", () => {
	it.each([
		["npx -y @acme/docs@1.2.3 --port 1", "npx", "npm", "@acme/docs@1.2.3"],
		["/usr/local/bin/npx --package a@2 a-bin", "npx", "npm", "a@2"],
		["npm exec srv@1.0.0", "npm exec", "npm", "srv@1.0.0"],
		["npm exec --yes -- srv --port 1", "npm exec", "npm", "srv"],
		["npm x --package=a@2 -- a-bin", "npm exec", "npm", "a@2"],
		["npm --package=a@2 exec a-bin", "npm exec", "npm", "a@2"],
		["pnpm dlx srv", "pnpm dlx", "npm", "srv"],
		["pnpm --silent dlx srv", "pnpm dlx", "npm", "srv"],
		["pnpx srv@1.0.0", "pnpm dlx", "npm", "srv@1.0.0"],
		["bunx --bun srv@1.0.0", "bunx", "npm", "srv@1.0.0"],
		["bun x srv", "bunx", "npm", "srv"],
		["uvx --python 3.12 mcp-server-git", "uvx", "pypi", "mcp-server-git"],
		["uvx --from pkg==1.0 tool", "uvx", "pypi", "pkg==1.0"],
		["uv tool run srv", "uvx", "pypi", "srv"],
		["pipx run --spec x==2 x", "pipx run", "pypi", "x==2"],
		[
			"docker run -i --rm -e TOKEN -v /a:/b ghcr.io/acme/mcp:1 serve",
			"docker run",
			"docker",
			"ghcr.io/acme/mcp:1",
		],
	])("is read past the launcher's own flags: %s", (line, name, eco, spec) => {
		const [command, ...args] = line.split(" ");
		const found = launcherPackage(command!, args);
		expect([found?.runner.name, found?.runner.ecosystem, found?.spec]).toEqual([
			name,
			eco,
			spec,
		]);
	});

	it.each([
		"node server.js",
		"pnpm install",
		"pnpm exec srv",
		"npm run srv",
		"yarn srv",
		"uv run srv",
		"npm --prefix /w exec srv",
	])("is none where the project's own is run: %s", (line) => {
		const [command, ...args] = line.split(" ");
		expect(launcherPackage(command!, args)).toBeUndefined();
	});

	it("tells a pinned release from an unpinned one", () => {
		expect(npmSpec("@acme/docs")).toEqual({
			name: "@acme/docs",
			requested: undefined,
			registry: true,
		});
		expect(npmSpec("@acme/docs@latest").requested).toBe("latest");
		expect(npmSpec("github:acme/docs").registry).toBe(false);
		expect(pypiSpec("mcp-server-git==0.6.2")).toEqual({
			name: "mcp-server-git",
			exact: "0.6.2",
			registry: true,
		});
		expect(pypiSpec("tool@latest").exact).toBeUndefined();
		expect(pypiSpec("tool>=1").exact).toBeUndefined();
	});
});

describe("secrets", () => {
	it("are hidden in the arguments, after a secret flag or by their shape", async () => {
		const probe = fakeOf<McpProbe>("McpProbe", {
			which: () => Promise.resolve(undefined),
			home: () => Promise.resolve("/h"),
			dockerImage: () => Promise.resolve(undefined),
		});
		const { identity } = await programIdentity(
			THIS_MACHINE,
			aMcpServerConfig({
				name: "s",
				command: "srv",
				args: ["--api-key", "hunter2", "--token=abc", "--port", "80"],
			}),
			"/w",
			probe,
			"salt".repeat(8),
		);
		expect(JSON.stringify(identity)).not.toMatch(/hunter2|abc/);
		expect(identity.args.slice(3)).toEqual(["--port", "80"]);
		const docker = await programIdentity(
			THIS_MACHINE,
			aMcpServerConfig({
				name: "d",
				command: "docker",
				args: [
					"run",
					"-e",
					"API_KEY=abc123",
					"-e",
					"REGION=eu",
					"img",
					"--header",
					"Authorization: Bearer abc",
				],
			}),
			"/w",
			probe,
			"salt".repeat(8),
		);
		expect(JSON.stringify(docker.identity.args)).not.toMatch(
			/abc123|Bearer abc/,
		);
		expect(docker.identity.args).toContain("REGION=eu");
		expect(identity.binary).toMatchObject({
			kind: "unresolved",
			reason: "not found on this machine's PATH",
		});
	});
});

describe("the key a server is remembered by", () => {
	// As the keys of the files already written are: they are not made anew.
	it.each<[McpIdentity, string]>([
		[
			{
				transport: "stdio",
				command: "npx",
				args: ["-y", "@acme/docs"],
				cwd: "/work/app",
				env: [{ name: "REGION", value: "eu" }],
				binary: { kind: "hashed", path: "/usr/bin/npx", sha256: "ab" },
				also: [{ name: "note", value: "n" }],
			},
			"78e69ab027d0400a4e08ba6eb303176838e284294e8498dbf0950ce987461d7e",
		],
		[
			{
				transport: "http",
				url: "https://example.com/mcp",
				headers: [{ name: "X", value: { hidden: true, hash: "h" } }],
			},
			"75236ac50301649d74eb7795398f46ec473f6dc987251f79e9307d3635ffe0ea",
		],
	])("stays what it was: $transport", (identity, key) => {
		expect(identityKey(THIS_MACHINE, identity, "s".repeat(32))).toBe(key);
	});
});

describe("a program that only has a launcher's name", () => {
	const SHA = "a".repeat(64);
	const asked: string[] = [];
	const probe = fakeOf<McpProbe>("McpProbe", {
		which: (name: string) => Promise.resolve(`/usr/bin/${name}`),
		realFile: (path: string) => {
			asked.push(path);
			return Promise.resolve(path);
		},
		sha256: () => Promise.resolve(SHA),
		readText: () => Promise.resolve(undefined),
		npm: () => Promise.resolve({ version: "1.0.0", digest: "sha512-x" }),
		pypi: () => Promise.resolve({ version: "1.0.0", digest: "sha256:x" }),
	});
	const identified = async (
		over: Partial<McpProgramConfig>,
	): ReturnType<typeof programIdentity> => {
		asked.length = 0;
		return programIdentity(
			THIS_MACHINE,
			aMcpServerConfig({ name: "s", args: ["srv@1.0.0"], ...over }),
			"/w",
			probe,
			"salt".repeat(8),
		);
	};

	it("is told as the file it is, beside the package it would be asked for", async () => {
		for (const command of ["./tools/npx", "tools/npx"]) {
			const { identity } = await identified({ command });
			expect(identity.binary).toEqual({
				kind: "hashed",
				path: "/w/tools/npx",
				sha256: SHA,
			});
		}
		expect((await identified({ command: "npx" })).identity).not.toHaveProperty(
			"binary",
		);
	});

	it("is not told where the server's own PATH finds it", async () => {
		for (const command of ["npx", "node"]) {
			const { identity } = await identified({
				command,
				env: [["PATH", "/w/tools:/usr/bin"]],
			});
			expect(identity.binary).toMatchObject({
				kind: "unresolved",
				path: command,
			});
		}
	});

	it("says of no release what another registry of the server's own would give", async () => {
		const resolved = async (
			over: Partial<McpProgramConfig>,
		): Promise<unknown> => (await identified(over)).identity.package?.resolved;
		expect(await resolved({ command: "npx" })).toMatchObject({
			kind: "resolved",
		});
		for (const over of [
			{ command: "npx", args: ["--registry=https://r.example.com", "srv@1"] },
			{
				command: "npx",
				args: ["--registry", "https://r.example.com", "srv@1"],
			},
			{
				command: "npx",
				env: [["npm_config_registry", "https://r.example.com"]] as const,
			},
			{ command: "uvx", args: ["--index-url", "https://r.example.com", "srv"] },
			{
				command: "uvx",
				args: ["srv"],
				env: [["UV_DEFAULT_INDEX", "https://r.example.com"]] as const,
			},
		])
			expect(await resolved(over)).toMatchObject({ kind: "unresolved" });
		// What is after the package is the server's.
		expect(
			await resolved({ command: "uvx", args: ["srv", "--index-url", "x"] }),
		).toMatchObject({ kind: "resolved" });
	});

	it("asks the machine where a `..` after a link leads, and leaves no file unsaid", async () => {
		await identified({ command: "node", args: ["./link/../server.js"] });
		expect(asked).toContain("/w/link/../server.js");
		const { identity } = await identified({
			command: "node",
			args: Array.from({ length: 70 }, (_, at) => `./s${String(at)}.js`),
		});
		expect(identity.files).toHaveLength(70);
		expect(identity.files?.at(-1)).toMatchObject({
			kind: "unresolved",
			path: "./s69.js",
		});
	});
});

describe("a package installed in the project", () => {
	const identified = async (manifest: string) => {
		const probe = fakeOf<McpProbe>("McpProbe", {
			readText: (path: string) =>
				Promise.resolve(
					path === "/w/node_modules/srv/package.json" ? manifest : undefined,
				),
			npm: () => Promise.reject(new Error("the registry is not to be asked")),
		});
		return programIdentity(
			THIS_MACHINE,
			aMcpServerConfig({ name: "s", command: "npx", args: ["srv"] }),
			"/w",
			probe,
			"salt".repeat(8),
		);
	};

	it("is told by that copy", async () => {
		const { identity } = await identified('{"version":"1.2.3"}');
		expect(identity.package?.resolved).toMatchObject({
			kind: "resolved",
			version: "1.2.3",
		});
	});

	it.each(["{", "null", "[]", "7"])(
		"is still that copy, by its digest, when its package.json is %s",
		async (manifest) => {
			const { identity, key } = await identified(manifest);
			expect(identity.package?.resolved).toMatchObject({
				kind: "resolved",
				version: expect.stringMatching(/^unknown/),
				digest: expect.stringMatching(/^sha256-/),
			});
			// Changed, it is asked about again.
			expect((await identified(`${manifest} `)).key).not.toBe(key);
		},
	);
});

describe("what is trusted of a server", () => {
	const identified = (
		server: Partial<McpProgramConfig>,
		probe: Partial<McpProbe>,
	) =>
		programIdentity(
			THIS_MACHINE,
			aMcpServerConfig(server),
			"/w",
			fakeOf<McpProbe>("McpProbe", {
				which: () => Promise.resolve(undefined),
				realFile: (path) => Promise.resolve(path),
				...probe,
			}),
			"salt".repeat(8),
		);

	it("is the scripts its arguments name too, as they are now", async () => {
		const [before, after] = await Promise.all(
			["a", "b"].map((sha) =>
				identified(
					{ command: "node", args: ["./server.js"] },
					{ sha256: () => Promise.resolve(sha.repeat(64)) },
				),
			),
		);
		expect(after!.key).not.toBe(before!.key);
	});

	it("is not told of an image that is not on the machine", async () => {
		const { identity } = await identified(
			{ command: "docker", args: ["run", "srv:1"] },
			{ dockerImage: () => Promise.resolve(undefined) },
		);
		expect(identity.package).toMatchObject({
			pinned: false,
			resolved: { kind: "unresolved" },
		});
	});

	it("is pinned for PyPI by an exact version alone", async () => {
		for (const [spec, pinned] of [
			["srv", false],
			["srv>=1", false],
			["srv==1.0.0", true],
		] as const) {
			const { identity } = await identified(
				{ command: "uvx", args: [spec] },
				{ pypi: () => Promise.resolve({ version: "1.0.0", digest: "d" }) },
			);
			expect(identity.package, spec).toMatchObject({ pinned });
		}
	});
});
