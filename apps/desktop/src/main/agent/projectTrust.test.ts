import type { AgentProfileKind } from "../../model/agentProfile.js";
import { aTrustOutcome } from "../trust/folderTrust.testKit.js";
import { describe, expect, it } from "vitest";
import type { WorkspaceWrite } from "./conversation/codex/modes.js";
import type { TrustOutcome } from "../trust/folderTrust.js";
import {
	canKeepOut,
	canStartWithout,
	withProjectTrust,
} from "./projectTrust.js";

describe("starting a CLI with the trust given", () => {
	const server = (name: string) => ({
		name,
		file: "/w/a/.mcp.json",
		identity: { transport: "stdio" as const, command: "x", args: [], env: [] },
	});
	const outcome = (leftOut: string[]): TrustOutcome =>
		aTrustOutcome({ leftOut: leftOut.map(server), projectRoot: "/w/a" });
	const profile = (
		kind: AgentProfileKind,
		args: string[] = [],
		env = new Map(),
	) => ({
		kind,
		args,
		env: env as ReadonlyMap<string, string>,
	});

	it("marks Codex's project trusted by the repository's top, and turns off what is left out", () => {
		expect(
			withProjectTrust(profile("codex", ["-m", "x"]), outcome(["a.b", "c"]))
				.args,
		).toEqual([
			"-m",
			"x",
			"-c",
			'projects={"/w/a"={trust_level="trusted"}}',
			"-c",
			'mcp_servers={"a.b"={enabled=false},"c"={enabled=false}}',
		]);
	});

	it("has Codex keep DevHub's own folders read-only, by a profile its Auto turns run on, with what its own sandbox gives", () => {
		const own = {
			writableRoots: ["/data/x"],
			networkAccess: true,
			excludeSlashTmp: true,
			excludeTmpdirEnvVar: false,
		};
		const started = (args: string[], workspace?: WorkspaceWrite) =>
			withProjectTrust(
				profile("codex", args),
				{ ...outcome([]), keepOut: ["/w/a/.config/devhub", '/w/a/a "b"'] },
				workspace,
			).args.slice(0, -2);
		const auto = ["-c", 'sandbox_mode="workspace-write"', "-c", "model=m"];
		const kept =
			'permissions.devhub={"extends"=":workspace","workspace_roots"={"/data/x"=true},"network"={"enabled"=true},"filesystem"={":slash_tmp"="read","/w/a/.config/devhub"="read","/w/a/a \\"b\\""="read"}}';
		// Anywhere else it starts as its profile says.
		expect(started(auto)).toEqual(auto);
		expect(started(auto, own)).toEqual([
			"-c",
			"model=m",
			"-c",
			'default_permissions="devhub"',
			"-c",
			kept,
		]);
		// On another sandbox until a turn is put on Auto.
		const readOnly = ["--config=sandbox_mode=read-only"];
		expect(started(readOnly, own)).toEqual([...readOnly, "-c", kept]);
		expect(canKeepOut(profile("codex", readOnly))).toBe(true);
		// Codex refuses profiles beside a sandbox nothing names.
		expect(canKeepOut(profile("codex", ["-c", "approval_policy=never"]))).toBe(
			false,
		);
		expect(canKeepOut(profile("claude", auto))).toBe(false);
	});

	it("gives Claude disabledMcpjsonServers, merged into a --settings object it already has", () => {
		expect(
			withProjectTrust(profile("claude", ["a"]), outcome([])).args,
		).toEqual(["a"]);
		expect(
			withProjectTrust(profile("claude", ["a"]), outcome(["docs"])).args,
		).toEqual(["a", "--settings", '{"disabledMcpjsonServers":["docs"]}']);
		expect(
			withProjectTrust(
				profile("claude", [
					"--settings",
					'{"model":"x","disabledMcpjsonServers":["old"]}',
				]),
				outcome(["docs"]),
			).args,
		).toEqual([
			"--settings",
			'{"model":"x","disabledMcpjsonServers":["old","docs"]}',
		]);
		// Claude reads the last alone, and nothing after `--` as a flag: the
		// person's counts as it did, where it stood.
		expect(
			withProjectTrust(
				profile("claude", [
					"--settings",
					"unread.json",
					'--settings={"model":"x"}',
					"--",
					"go",
				]),
				outcome(["docs"]),
			).args,
		).toEqual([
			"--settings",
			'{"model":"x","disabledMcpjsonServers":["docs"]}',
			"--",
			"go",
		]);
		expect(canStartWithout(profile("claude", ["--settings", "s.json"]))).toBe(
			false,
		);
	});

	it("turns off opencode's programs of a folder above beside the servers", () => {
		const { env } = withProjectTrust(
			profile(
				"opencode",
				[],
				new Map([["OPENCODE_CONFIG_CONTENT", '{"lsp":{"own":{}}}']]),
			),
			{
				...outcome(["docs"]),
				programsOff: [
					{ section: "lsp", name: "foo" },
					{ section: "formatter", name: "ff" },
				],
			},
		);
		expect(JSON.parse(env.get("OPENCODE_CONFIG_CONTENT")!)).toEqual({
			mcp: { docs: { enabled: false } },
			lsp: { own: {}, foo: { disabled: true } },
			formatter: { ff: { disabled: true } },
		});
	});

	it("gives opencode an OPENCODE_CONFIG_CONTENT turning them off, merged into one it has", () => {
		const env = withProjectTrust(
			profile(
				"opencode",
				[],
				new Map([["OPENCODE_CONFIG_CONTENT", '{"model":"m"}']]),
			),
			outcome(["docs"]),
		).env;
		expect(JSON.parse(env.get("OPENCODE_CONFIG_CONTENT") ?? "")).toEqual({
			model: "m",
			mcp: { docs: { enabled: false } },
		});
		expect(
			canStartWithout(
				profile("opencode", [], new Map([["OPENCODE_CONFIG_CONTENT", "nope"]])),
			),
		).toBe(false);
		// A list where opencode has its servers by name is none of them: the
		// one left out is off all the same.
		const listed = withProjectTrust(
			profile(
				"opencode",
				[],
				new Map([["OPENCODE_CONFIG_CONTENT", '{"mcp":["docs"]}']]),
			),
			outcome(["docs"]),
		).env;
		expect(JSON.parse(listed.get("OPENCODE_CONFIG_CONTENT") ?? "")).toEqual({
			mcp: { docs: { enabled: false } },
		});
		// A secret takes the place of what DevHub sets: nothing is left out by it.
		expect(
			canStartWithout({
				...profile("opencode"),
				secretEnv: new Map([
					["OPENCODE_CONFIG_CONTENT", "devhub://local/opencode"],
				]),
			}),
		).toBe(false);
	});

	it("approves Cursor only with every server trusted", () => {
		expect(withProjectTrust(profile("cursor"), outcome([])).args).toEqual([
			"--trust",
			"--approve-mcps",
		]);
		expect(canStartWithout(profile("cursor"))).toBe(false);
		expect(() => withProjectTrust(profile("cursor"), outcome(["x"]))).toThrow();
	});
});
