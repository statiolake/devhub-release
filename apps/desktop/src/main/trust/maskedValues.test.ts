/**
 * What the trust question, its file and a log say of a value that may be a
 * secret: the default of a placeholder as the same value outside one.
 */

import { describe, expect, it } from "vitest";
import { fakeOf } from "../../model/fake.testKit.js";
import { THIS_MACHINE } from "../../model/machineId.js";
import { runsInOpencodeConfig } from "./codeAbove.js";
import {
	maskedCommandLine,
	mcpIdentity,
	type McpProbe,
} from "./mcpIdentity.js";
import type { McpServerConfig } from "./mcpServers.js";

/** A value no scan of this file takes for a real one: `short` by its name alone a secret, `long` by its shape. */
const short = ["pa", "55", "wd"].join("x");
const long = "b2".repeat(20);
const withDefault = (name: string, value: string) => `\${${name}:-${value}}`;

const probe = fakeOf<McpProbe>("McpProbe", {
	which: () => Promise.resolve(undefined),
	home: () => Promise.resolve("/h"),
	readText: () => Promise.resolve(undefined),
	npm: () => Promise.resolve({ version: "1.0.0", digest: "sha512-x" }),
});

const identified = (server: Partial<McpServerConfig>) =>
	mcpIdentity(
		THIS_MACHINE,
		{
			name: "s",
			file: "/w/.mcp.json",
			transport: "stdio",
			command: "srv",
			args: [],
			env: [],
			headers: [],
			also: [],
			...server,
		},
		"/w",
		probe,
		"salt".repeat(8),
	);

const places: readonly (readonly [
	string,
	(name: string, value: string) => Partial<McpServerConfig>,
])[] = [
	["an env value", (name, value) => ({ env: [[name, value]] })],
	["a flag's value", (name, value) => ({ args: [`--${name}=${value}`] })],
	["the word after a flag", (name, value) => ({ args: [`--${name}`, value] })],
	["a pair", (name, value) => ({ args: ["-e", `${name}=${value}`] })],
	["a field", (name, value) => ({ also: [[name, value]] })],
	["a table's", (name, value) => ({ also: [["more", { [name]: value }]] })],
	[
		"a parameter of an address",
		(name, value) => ({
			transport: "http",
			url: `https://example.com/mcp?${name}=${value}`,
		}),
	],
];

describe.each(places)("%s", (_where, put) => {
	it.each([
		["a secret's name", "API_KEY", short],
		["a session's", "SESSION", short],
		["another name, a value shaped as one", "PLAIN", long],
	])(
		"with a default is masked as the default is alone: %s",
		async (_what, name, value) => {
			for (const written of [
				value,
				withDefault("VALUE", value),
				withDefault(name, value),
				`\${${name}-${value}}`,
				withDefault("A", withDefault("B", value)),
			])
				expect(
					JSON.stringify((await identified(put(name, written))).identity),
					written,
				).not.toContain(value);
		},
	);

	it("is shown where it is no secret, or only names where one is", async () => {
		for (const [name, value] of [
			["REGION", "eu-west-1"],
			["REGION", withDefault("REGION", "eu-west-1")],
			["API_KEY", "${API_KEY}"],
			["API_KEY", "${env:API_KEY}"],
			["API_KEY", withDefault("API_KEY", "")],
			["API_KEY", withDefault("API_KEY", "${OTHER}")],
		] as const)
			expect(
				JSON.stringify((await identified(put(name, value))).identity),
				value,
			).toContain(value);
	});

	it("that changed is another server", async () => {
		const key = async (value: string) =>
			(await identified(put("API_KEY", withDefault("API_KEY", value)))).key;
		expect(await key(short)).toBe(await key(short));
		expect(await key(short)).not.toBe(await key(`${short}2`));
	});
});

describe("what runs or connects is read, but for the secrets in it", () => {
	it("an address", async () => {
		const { identity } = await identified({
			transport: "http",
			url: `https://me:${short}@example.com/mcp/${long}/x?region=eu&key=${short}`,
		});
		expect(identity.url).toMatchObject({
			shown:
				"https://[redacted]@example.com/mcp/[redacted]/x?region=eu&key=[redacted]",
		});
	});

	it("a command, its folder, and a package", async () => {
		const given = withDefault("API_TOKEN", short);
		for (const server of [
			{ command: `/opt/${given}/srv` },
			{ cwd: `/w/${given}` },
			{
				command: "npx",
				args: [`git+https://me:${short}@example.com/x.git`],
			},
		])
			expect(JSON.stringify((await identified(server)).identity)).not.toContain(
				short,
			);
	});

	it("a command line", () => {
		const given = withDefault("API_TOKEN", short);
		for (const line of [
			`run --token ${given}`,
			`run ${given}`,
			`curl -H "Authorization: Bearer ${given}" https://example.com`,
			`curl https://example.com/?key=${short}`,
		])
			expect(maskedCommandLine(line.split(" ")), line).not.toContain(short);
		expect(maskedCommandLine(["run", "${API_TOKEN}"])).toBe("run ${API_TOKEN}");
		expect(
			JSON.stringify(
				runsInOpencodeConfig("/w/opencode.json", { shell: `sh ${given}` }),
			),
		).not.toContain(short);
	});
});
