import { describe, expect, it } from "vitest";
import { splitLink } from "../../../model/tellArguments.js";
import { TELL_USAGE } from "./command.js";
import {
	expandWorkspacePath,
	tellFromWords,
	withStdinText,
} from "./request.js";

function command(argv: string[], cwd = "/work", stdin?: string) {
	const words = tellFromWords(argv, cwd, "/home/d", stdin);
	if (words.kind !== "tell") throw new Error(JSON.stringify(words));
	return words;
}

describe("devhub --tell's words, as the app reads them", () => {
	it("parses them as typed, --json and text that looks like an option included (a flag's value)", () => {
		expect(
			command(["--json", "agent", "send", "a1", "--text", "--force=yes"]),
		).toEqual({
			kind: "tell",
			json: true,
			command: { verb: "agent-send", agent: "a1", text: "--force=yes" },
		});
	});

	it("refuses a command line in a sentence", () => {
		expect(
			tellFromWords(
				["agent", "answer", "a", "r", "--allow"],
				"/",
				"/h",
				undefined,
			),
		).toEqual({
			kind: "invalid",
			message:
				"--allow と --deny はオプションではありません。許可の確認には選択肢の番号 (--option <n>、agent requests の番号) で答え、答えるのはマスターの答えを渡すリーダーだけです。",
		});
	});

	it("answers help with the usage", () => {
		expect(tellFromWords(["help"], "/", "/h", undefined)).toEqual({
			kind: "help",
			usage: TELL_USAGE,
		});
		expect(tellFromWords([], "/", "/h", undefined).kind).toBe("help");
	});

	it("makes paths absolute where they were typed", () => {
		expect(command(["workspace", "open", "~/src/app"]).command).toEqual({
			verb: "workspace-open",
			path: "/home/d/src/app",
		});
		// A bare word may be a Workspace's id: kept as typed for the app.
		expect(
			command(["workspace", "open", "6f1c2d3e-aaaa"], "/work").command,
		).toEqual({
			verb: "workspace-open",
			path: "/work/6f1c2d3e-aaaa",
			typed: "6f1c2d3e-aaaa",
		});
		// --repo is a GitHub URL, never a path; --workspace may be one.
		expect(
			command([
				"issue",
				"assign",
				"u",
				"--repo",
				"https://github.com/o/app",
				"--workspace",
				"./app",
			]).command,
		).toMatchObject({
			repo: "https://github.com/o/app",
			workspace: "/work/app",
		});
		expect(
			command(["session", "list", "--workspace", "../tools"], "/work/app")
				.command,
		).toMatchObject({ verb: "session-list", workspace: "/work/tools" });
		expect(
			command(["agent", "resume", "c1", "--workspace", "~/x"]).command,
		).toMatchObject({ verb: "agent-resume", workspace: "/home/d/x" });
		expect(
			command(["agent", "new", "--workspace", "."], "/srv/app").command,
		).toEqual({ verb: "agent-new", workspace: "/srv/app" });
		expect(command(["pane", "split", "down", "--cwd", "."]).command).toEqual({
			verb: "pane",
			words: ["split", "down", "--cwd", "."],
			cwd: "/work",
		});
	});

	it("carries an outside caller's --as label", () => {
		expect(command(["--as", "claude-desktop", "skill"])).toEqual({
			kind: "tell",
			json: false,
			command: { verb: "skill" },
			as: "claude-desktop",
		});
	});

	it("asks for what is piped in when a '-' is text, and only then", () => {
		expect(
			tellFromWords(
				["agent", "send", "a", "--text", "-"],
				"/",
				"/h",
				undefined,
			),
		).toEqual({ kind: "needs-stdin" });
		expect(
			command(["agent", "send", "a", "--text", "-"], "/", "long\nmessage\n")
				.command,
		).toEqual({ verb: "agent-send", agent: "a", text: "long\nmessage" });
		expect(command(["agent", "send", "a", "--text", "hi"]).command).toEqual({
			verb: "agent-send",
			agent: "a",
			text: "hi",
		});
	});

	it("asks for what is piped in for a terminal's text that is '-', wherever its flags stand", () => {
		for (const words of [
			["type", "self", "-"],
			["paste", "self", "-"],
			["--workspace", "w", "type", "self", "-"],
		])
			expect(tellFromWords(["term", ...words], "/", "/h", undefined)).toEqual({
				kind: "needs-stdin",
			});
		for (const words of [
			["type", "self", "--", "-"],
			["paste", "self", "--", "-"],
			["keys", "self", "--", "-"],
			["type", "self", "[ -f x ] && echo y"],
			["type", "self", "a", "-"],
			["run", "--", "cat", "-"],
		])
			expect(command(["term", ...words]).command).toMatchObject({
				verb: "term",
				words,
			});
	});

	it("makes a workspace spelled as a relative path absolute, and nothing else", () => {
		expect(expandWorkspacePath(".", "/srv/app", "/home/d")).toBe("/srv/app");
		expect(expandWorkspacePath("../lib", "/srv/app", "/home/d")).toBe(
			"/srv/lib",
		);
		expect(expandWorkspacePath("~/x", "/srv/app", "/home/d")).toBe("/home/d/x");
		expect(expandWorkspacePath("scratch", "/srv", "/home/d")).toBe("scratch");
		expect(expandWorkspacePath("w1", "/srv", "/home/d")).toBe("w1");
		expect(expandWorkspacePath("/abs", "/srv", "/home/d")).toBe("/abs");
	});

	it("puts piped text where '-' stood", () => {
		expect(
			withStdinText({ verb: "agent-new", workspace: "w", prompt: "-" }, "p"),
		).toEqual({ verb: "agent-new", workspace: "w", prompt: "p" });
		expect(
			withStdinText({ verb: "agent-send", agent: "a", text: "hi" }, "ignored"),
		).toEqual({ verb: "agent-send", agent: "a", text: "hi" });
	});

	it("asks for the script 'browser run' names, read where it was typed, then carries its bytes", () => {
		const argv = ["browser", "run", "--timeout", "9000", "flows/sign-in.js"];
		expect(tellFromWords(argv, "/srv/app", "/home/d", undefined)).toEqual({
			kind: "needs-files",
			paths: ["/srv/app/flows/sign-in.js"],
		});
		expect(
			tellFromWords(argv, "/srv/app", "/home/d", undefined, {
				"/srv/app/flows/sign-in.js": "cmV0dXJu",
			}),
		).toMatchObject({
			kind: "tell",
			command: {
				verb: "browser-run",
				filename: "/srv/app/flows/sign-in.js",
				source: "return",
				timeoutMs: 9000,
				cwd: "/srv/app",
			},
		});
		// From stdin: no file to ask for.
		expect(
			tellFromWords(["browser", "run", "-"], "/srv", "/home/d", "return 1;"),
		).toMatchObject({ kind: "tell", command: { source: "return 1;" } });
	});

	it("asks for the file 'settings check' names, read by who runs it and never on DevHub's machine", async () => {
		const argv = ["settings", "check", "--file", "settings.toml"];
		const file = "/srv/app/settings.toml";
		expect(tellFromWords(argv, "/srv/app", "/home/d", undefined)).toEqual({
			kind: "needs-files",
			paths: [file],
		});
		expect(
			tellFromWords(argv, "/srv/app", "/home/d", undefined, {
				[file]: "dmVyc2lvbiA9IDQK",
			}),
		).toMatchObject({
			kind: "tell",
			command: { verb: "settings-check", file, source: "version = 4\n" },
		});
	});

	it("asks for the files --attach names, made absolute where it was typed, then carries their bytes", () => {
		const argv = [
			"escalation",
			"new",
			"--task",
			"1",
			"--title",
			"t",
			"--body",
			"b",
			"--attach",
			"out/shot.png=修正後",
			"--attach",
			"~/b.png",
		];
		expect(tellFromWords(argv, "/srv/app", "/home/d", undefined)).toEqual({
			kind: "needs-files",
			paths: ["/srv/app/out/shot.png", "/home/d/b.png"],
		});
		const words = tellFromWords(argv, "/srv/app", "/home/d", undefined, {
			"/srv/app/out/shot.png": "AAAA",
			"/home/d/b.png": "BBBB",
		});
		expect(words).toMatchObject({
			kind: "tell",
			command: {
				verb: "escalation-new",
				attachments: [
					{
						kind: "file",
						path: "/srv/app/out/shot.png",
						base64: "AAAA",
						caption: "修正後",
					},
					{ kind: "file", path: "/home/d/b.png", base64: "BBBB" },
				],
			},
		});
		// An attachment id is gone: the file itself is attached.
		expect(
			tellFromWords(
				[...argv.slice(0, 8), "--attach", "att-1a2b3c4d"],
				"/w",
				"/h",
				undefined,
			),
		).toMatchObject({ kind: "invalid", message: /attachment ids are gone/u });
	});

	it("reads a link's label after '=' or a space, and leaves a query's '=' to the URL", () => {
		expect(splitLink("https://github.com/a/b/pull/12=決済の修正")).toEqual({
			url: "https://github.com/a/b/pull/12",
			label: "決済の修正",
		});
		expect(splitLink("https://x.test/?a=b")).toEqual({
			url: "https://x.test/?a=b",
		});
		expect(splitLink("https://x.test/?a=b 検索結果")).toEqual({
			url: "https://x.test/?a=b",
			label: "検索結果",
		});
		expect(
			splitLink("https://github.com/a/b/pull/12=冪等な再試行の PR (a=b)"),
		).toEqual({
			url: "https://github.com/a/b/pull/12",
			label: "冪等な再試行の PR (a=b)",
		});
		expect(splitLink("https://x.test/?a=b 検索 = 結果")).toEqual({
			url: "https://x.test/?a=b",
			label: "検索 = 結果",
		});
		expect(splitLink("devhub:agent/aaaa")).toEqual({
			url: "devhub:agent/aaaa",
		});
		expect(
			command(["task", "link", "1", "https://github.com/a/b/pull/3"]).command,
		).toEqual({
			verb: "task-link",
			id: 1,
			url: "https://github.com/a/b/pull/3",
		});
	});
});

describe("agent resume text from stdin", () => {
	it("puts what is piped in where - stood", () => {
		expect(
			tellFromWords(
				["agent", "resume", "task=1", "--prompt", "-"],
				"/w",
				"/h",
				undefined,
			),
		).toEqual({
			kind: "needs-stdin",
		});
		expect(
			tellFromWords(
				["agent", "resume", "task=1", "--prompt", "-"],
				"/w",
				"/h",
				"続けて\n",
			),
		).toMatchObject({ command: { verb: "agent-resume", prompt: "続けて" } });
	});
});

describe("every text a '-' can stand for reads what is piped in", () => {
	// One case per verb and text flag: the words, and where the text lands.
	const cases: readonly (readonly [readonly string[], string])[] = [
		[
			["trouble", "new", "--title", "Wrong pane", "--body", "-", "--no-task"],
			"body",
		],
		[["trouble", "separate", "3", "--reason", "-"], "reason"],
		[["escalation", "edit", "4", "--body", "-"], "body"],
		[["escalation", "withdraw", "4", "--note", "-"], "note"],
		[["escalation", "screen", "4", "release", "--reason", "-"], "reason"],
		[
			["escalation", "screen", "4", "answer", "--text", "-", "--reason", "r"],
			"text",
		],
		[["task", "done", "2", "--body", "-"], "body"],
		[["task", "gate", "pass", "5", "--note", "-"], "note"],
		[["task", "gate", "wait", "5", "--note", "-"], "note"],
		[["task", "gate", "edit", "5", "--note", "-"], "note"],
		[["agent", "forward", "a", "r1", "--note", "-"], "note"],
		[["agent", "answer", "a", "r1", "--text", "-"], "text"],
		[["agent", "send", "a", "--text", "-"], "text"],
		[["notify", "--text", "-"], "text"],
		[["orchestrator", "emit", "--type", "custom.x", "--text", "-"], "text"],
	];
	for (const [argv, field] of cases) {
		it(`${argv.join(" ")}: asks for stdin, then puts it in ${field}`, () => {
			expect(tellFromWords(argv, "/w", "/h", undefined)).toEqual({
				kind: "needs-stdin",
			});
			const told = tellFromWords(argv, "/w", "/h", "line one\nline two\n");
			expect(told.kind).toBe("tell");
			const command = (told as { command: Record<string, unknown> }).command;
			expect(command[field]).toBe("line one\nline two");
		});
	}

	it("refuses an empty pipe loudly rather than sending an empty text", () => {
		for (const stdin of ["", "\n", "  \n\t"]) {
			const told = tellFromWords(
				["trouble", "new", "--title", "Wrong pane", "--body", "-", "--no-task"],
				"/w",
				"/h",
				stdin,
			);
			expect(told.kind).toBe("invalid");
			expect((told as { message: string }).message).toMatch(
				/--body -.*何も渡されていません/u,
			);
		}
	});

	it("refuses two '-' in one command: there is one stdin", () => {
		const told = tellFromWords(
			["escalation", "screen", "4", "answer", "--text", "-", "--reason", "-"],
			"/w",
			"/h",
			undefined,
		);
		expect(told.kind).toBe("invalid");
	});
});

describe("secrets exec's words, as the app reads them", () => {
	it("runs where the asking devhub ran, and never reads a - or @- of the program's as piped text", () => {
		expect(
			command(
				[
					"secrets",
					"exec",
					"--stdin",
					"devhub://local/api-header",
					"--",
					"curl",
					"-H",
					"@-",
					"-",
				],
				"/work/app",
			).command,
		).toEqual({
			verb: "secrets-exec",
			env: [],
			stdin: "devhub://local/api-header",
			argv: ["curl", "-H", "@-", "-"],
			cwd: "/work/app",
		});
	});
});
