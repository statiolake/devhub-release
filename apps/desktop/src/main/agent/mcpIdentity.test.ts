import { describe, expect, it } from "vitest";
import {
	launcherPackage,
	looksSecret,
	mcpIdentity,
	npmSpec,
	pypiSpec,
	type McpProbe,
} from "./mcpIdentity.js";
import { mcpFilesFor, withoutJsonComments } from "./mcpServers.js";

describe("the package a launcher runs", () => {
	it("is read past each launcher's own flags", () => {
		expect(
			launcherPackage("npx", ["-y", "@acme/docs@1.2.3", "--port", "1"]),
		).toEqual({
			launcher: "npx",
			ecosystem: "npm",
			spec: "@acme/docs@1.2.3",
		});
		expect(
			launcherPackage("/usr/local/bin/npx", ["--package", "a@2", "a-bin"]),
		).toMatchObject({ spec: "a@2" });
		expect(launcherPackage("pnpm", ["dlx", "srv"])).toMatchObject({
			launcher: "pnpm dlx",
			spec: "srv",
		});
		expect(launcherPackage("bunx", ["--bun", "srv@1.0.0"])).toMatchObject({
			launcher: "bunx",
			spec: "srv@1.0.0",
		});
		expect(
			launcherPackage("uvx", ["--python", "3.12", "mcp-server-git"]),
		).toMatchObject({ ecosystem: "pypi", spec: "mcp-server-git" });
		expect(
			launcherPackage("uvx", ["--from", "pkg==1.0", "tool"]),
		).toMatchObject({ spec: "pkg==1.0" });
		expect(
			launcherPackage("pipx", ["run", "--spec", "x==2", "x"]),
		).toMatchObject({ launcher: "pipx run", spec: "x==2" });
		expect(
			launcherPackage("docker", [
				"run",
				"-i",
				"--rm",
				"-e",
				"TOKEN",
				"-v",
				"/a:/b",
				"ghcr.io/acme/mcp:1",
				"serve",
			]),
		).toEqual({
			launcher: "docker run",
			ecosystem: "docker",
			spec: "ghcr.io/acme/mcp:1",
		});
		expect(launcherPackage("node", ["server.js"])).toBeUndefined();
		expect(launcherPackage("pnpm", ["install"])).toBeUndefined();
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
	it("are told by their name or their shape, never a reference", () => {
		expect(looksSecret("GITHUB_TOKEN", "abc")).toBe(true);
		expect(looksSecret("X", "ghp_0123456789abcdef")).toBe(true);
		expect(looksSecret("REGION", "eu-west-1")).toBe(false);
		expect(looksSecret("API_KEY", "${API_KEY}")).toBe(false);
	});

	it("are hidden in the arguments, after a secret flag or by their shape", async () => {
		const probe = {
			which: () => Promise.resolve(undefined),
			home: () => Promise.resolve("/h"),
			dockerImage: () => Promise.resolve(undefined),
		} as unknown as McpProbe;
		const { identity } = await mcpIdentity(
			"local",
			{
				name: "s",
				file: "/w/.mcp.json",
				transport: "stdio",
				command: "srv",
				args: ["--api-key", "hunter2", "--token=abc", "--port", "80"],
				env: [],
				headers: [],
			},
			"/w",
			probe,
			"salt".repeat(8),
		);
		expect(JSON.stringify(identity)).not.toMatch(/hunter2|abc/);
		expect(identity.args?.slice(3)).toEqual(["--port", "80"]);
		const docker = await mcpIdentity(
			"local",
			{
				name: "d",
				file: "/w/.mcp.json",
				transport: "stdio",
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
				env: [],
				headers: [],
			},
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

describe("where each CLI looks", () => {
	it("is every folder up for Claude, the repository down for Codex, up to the top for opencode", () => {
		expect(mcpFilesFor("claude", "/w/r/sub", "/w/r")).toEqual([
			"/w/r/sub/.mcp.json",
			"/w/r/.mcp.json",
			"/w/.mcp.json",
			"/.mcp.json",
		]);
		expect(mcpFilesFor("codex", "/w/r/sub", "/w/r")).toEqual([
			"/w/r/.codex/config.toml",
			"/w/r/sub/.codex/config.toml",
		]);
		expect(mcpFilesFor("codex", "/x", undefined)).toEqual([
			"/x/.codex/config.toml",
		]);
		expect(mcpFilesFor("opencode", "/w/r/sub", "/w/r")[0]).toBe(
			"/w/r/sub/opencode.json",
		);
		expect(mcpFilesFor("cursor", "/w/r/sub", "/w/r")).toEqual([
			"/w/r/sub/.cursor/mcp.json",
		]);
	});

	it("reads JSONC without its comments, strings kept", () => {
		expect(
			JSON.parse(
				withoutJsonComments('{ "a": "x//y", /* c */ "b": [1,], // d\n}'),
			),
		).toEqual({ a: "x//y", b: [1] });
	});
});
