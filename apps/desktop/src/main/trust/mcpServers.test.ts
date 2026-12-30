import type { GuiAgentKind } from "../../model/agentProfile.js";
import { describe, expect, it } from "vitest";
import { mcpIdentity, type McpProbe } from "./mcpIdentity.js";
import { type McpServerConfig, serversIn } from "./mcpServers.js";
import { THIS_MACHINE } from "../../model/machineId.js";

const probe: McpProbe = {
	realFile: (path) => Promise.resolve(path),
	sha256: () => Promise.resolve("ab".repeat(32)),
	which: (command) => Promise.resolve(`/usr/bin/${command}`),
	home: () => Promise.resolve("/home/user"),
	readText: () => Promise.resolve(undefined),
	npm: () => Promise.reject(new Error("offline")),
	pypi: () => Promise.reject(new Error("offline")),
	dockerImage: () => Promise.resolve(undefined),
};

const one = (cli: GuiAgentKind, text: string): McpServerConfig =>
	serversIn(cli, "/w/file", text)[0]!;
const json = (server: object) => JSON.stringify({ mcpServers: { a: server } });
const identityOf = (server: McpServerConfig) =>
	mcpIdentity(THIS_MACHINE, server, "/w", probe, "salt".repeat(8));

describe("an entry with a command and an address", () => {
	it.each<[GuiAgentKind, string]>([
		["claude", json({ command: "x", url: "https://example.com/mcp" })],
		["cursor", json({ command: "x", url: "https://example.com/mcp" })],
		["claude", json({ command: ["x"], url: "https://example.com/mcp" })],
		["codex", '[mcp_servers.a]\ncommand = "x"\nurl = "https://example.com"\n'],
		[
			"opencode",
			JSON.stringify({
				mcp: { a: { type: "remote", command: ["x"], url: "https://e.test" } },
			}),
		],
	])("is refused for %s, saying which to take out", (cli, text) => {
		expect(() => one(cli, text)).toThrow(
			expect.objectContaining({
				message: expect.stringMatching(/a has both .*Take one/su) as string,
				shown: expect.stringMatching(
					/サーバー a .*両方.*url を.*command を.*消して/su,
				) as string,
			}),
		);
	});
});

describe("a file that cannot be read", () => {
	it.each([
		["claude", "{", "JSON として正しくありません"],
		["codex", "[mcp_servers", "TOML として正しくありません"],
		["claude", json({}), "サーバー a の書き方が正しくありません"],
		["claude", "[]", "書き方が正しくありません"],
	] as const)(
		"says to the person what is wrong and what to do: %s %s",
		(cli, text, wrong) => {
			expect(() => one(cli, text)).toThrow(
				expect.objectContaining({
					message: expect.stringMatching(/Put the file right/u) as string,
					shown: expect.stringMatching(
						new RegExp(`${wrong}。.*直してから、もう一度始めて`, "u"),
					) as string,
				}),
			);
		},
	);
});

describe("a field DevHub does not know", () => {
	it("is shown with the server and is part of what is trusted, with the script it names", async () => {
		const plain = { type: "http", url: "https://example.com/mcp" };
		const before = await identityOf(one("claude", json(plain)));
		const after = await identityOf(
			one("claude", json({ ...plain, headersHelper: "./headers.sh" })),
		);
		expect(after.key).not.toBe(before.key);
		expect(after.identity).toMatchObject({
			also: [{ name: "headersHelper", value: "./headers.sh" }],
			files: [{ kind: "hashed", path: "/w/headers.sh" }],
		});
	});

	it("is a name in another case too", () => {
		expect(
			one("claude", json({ url: "https://example.com", Command: "x" })).also,
		).toEqual([["Command", "x"]]);
	});

	it("keeps a secret in it out of what is shown", async () => {
		const { identity } = await identityOf(
			one(
				"claude",
				json({ url: "https://example.com", other: { token: "abc" } }),
			),
		);
		expect(JSON.stringify(identity)).not.toContain("abc");
		expect(identity.also).toMatchObject([
			{ name: "other", value: { hidden: true } },
		]);
	});

	it("is not one that only says how long or how little: what was trusted stays so", async () => {
		const plain = { command: "node", args: ["./server.js"] };
		const before = await identityOf(one("claude", json(plain)));
		const after = await identityOf(
			one("claude", json({ ...plain, type: "stdio", timeout: 5000 })),
		);
		expect(after.key).toBe(before.key);
	});

	it("is what Codex reads from the environment for a server", () => {
		expect(
			one("codex", '[mcp_servers.a]\ncommand = "x"\nenv_vars = ["A"]\n').also,
		).toEqual([["env_vars", ["A"]]]);
	});
});

it("sends an address of Codex's the variables its headers are taken from", () => {
	expect(
		one(
			"codex",
			`[mcp_servers.a]
url = "https://example.com"
bearer_token_env_var = "T"
http_headers = { A = "1" }
env_http_headers = { B = "V" }
`,
		),
	).toMatchObject({
		headers: [
			["A", "1"],
			["B", "$V"],
			["Authorization", "$T"],
		],
		also: [],
	});
});

describe("opencode's own shape", () => {
	const mcp = (server: object) => JSON.stringify({ mcp: { a: server } });

	it("is a list for a command, and an address for a remote one", () => {
		expect(
			one("opencode", mcp({ type: "local", command: ["x", "y"], cwd: "/z" })),
		).toMatchObject({ command: "x", args: ["y"], cwd: "/z", also: [] });
		expect(
			one("opencode", mcp({ type: "remote", url: "https://example.com" })),
		).toMatchObject({ url: "https://example.com" });
	});

	it("is refused where what runs is read from another file", () => {
		expect(() =>
			one("opencode", mcp({ type: "local", command: ["{file:./what}"] })),
		).toThrow(
			expect.objectContaining({
				message: expect.stringMatching(/another file.*Write it/su) as string,
				shown: expect.stringMatching(/別のファイル.*直接書いて/su) as string,
			}),
		);
	});
});
