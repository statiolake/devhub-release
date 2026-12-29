import { aMcpServerConfig } from "./mcpServers.testKit.js";
import { describe, expect, it } from "vitest";
import {
	launcherPackage,
	mcpIdentity,
	npmSpec,
	pypiSpec,
	type McpProbe,
} from "./mcpIdentity.js";
import { fakeOf } from "../../model/fake.testKit.js";
import { THIS_MACHINE } from "../../model/machineId.js";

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
		const { identity } = await mcpIdentity(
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
		expect(identity.args?.slice(3)).toEqual(["--port", "80"]);
		const docker = await mcpIdentity(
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

describe("a package installed in the project", () => {
	const identified = async (manifest: string) => {
		const probe = fakeOf<McpProbe>("McpProbe", {
			readText: (path: string) =>
				Promise.resolve(
					path === "/w/node_modules/srv/package.json" ? manifest : undefined,
				),
			npm: () => Promise.reject(new Error("the registry is not to be asked")),
		});
		return mcpIdentity(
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
