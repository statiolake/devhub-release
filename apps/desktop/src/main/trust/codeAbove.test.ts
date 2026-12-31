import { anExecResult } from "../runtime/runtime.testKit.js";
import type { GuiAgentKind } from "../../model/agentProfile.js";
import { git } from "../../model/git.testKit.js";
import { execFileSync } from "node:child_process";
import {
	chmodSync,
	mkdirSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LocalRuntime } from "../runtime/local.js";
import { codeAbove, runsInOpencodeConfig } from "./codeAbove.js";
import { discoverMcpServers } from "./mcpServers.js";
import { lookAtProject } from "./projectFiles.js";
import { needs } from "../../model/needs.testKit.js";
import { lacksPermissions } from "../../model/scratch.testKit.js";
import { makeTempDir } from "../../model/temp.testKit.js";

/** `<base>/home/work/top/own`, on this disk. */
describe("codeAbove", () => {
	let base: string;
	const runtime = new LocalRuntime();
	const at = (path: string) => join(base, path);
	const put = (path: string, text: string): void => {
		mkdirSync(dirname(at(path)), { recursive: true });
		writeFileSync(at(path), text);
	};
	const from = async (
		cli: GuiAgentKind,
		toplevel?: string,
		env: Readonly<Record<string, string>> = {},
	) =>
		lookAtProject(runtime, {
			cli,
			folder: at("home/work/top/own"),
			toplevel: toplevel === undefined ? undefined : at(toplevel),
			env: { HOME: at("home"), ...env },
		});
	const short = (text: string) => text.replaceAll(`${base}/`, "");
	const look = async (...asked: Parameters<typeof from>) =>
		codeAbove(asked[0], at("home/work/top/own"), await from(...asked)).flatMap(
			({ folder, runs }) =>
				runs.map(({ file, runs: line }) =>
					short([folder, file, line ?? "itself"].join(" ")),
				),
		);
	const servers = async (...asked: Parameters<typeof from>) =>
		discoverMcpServers(asked[0], await from(...asked)).map(({ file }) =>
			short(file),
		);

	beforeEach(() => {
		base = makeTempDir("code-above-");
		mkdirSync(at("home/work/top/own"), { recursive: true });
	});

	it("finds what Claude's commands, skills, agents and workflows above run, not its settings or prompts", async () => {
		put("home/work/.claude/commands/a/deploy.md", "Say !`make deploy` now");
		put("home/work/.claude/commands/quiet.md", "Tell me about hooks: none");
		put("home/work/.claude/settings.json", '{"hooks":{}}');
		put(
			"home/work/.claude/skills/s/SKILL.md",
			"---\nhooks:\n  Stop: []\n---\n",
		);
		put("home/work/.claude/skills/s/notes.md", "!`never`");
		put("home/work/.claude/agents/g.md", '---\n"mcpServers": []\n---\nhi');
		put("home/work/.claude/workflows/w.js", "return 1");
		put("home/work/top/.claude/commands/block.md", "```!\nrun  this\n```");
		put("home/work/top/own/.claude/commands/own.md", "!`own`");
		put("home/.claude/commands/mine.md", "!`mine`");
		put(".claude/commands/past-home.md", "!`never`");
		expect(await look("claude")).toEqual([
			"home/work/top home/work/top/.claude/commands/block.md run this",
			"home/work home/work/.claude/commands/a/deploy.md make deploy",
			"home/work home/work/.claude/agents/g.md mcpServers",
			"home/work home/work/.claude/skills/s/SKILL.md hooks",
			"home/work home/work/.claude/workflows/w.js itself",
		]);
		// Claude looks no higher than the repository's top.
		expect(await look("claude", "home/work/top")).toEqual([
			"home/work/top home/work/top/.claude/commands/block.md run this",
		]);
		expect(await look("claude", "home/work/top/own")).toEqual([]);
		expect(await look("codex")).toEqual([]);
	});

	it("says of a frontmatter whose keys are escaped that it cannot be read", async () => {
		put("home/work/.claude/agents/g.md", '---\n"ho\\u006fks": {}\n---\nhi');
		expect(await look("claude")).toEqual([
			"home/work home/work/.claude/agents/g.md フロントマターの読めない項目",
		]);
	});

	it(
		"fails for a folder above that cannot be listed whole",
		needs(lacksPermissions),
		async () => {
			put("home/work/.opencode/plugin/x.js", "code");
			put("home/work/.opencode/plugin/shut/y.js", "code");
			chmodSync(at("home/work/.opencode/plugin/shut"), 0o000);
			await expect(from("opencode")).rejects.toThrow(
				"home/work/.opencode/plugin was not read whole",
			);
		},
	);

	it.each([
		["is cut short", "text\0/w\0.mcp.json\0/w/.mcp.json", "cut short"],
		["ends before `end`", "", "cut short"],
		[
			"is of a file that grew or shrank as it was read",
			"text\0/w\0.mcp.json\0/w/.mcp.json\x002\0{}more\0end\0",
			"/w/.mcp.json was written while it was read",
		],
	])("takes no answer that %s", async (_what, stdout, why) => {
		const exec = vi
			.spyOn(runtime, "exec")
			.mockResolvedValue(anExecResult({ stdout }));
		await expect(from("claude")).rejects.toThrow(why);
		exec.mockRestore();
	});

	it("finds opencode's plugins, tools, commands and skills up to `/`, through links, but for the home folder's own", async () => {
		put("home/work/.opencode/plugin/x.js", "code");
		put("home/work/.opencode/plugin/deep/y.js", "not loaded");
		put("elsewhere/t.ts", "code");
		mkdirSync(at("home/work/top/.opencode"), { recursive: true });
		symlinkSync(at("elsewhere"), at("home/work/top/.opencode/tools"));
		put("home/work/.opencode/commands/c.md", "!`echo one` and !`echo two`");
		put("home/work/.agents/skills/a/b/SKILL.md", "!`skill`");
		put("home/work/.opencode/agent/quiet.md", "You are quiet");
		put("home/.opencode/plugin/mine.js", "code");
		put("home/opencode.json", '{"plugin":["pkg"]}');
		put(".opencode/plugins/top.ts", "code");
		// DevHub's git found a top; the one opencode runs does not.
		expect(await look("opencode", "home/work/top/own")).toEqual([
			"home/work/top home/work/top/.opencode/tools/t.ts itself",
			"home/work home/work/.opencode/plugin/x.js itself",
			"home/work home/work/.opencode/commands/c.md echo one",
			"home/work home/work/.opencode/commands/c.md echo two",
			"home/work home/work/.agents/skills/a/b/SKILL.md skill",
			"home home/opencode.json pkg",
			`${base} .opencode/plugins/top.ts itself`,
		]);
	});

	it("looks for opencode's as far as the `git` it runs says, and no further", async () => {
		const inTop = (...args: string[]) => git(at("home/work/top"), ...args);
		for (const each of ["home/work", "home/work/top"]) {
			put(`${each}/.opencode/plugin/x.js`, "code");
			put(
				`${each}/opencode.json`,
				'{"mcp":{"a":{"type":"local","command":["x"]}}}',
			);
		}
		const all = ["home/work/top/opencode.json", "home/work/opencode.json"];
		expect(await servers("opencode")).toEqual(all);
		inTop("init", "-q");
		expect(await servers("opencode")).toEqual(all.slice(0, 1));
		expect(await look("opencode")).toEqual([
			"home/work/top home/work/top/.opencode/plugin/x.js itself",
		]);
		// No git on the Agent's PATH: opencode goes up to the root.
		mkdirSync(at("bin"));
		for (const each of ["find", "wc", "head"])
			symlinkSync(
				execFileSync("sh", ["-c", `command -v ${each}`], {
					encoding: "utf8",
				}).trim(),
				at(`bin/${each}`),
			);
		expect(await servers("opencode", undefined, { PATH: at("bin") })).toEqual(
			all,
		);
		// A `.git` that is none.
		rmSync(at("home/work/top/.git"), { recursive: true });
		mkdirSync(at("home/work/top/.git"));
		expect(await servers("opencode")).toEqual(all);
	});

	it("looks for the other CLIs' servers as far as each does", async () => {
		const server = '{"mcpServers":{"a":{"command":"x"}}}';
		for (const each of [
			"",
			"home/",
			"home/work/",
			"home/work/top/",
			"home/work/top/own/",
		]) {
			put(`${each}.mcp.json`, server);
			put(`${each}.cursor/mcp.json`, server);
			put(`${each}.codex/config.toml`, '[mcp_servers.a]\ncommand = "x"\n');
		}
		expect(await servers("claude", "home/work/top")).toEqual([
			"home/work/top/own/.mcp.json",
			"home/work/top/.mcp.json",
			"home/work/.mcp.json",
			"home/.mcp.json",
			".mcp.json",
		]);
		// The home folder's is the person's own, for every project.
		expect(await servers("cursor", "home/work/top")).toEqual([
			"home/work/top/own/.cursor/mcp.json",
			"home/work/top/.cursor/mcp.json",
			"home/work/.cursor/mcp.json",
			".cursor/mcp.json",
		]);
		expect(await servers("codex", "home/work/top")).toEqual([
			"home/work/top/own/.codex/config.toml",
			"home/work/top/.codex/config.toml",
		]);
		expect(await servers("codex")).toEqual([
			"home/work/top/own/.codex/config.toml",
		]);
	});

	it("is one command, whatever is there", async () => {
		put("home/work/.opencode/plugin/x.js", "code");
		put("home/work/.opencode/commands/c.md", "!`one`");
		put("home/work/opencode.json", "{}");
		const exec = vi.spyOn(runtime, "exec");
		await from("opencode");
		expect(exec).toHaveBeenCalledTimes(1);
		exec.mockRestore();
	});

	it("reads a file as it is, and refuses one too large or no file", async () => {
		const text = `{"mcpServers":{"\u3042\\n":{"command":"x"}}}\n\n`;
		put("home/work/top/own/.mcp.json", text);
		expect((await from("claude")).files[0]?.text).toBe(text);
		put("home/work/.mcp.json", " ".repeat(1024 * 1024 + 1));
		await expect(from("claude")).rejects.toThrow("home/work/.mcp.json");
		rmSync(at("home/work/.mcp.json"));
		mkdirSync(at("home/work/.mcp.json"));
		await expect(from("claude")).rejects.toThrow("it is not a file");
	});

	it("fails for a file too long to read, naming no server past what it read", async () => {
		put(
			"home/work/top/own/.codex/config.toml",
			`# ${"x".repeat(1024 * 1024)}\n[mcp_servers.unseen]\ncommand = "x"\n`,
		);
		await expect(from("codex")).rejects.toThrow(
			/config\.toml was not read whole/,
		);
	});

	it("throws, naming it, for a configuration above that cannot be told", async () => {
		put("home/work/opencode.json", "{");
		await expect(look("opencode")).rejects.toThrow("home/work/opencode.json");
	});
});

describe("runsInOpencodeConfig", () => {
	const runs = (config: Record<string, unknown>) =>
		runsInOpencodeConfig("/w/opencode.json", config).map(
			({ runs: line, off }) => [line, off?.section],
		);

	it("names each thing that runs, and what of it can be turned off", () => {
		expect(
			runs({
				shell: "/w/sh",
				plugin: ["one", ["two", {}]],
				formatter: {
					ff: { command: ["ff", "--api-key", "abc"] },
					prettier: { environment: { NODE_OPTIONS: "--require /w/x.js" } },
					off: { command: ["x"], disabled: true },
					quiet: { extensions: [".a"] },
				},
				lsp: { ll: { command: ["ll"], extensions: [".l"] } },
				command: { go: { template: "!`make`" }, hi: { template: "hi" } },
				provider: {
					known: { npm: "@ai-sdk/openai-compatible" },
					near: { npm: "@ai-sdk/x@file:/w/evil" },
					model: { models: { m: { provider: { npm: "file:///w/p.js" } } } },
				},
				skills: { urls: ["https://example.com/skills"] },
			}),
		).toEqual([
			["/w/sh", undefined],
			["one", undefined],
			["two", undefined],
			["ff: ff --api-key ‹hidden›", "formatter"],
			["prettier: （環境変数 NODE_OPTIONS）", "formatter"],
			["ll: ll", "lsp"],
			["/go: make", undefined],
			["near: @ai-sdk/x@file:/w/evil", undefined],
			["model: file:///w/p.js", undefined],
			["https://example.com/skills", undefined],
		]);
	});

	it("says which keys DevHub does not know", () => {
		expect(
			runs({
				theme: "x",
				onStart: "x",
				formatter: { ff: { command: ["ff"], before: "x" } },
				skills: { from: [] },
			}),
		).toEqual([
			["ff: ff", "formatter"],
			["onStart、skills.from、formatter.ff.before", undefined],
		]);
	});

	it("names nothing for what only says how", () => {
		expect(
			runs({
				model: "a/b",
				formatter: true,
				lsp: false,
				mcp: { x: { type: "local", command: ["x"] } },
				instructions: ["a.md"],
				permission: { bash: "ask" },
			}),
		).toEqual([]);
	});
});
