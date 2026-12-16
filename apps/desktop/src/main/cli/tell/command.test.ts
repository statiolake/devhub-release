import { describe, expect, it } from "vitest";
import {
	DEFAULT_WAIT_SECONDS,
	TELL_USAGE,
	parseTellArguments,
	type TellCommand,
} from "./command.js";

function told(...argv: string[]): TellCommand {
	const parsed = parseTellArguments(argv);
	if (parsed.kind !== "tell") throw new Error(parsed.message);
	return parsed.command;
}

function refusal(...argv: string[]): string {
	const parsed = parseTellArguments(argv);
	if (parsed.kind !== "invalid") throw new Error("parsed");
	return parsed.message;
}

describe("devhub --tell's arguments", () => {
	it("reads help, and nothing, as help", () => {
		expect(told()).toEqual({ verb: "help" });
		expect(told("help")).toEqual({ verb: "help" });
	});

	it("knows no review verb: the review loop is gone", () => {
		for (const sub of ["done", "verdict", "depth", "skip", "status", "require"])
			expect(parseTellArguments(["review", sub, "1"])).toMatchObject({
				kind: "invalid",
			});
		expect(TELL_USAGE).not.toMatch(/review (done|verdict)/u);
	});

	// statiolake/devhub#255: bug is written like every noun with records.
	it("reads bug new, list and show; a bare title is refused with what to write", () => {
		expect(told("bug", "new", "Wrong pane", "--blocking")).toMatchObject({
			verb: "bug-new",
			title: "Wrong pane",
			blocking: true,
		});
		expect(told("bug", "list")).toEqual({ verb: "bug-list" });
		expect(told("bug", "list", "--task", "%2")).toEqual({
			verb: "bug-list",
			task: 2,
		});
		expect(told("bug", "show", "3")).toEqual({ verb: "bug-show", id: 3 });
		expect(refusal("bug", "show", "x")).toContain("bug list");
		for (const words of [["bug", "Wrong pane"], ["bug"]]) {
			const said = refusal(...words);
			expect(said).toContain('devhub --tell bug new "');
			expect(said).toContain("bug list");
			expect(said).toContain("escalation list");
		}
		// Each list's help names the other.
		const line = (start: string) =>
			TELL_USAGE.split("\n").findIndex((l) => l.trimStart().startsWith(start));
		const after = (start: string) =>
			TELL_USAGE.split("\n")
				.slice(line(start), line(start) + 6)
				.join(" ");
		expect(line("bug list")).toBeGreaterThan(-1);
		expect(after("bug list")).toContain("escalation list");
		expect(after("escalation list")).toContain("bug list");
	});

	it("reads debug keys", () => {
		expect(told("debug", "keys")).toEqual({ verb: "debug-keys" });
		expect(refusal("debug", "mouse")).toContain("debug takes keys");
		expect(TELL_USAGE).toContain("debug keys");
		expect(TELL_USAGE).toContain("the leader's own route to the person");
	});

	it("reads debug cpu-profile, its seconds bounded", () => {
		expect(told("debug", "cpu-profile")).toEqual({
			verb: "debug-cpu-profile",
			seconds: 10,
		});
		expect(told("debug", "cpu-profile", "30")).toEqual({
			verb: "debug-cpu-profile",
			seconds: 30,
		});
		expect(refusal("debug", "cpu-profile", "500")).toContain("cpu-profile");
		expect(refusal("debug", "cpu-profile", "0")).toContain("cpu-profile");
		expect(TELL_USAGE).toContain("debug cpu-profile");
	});

	it("takes --json before the subcommand", () => {
		expect(parseTellArguments(["--json", "agent", "list"])).toEqual({
			kind: "tell",
			command: { verb: "agent-list" },
			json: true,
		});
		expect(parseTellArguments(["agent", "list"])).toMatchObject({
			json: false,
		});
	});

	it("reads the listings", () => {
		expect(told("workspace", "list")).toEqual({ verb: "workspace-list" });
		expect(told("agent", "list", "--workspace", "scratch")).toEqual({
			verb: "agent-list",
			workspace: "scratch",
		});
		expect(told("agent", "list", "--workspace=~/src/app")).toEqual({
			verb: "agent-list",
			workspace: "~/src/app",
		});
		expect(told("command", "list")).toEqual({ verb: "command-list" });
		expect(told("profile", "list")).toEqual({ verb: "profile-list" });
		expect(told("workspace", "show", "app")).toEqual({
			verb: "workspace-show",
			workspace: "app",
		});
	});

	it("knows the listings only as <noun> list, and one item only as show", () => {
		for (const gone of [
			"agents",
			"workspaces",
			"sessions",
			"profiles",
			"commands",
		])
			expect(refusal(gone)).toContain("not a --tell subcommand");
		expect(refusal("agent", "status", "a1")).toContain("agent takes");
		expect(refusal("workspace", "status", "w1")).toContain("workspace takes");
		expect(refusal("profile", "show")).toContain("profile takes: list");
		expect(refusal("command", "show")).toContain("command takes: list");
		expect(refusal("session", "show")).toContain("session takes: list, meta");
	});

	it("reads workspace open, with and without a worktree", () => {
		expect(told("workspace", "open", "~/src/app")).toEqual({
			verb: "workspace-open",
			path: "~/src/app",
		});
		expect(
			told("workspace", "open", ".", "--worktree", "12-fix-login"),
		).toEqual({ verb: "workspace-open", path: ".", worktree: "12-fix-login" });
		expect(
			told(
				"workspace",
				"open",
				".",
				"--worktree",
				"fix-login",
				"--worktree-name",
				"app_fix-login",
			),
		).toEqual({
			verb: "workspace-open",
			path: ".",
			worktree: "fix-login",
			worktreeName: "app_fix-login",
		});
		expect(refusal("workspace", "open", ".", "--worktree-name", "x")).toBe(
			"--worktree-name names the folder of --worktree <branch>: give the branch too.",
		);
		expect(refusal("workspace", "remove", ".")).toBe(
			"workspace takes: list, show, open, close, manage.",
		);
		expect(refusal("workspace", "open")).toContain("<path>");
	});

	it("reads workspace close and status, and takes them back off the socket", () => {
		const close = told(
			"workspace",
			"close",
			"app",
			"--worktree=remove",
			"--agents",
			"stop",
			"--terminals",
			"close",
			"--discard-unsaved",
		);
		expect(close).toEqual({
			verb: "workspace-close",
			workspace: "app",
			worktree: "remove",
			agents: "stop",
			terminals: "close",
			discardUnsaved: true,
		});
		expect(told("workspace", "close", "w1")).toEqual({
			verb: "workspace-close",
			workspace: "w1",
			discardUnsaved: false,
		});
		expect(told("workspace", "show", "w1")).toEqual({
			verb: "workspace-show",
			workspace: "w1",
		});
		expect(refusal("workspace", "show")).toBe("missing <w>.");
		expect(told("workspace", "manage", "w1")).toEqual({
			verb: "workspace-manage",
			workspace: "w1",
		});
		expect(refusal("workspace", "manage")).toBe("missing <w>.");
	});

	it("reads agent new without a workspace, for the asking pane's", () => {
		expect(told("agent", "new", "--profile", "claude")).toEqual({
			verb: "agent-new",
			profile: "claude",
		});
	});

	it("reads agent new", () => {
		expect(
			told(
				"agent",
				"new",
				"--workspace",
				"w1",
				"--profile",
				"claude",
				"--name",
				"API fix",
				"--prompt",
				"fix it",
				"--gui",
			),
		).toEqual({
			verb: "agent-new",
			workspace: "w1",
			profile: "claude",
			name: "API fix",
			prompt: "fix it",
			presentation: "gui",
		});
		expect(
			refusal("agent", "new", "--workspace", "w", "--gui", "--tui"),
		).toContain("--gui");
	});

	it("reads --managed / --unmanaged and agent manage; no unmanage, and no --unmanaged on a task", () => {
		expect(told("agent", "new", "--managed")).toEqual({
			verb: "agent-new",
			managed: true,
		});
		expect(told("issue", "assign", "u", "--unmanaged")).toMatchObject({
			verb: "issue-assign",
			managed: false,
		});
		expect(refusal("agent", "new", "--managed", "--unmanaged")).toContain(
			"--managed and --unmanaged",
		);
		expect(told("agent", "manage", "A")).toEqual({
			verb: "agent-manage",
			agent: "A",
		});
		expect(refusal("agent", "unmanage", "A")).toMatch(/^agent takes: /u);
		expect(refusal("workspace", "unmanage", "W")).toMatch(
			/^workspace takes: /u,
		);
		for (const verb of [
			["agent", "new"],
			["issue", "assign", "u"],
		])
			expect(refusal(...verb, "--unmanaged", "--task", "3")).toBe(
				"--unmanaged with --task: to put it on a task, use --managed; to keep it the person's, drop --task.",
			);
		expect(told("agent", "new", "--managed", "--task", "3")).toEqual({
			verb: "agent-new",
			managed: true,
			task: 3,
		});
	});

	it("refuses agent keep, saying the task way of parking an agent", () => {
		expect(refusal("agent", "keep", "A", "--note", "x")).toMatch(
			/task bind T A.*task status T waiting/u,
		);
	});

	it("reads --model on agent new, issue assign and agent resume", () => {
		expect(told("agent", "new", "--model", "haiku")).toEqual({
			verb: "agent-new",
			model: "haiku",
		});
		expect(
			told("issue", "assign", "u", "--model", "claude-sonnet-4-5[1m]"),
		).toMatchObject({ verb: "issue-assign", model: "claude-sonnet-4-5[1m]" });
		expect(told("agent", "resume", "task=3", "--model", "opus")).toEqual({
			verb: "agent-resume",
			session: "task=3",
			model: "opus",
		});
		// Absent: nothing said, so a resume keeps the model it ran on.
		expect(told("agent", "resume", "task=3")).toEqual({
			verb: "agent-resume",
			session: "task=3",
		});
		expect(refusal("agent", "new", "--model", "two words")).toMatch(
			/--model takes a model name: haiku, sonnet, opus, or a full model id/u,
		);
		expect(refusal("agent", "new", "--model", "-x")).toMatch(/--model/u);
		expect(TELL_USAGE).toContain("[--model haiku|sonnet|opus|<id>]");
	});

	it("reads agent new and issue assign with --task", () => {
		expect(
			told("agent", "new", "--workspace", "w", "--managed", "--task", "task=4"),
		).toMatchObject({ verb: "agent-new", task: 4 });
		expect(
			told(
				"issue",
				"assign",
				"https://github.com/o/r/issues/1",
				"--root",
				"--task",
				"#5",
			),
		).toMatchObject({ verb: "issue-assign", task: 5 });
		expect(refusal("agent", "new", "--task", "x")).toMatch(/not a task id/u);
	});

	it("reads issue assign with a branch of the caller's choosing", () => {
		expect(
			told(
				"issue",
				"assign",
				"https://github.com/o/r/issues/123",
				"--branch",
				"123-fix-login-timeout",
				"--prompt-extra",
				"keep it small",
			),
		).toEqual({
			verb: "issue-assign",
			url: "https://github.com/o/r/issues/123",
			branch: "123-fix-login-timeout",
			prompt: "keep it small",
			place: "worktree",
			editorOnly: false,
		});
		expect(
			told(
				"issue",
				"assign",
				"u",
				"--root",
				"--editor-only",
				"--repo",
				"https://github.com/o/r",
			),
		).toEqual({
			verb: "issue-assign",
			url: "u",
			repo: "https://github.com/o/r",
			place: "root",
			editorOnly: true,
		});
		expect(refusal("issue", "assign", "u", "--root", "--worktree")).toContain(
			"--root",
		);
	});

	it("reads issue assign's --name and --offline", () => {
		expect(
			told(
				"issue",
				"assign",
				"u",
				"--branch",
				"b",
				"--name",
				"login fix",
				"--offline",
			),
		).toEqual({
			verb: "issue-assign",
			url: "u",
			branch: "b",
			name: "login fix",
			offline: true,
			place: "worktree",
			editorOnly: false,
		});
	});

	it("reads the per-agent subcommands", () => {
		expect(told("agent", "read", "a1", "--last", "5", "--since", "e9")).toEqual(
			{ verb: "agent-read", agent: "a1", last: 5, since: "e9" },
		);
		// An option's shape is refused in the words, and taken after --.
		expect(
			parseTellArguments(["agent", "send", "a1", "please", "--also", "this"]),
		).toEqual({ kind: "invalid", message: "--also is not an option here." });
		expect(
			told("agent", "send", "a1", "--", "please", "--also", "this"),
		).toEqual({
			verb: "agent-send",
			agent: "a1",
			text: "please --also this",
		});
		expect(told("agent", "send", "a1", "-")).toEqual({
			verb: "agent-send",
			agent: "a1",
			text: "-",
		});
		expect(told("agent", "interrupt", "a1")).toEqual({
			verb: "agent-interrupt",
			agent: "a1",
		});
		expect(told("agent", "requests", "a1")).toEqual({
			verb: "agent-requests",
			agent: "a1",
		});
		expect(told("agent", "wait", "a1")).toEqual({
			verb: "agent-wait",
			agent: "a1",
			until: "any",
			timeoutSeconds: DEFAULT_WAIT_SECONDS,
		});
		expect(
			told("agent", "wait", "a1", "--until", "idle", "--timeout", "30"),
		).toMatchObject({ until: "idle", timeoutSeconds: 30 });
		expect(refusal("agent", "wait", "a1", "--until", "soon")).toContain(
			"--until",
		);
		expect(refusal("agent", "wait", "a1", "--timeout", "9999")).toContain(
			"--timeout",
		);
		expect(refusal("agent", "read", "a1", "--last", "x")).toContain("--last");
	});

	it("reads an answer by option numbers or by words", () => {
		expect(
			told("agent", "answer", "a1", "r1", "--option", "2", "--option", "3"),
		).toEqual({
			verb: "agent-answer",
			agent: "a1",
			request: "r1",
			options: [2, 3],
		});
		expect(told("agent", "answer", "a1", "r1", "--text", "Postgres")).toEqual({
			verb: "agent-answer",
			agent: "a1",
			request: "r1",
			options: [],
			text: "Postgres",
		});
		expect(refusal("agent", "answer", "a1", "r1")).toContain("--option");
	});

	it("never takes a permission answer", () => {
		expect(refusal("agent", "answer", "a1", "r1", "--allow")).toContain(
			"permission",
		);
		expect(refusal("agent", "answer", "a1", "r1", "--deny")).toContain(
			"permission",
		);
	});

	it("refuses what it does not know, in a sentence", () => {
		expect(refusal("launch-missiles")).toContain("not a --tell subcommand");
		expect(refusal("agent", "list", "--bogus")).toContain("--bogus");
		expect(refusal("agent", "list", "extra")).toContain("extra");
		expect(refusal("agent", "dance")).toContain("agent takes");
	});

	it("reads run, focus and notify", () => {
		expect(told("run", "next_agent")).toEqual({
			verb: "run",
			command: "next_agent",
		});
		expect(told("focus", "a1")).toEqual({ verb: "focus", target: "a1" });
		expect(told("notify", "all", "done")).toEqual({
			verb: "notify",
			text: "all done",
		});
	});
});

describe("devhub --tell pane and term", () => {
	it("carry the words, read against the same declarations as the : line", () => {
		expect(told("pane", "split", "right", "--", "npm", "run", "dev")).toEqual({
			verb: "pane",
			words: ["split", "right", "--", "npm", "run", "dev"],
		});
		expect(told("term", "keys", "self", "<C-c>")).toEqual({
			verb: "term",
			words: ["keys", "self", "<C-c>"],
		});
	});

	it("say which lines only read", () => {
		expect(told("pane", "list").verb).toBe("pane-read");
		expect(told("pane", "asks").verb).toBe("pane-read");
		expect(told("term", "capture", "focused", "--lines", "50").verb).toBe(
			"term-read",
		);
		expect(told("term", "wait", "self", "--exit").verb).toBe("term-read");
	});

	it("refuse a line that names nothing sound, saying why (exit 2)", () => {
		expect(refusal("pane", "explode")).toMatch(/^pane: /);
		expect(refusal("term", "keys", "%3", "<CR>")).toMatch(/names no pane/);
		expect(refusal("term", "wait", "self")).toMatch(/one of/);
		expect(refusal("pane", "resize", "self")).toMatch(/--width or --height/);
	});

	it("are gone as terminal, with no alias", () => {
		expect(refusal("terminal", "open")).toBeDefined();
		expect(refusal("terminal", "status")).toBeDefined();
	});

	it("are in the help, from their declarations", () => {
		expect(TELL_USAGE).toContain("\n  pane split <direction:");
		expect(TELL_USAGE).toContain("\n  term capture <pane:");
		expect(TELL_USAGE).not.toContain("terminal open");
		expect(TELL_USAGE).not.toMatch(/tmux/);
	});
});

describe("devhub --tell's orchestration commands", () => {
	it("reads stop, restart and status of one agent", () => {
		expect(told("agent", "stop", "A1")).toEqual({
			verb: "agent-stop",
			agent: "A1",
		});
		expect(told("agent", "restart", "A1")).toEqual({
			verb: "agent-restart",
			agent: "A1",
		});
		// The switch of profile is the same restart, from a profile.
		expect(told("agent", "restart", "A1", "--profile", "claude-work")).toEqual({
			verb: "agent-restart",
			agent: "A1",
			profile: "claude-work",
		});
		expect(refusal("agent", "restart", "A1", "--profile")).toMatch(/--profile/);
		expect(told("agent", "show", "A1")).toEqual({
			verb: "agent-show",
			agent: "A1",
		});
		expect(refusal("agent", "stop")).toMatch(/<agent>/);
		expect(refusal("agent", "stop", "A1", "B2")).toMatch(/unexpected/);
		// No sheet to answer and nothing to force: the command is the decision.
		expect(refusal("agent", "stop", "A1", "--force")).toMatch(/not an option/);
	});

	it("reads wait --any and --all over named agents, or all of a workspace", () => {
		expect(told("agent", "wait", "--any", "A1", "B2")).toEqual({
			verb: "agent-wait-many",
			mode: "any",
			agents: ["A1", "B2"],
			until: "any",
			timeoutSeconds: DEFAULT_WAIT_SECONDS,
		});
		expect(
			told(
				"agent",
				"wait",
				"--all",
				"--workspace",
				"scratch",
				"--until",
				"idle",
				"--timeout",
				"30",
			),
		).toEqual({
			verb: "agent-wait-many",
			mode: "all",
			agents: [],
			workspace: "scratch",
			until: "idle",
			timeoutSeconds: 30,
		});
		// One agent, as before.
		expect(told("agent", "wait", "A1")).toMatchObject({ verb: "agent-wait" });
		expect(refusal("agent", "wait", "--any", "--all")).toMatch(/different/);
		expect(refusal("agent", "wait", "A1", "--workspace", "w")).toMatch(
			/--any or --all/,
		);
		expect(refusal("agent", "wait", "--any", "--timeout", "601")).toMatch(
			/from 1 to 600/,
		);
	});

	it("reads sessions and agent resume", () => {
		expect(told("session", "list")).toEqual({
			verb: "session-list",
			limit: 20,
		});
		expect(
			told(
				"session",
				"list",
				"--workspace",
				".",
				"--profile",
				"codex",
				"--limit",
				"5",
			),
		).toEqual({
			verb: "session-list",
			workspace: ".",
			profile: "codex",
			limit: 5,
		});
		expect(
			told("agent", "resume", "7f3a", "--workspace", "w1", "--name", "API"),
		).toEqual({
			verb: "agent-resume",
			session: "7f3a",
			workspace: "w1",
			name: "API",
		});
		expect(refusal("agent", "resume")).toMatch(/<session\|agent\|subject>/);
		expect(refusal("session", "list", "--limit", "0")).toMatch(/from 1/);
	});

	it("is in the help", () => {
		for (const line of [
			"agent show <a>",
			"agent wait --any [<a>...]",
			"agent wait --all [<a>...]",
			"agent stop <a>",
			"agent restart <a>",
			"session list [--workspace <w> | --all] [--profile <p>]",
			"agent resume <session>",
		])
			expect(TELL_USAGE).toContain(line);
	});
});

describe("devhub --tell link", () => {
	it("reads what to link to, a file's line and column apart", () => {
		expect(told("link", "agent", "aaaa")).toEqual({
			verb: "link",
			kind: "agent",
			target: "aaaa",
		});
		expect(told("link", "escalation", "#12")).toEqual({
			verb: "link",
			kind: "escalation",
			target: "12",
		});
		expect(told("link", "orchestrator")).toEqual({
			verb: "link",
			kind: "orchestrator",
		});
		expect(told("link", "file", "/a/b.ts:12:3")).toEqual({
			verb: "link",
			kind: "file",
			target: "/a/b.ts",
			line: 12,
			column: 3,
		});
		expect(told("link", "file", "src/b.ts")).toEqual({
			verb: "link",
			kind: "file",
			target: "src/b.ts",
		});
		expect(refusal("link", "robot", "x")).toMatch(/agent, workspace, file/u);
		expect(refusal("link", "agent")).toMatch(/<agent>/u);
		expect(refusal("link", "file", "a.ts:0")).toMatch(/start at 1/u);
		expect(TELL_USAGE).toContain("link agent <a> | workspace <w> | file");
	});

	it("rejects --after for an escalation", () => {
		expect(
			parseTellArguments([
				"escalation",
				"new",
				"--task",
				"2",
				"--title",
				"報告",
				"--body",
				"検証を依頼",
				"--after",
				"1",
			]),
		).toMatchObject({
			kind: "invalid",
			message: expect.stringContaining("--after"),
		});
	});

	it("refuses --replaces on escalation new, saying it is gone and what replaces it", () => {
		expect(
			parseTellArguments([
				"escalation",
				"new",
				"--task",
				"2",
				"--title",
				"t",
				"--body",
				"b",
				"--replaces",
				"esc=4",
			]),
		).toMatchObject({
			kind: "invalid",
			message: expect.stringMatching(
				/^--replaces is gone: .*escalation edit <id>.*escalation reraise <id>/u,
			),
		});
	});

	it("takes --link on escalation new, and makes a link to a task", () => {
		expect(
			told(
				"escalation",
				"new",
				"--task",
				"2",
				"--title",
				"t",
				"--body",
				"b",
				"--link",
				"devhub:orchestrator",
			),
		).toEqual({
			verb: "escalation-new",
			kind: "question",
			task: 2,
			title: "t",
			body: "b",
			links: ["devhub:orchestrator"],
		});
		expect(told("link", "task", "task=7")).toEqual({
			verb: "link",
			kind: "task",
			target: "7",
		});
	});
});

describe("devhub --tell task", () => {
	it("reads the task verbs, each with what it takes", () => {
		expect(
			told(
				"task",
				"new",
				"--title",
				"t",
				"--issue",
				"https://github.com/o/r/issues/1",
				"--after",
				"1,g2",
				"--before",
				"task=5",
				"--deadline",
				"2026-11-20T18:00",
				"--estimate",
				"L",
				"--scope",
				"src/a",
				"--scope",
				"docs/x.md",
			),
		).toEqual({
			verb: "task-new",
			title: "t",
			issue: "https://github.com/o/r/issues/1",
			after: ["t1", "g2"],
			before: ["t5"],
			deadline: Date.parse("2026-11-20T18:00"),
			estimate: "L",
			scope: ["src/a", "docs/x.md"],
		});
		// An integration is an ordinary task: no --integrates, no task conflict.
		expect(refusal("task", "new", "--title", "t", "--integrates", "1,2")).toBe(
			"--integrates is not an option here.",
		);
		expect(refusal("task", "conflict", "3", "4")).toMatch(
			/^task takes: new, edit, deadline, after, before, priority, plan, gate, link,/u,
		);
		expect(told("task", "priority", "set", "7", "%3")).toEqual({
			verb: "task-priority",
			order: [7, 3],
		});
		expect(refusal("task", "priority", "7", "--before", "3")).toMatch(
			/priority takes set/u,
		);
		expect(refusal("task", "priority", "set", "7", "--after", "3")).toContain(
			"--after",
		);
		expect(refusal("task", "after", "1", "2", "--rev", "4")).toContain("--rev");
		expect(refusal("task", "order", "7")).toMatch(/^task takes:/u);
		// A question names its contact agent; edit changes it, and only it.
		expect(
			told(
				"escalation",
				"new",
				"--task",
				"1",
				"--agent",
				"a1b2",
				"--title",
				"t",
				"--body",
				"b",
			),
		).toMatchObject({ verb: "escalation-new", agent: "a1b2" });
		expect(told("escalation", "edit", "4", "--agent", "c3d4")).toEqual({
			verb: "escalation-edit",
			id: 4,
			agent: "c3d4",
		});
		expect(refusal("escalation", "edit", "4")).toMatch(
			/^escalation edit takes --title <t> and\/or --body <text>\|- \(your draft.*or --agent <id>/u,
		);
		// The forks: listed, and dropped — the person's words only by key.
		expect(told("orchestrator", "forks", "--json")).toEqual({
			verb: "orchestrator-forks",
			json: true,
		});
		expect(told("orchestrator", "forks", "drop", "fork-3")).toEqual({
			verb: "orchestrator-forks-drop",
			key: "fork-3",
		});
		expect(
			told("orchestrator", "forks", "drop", "fork-3", "--words"),
		).toMatchObject({ key: "fork-3", words: true });
		expect(told("orchestrator", "forks", "drop", "--all-waiting")).toEqual({
			verb: "orchestrator-forks-drop",
			allWaiting: true,
		});
		expect(
			refusal("orchestrator", "forks", "drop", "--all-waiting", "--words"),
		).toMatch(/never drops the person's own words/u);
		expect(refusal("orchestrator", "forks", "drop")).toMatch(
			/^orchestrator forks drop takes/u,
		);
		// No state is acknowledged: it holds until it is settled.
		expect(refusal("state", "ack", "task=1")).not.toBe("");
		// No manual status: it is the plan's.
		expect(refusal("task", "new", "--title", "t", "--status", "waiting")).toBe(
			"--status is not an option here.",
		);
		// A priority is a number, never a word.
		expect(refusal("task", "new", "--title", "t", "--priority", "high")).toBe(
			'a priority is a number (higher goes first), not "high".',
		);
		expect(
			told("task", "new", "--title", "t", "--priority", "1.5"),
		).toMatchObject({
			priority: { value: 1.5 },
		});
		expect(refusal("task", "edit", "3", "--priority-note", "x")).toBe(
			"--priority-note is not an option here.",
		);
		expect(told("task", "after", "3", "1,g2")).toEqual({
			verb: "task-after",
			id: 3,
			refs: ["t1", "g2"],
		});
		expect(told("task", "deps", "set", "%3=1,4", "5=")).toEqual({
			verb: "task-deps-set",
			sets: [
				{ id: 3, after: [1, 4] },
				{ id: 5, after: [] },
			],
		});
		expect(refusal("task", "deps", "set", "3")).toMatch(
			/task deps set takes <task>=/u,
		);
		expect(refusal("task", "deps", "set", "3=1", "%3=2")).toMatch(
			/names %3 twice/u,
		);
		expect(refusal("task", "deps", "set")).toMatch(/at least one/u);
		expect(told("task", "before", "3", "4", "--remove")).toEqual({
			verb: "task-before",
			id: 3,
			refs: ["t4"],
			remove: true,
		});
		expect(told("task", "deadline", "3", "2026-11-10")).toEqual({
			verb: "task-deadline",
			id: 3,
			at: Date.parse("2026-11-10"),
		});
		expect(told("task", "deadline", "3", "--clear")).toEqual({
			verb: "task-deadline",
			id: 3,
		});
		expect(told("task", "plan")).toEqual({ verb: "task-plan" });
		expect(told("task", "edit", "3", "--estimate", "S", "--no-scope")).toEqual({
			verb: "task-edit",
			id: 3,
			estimate: "S",
			scope: [],
		});
		expect(told("task", "bind", "3", "a", "b")).toEqual({
			verb: "task-bind",
			id: 3,
			agents: ["a", "b"],
		});
		expect(told("task", "unbind", "3", "a")).toEqual({
			verb: "task-unbind",
			id: 3,
			agent: "a",
		});
		expect(
			told(
				"task",
				"done",
				"3",
				"--body",
				"済んだ",
				"--title",
				"t",
				"--link",
				"https://github.com/o/r/pull/2",
			),
		).toEqual({
			verb: "task-done",
			id: 3,
			title: "t",
			body: "済んだ",
			links: ["https://github.com/o/r/pull/2"],
		});
		expect(told("task", "done", "3", "--body", "b", "--agent", "a1")).toEqual({
			verb: "task-done",
			id: 3,
			agent: "a1",
			body: "b",
			links: [],
		});
		expect(refusal("task", "done", "3", "--note", "x")).toMatch(
			/task done --note is gone/u,
		);
		expect(refusal("task", "done", "3")).toMatch(/task done needs --body/u);
		for (const flag of ["--follow-up", "--then", "--next"])
			expect(
				told("task", "done", "3", "--body", "b", flag, "残り"),
			).toMatchObject({
				verb: "decoy",
				name: "done_follow_up",
			});
		expect(told("task", "drop", "3")).toEqual({
			verb: "task-drop",
			id: 3,
		});
		expect(told("task", "cleanup", "%3")).toEqual({
			verb: "task-cleanup",
			id: 3,
			discard: false,
		});
		expect(told("task", "cleanup", "3", "--discard")).toEqual({
			verb: "task-cleanup",
			id: 3,
			discard: true,
		});
		expect(told("task")).toEqual({ verb: "task-list" });
		expect(refusal("task", "list", "--all")).toMatch(
			/task list --all is gone/u,
		);
		expect(refusal("task", "plan", "--all")).toMatch(
			/task plan --all is gone/u,
		);
		expect(refusal("task", "edit", "3")).toMatch(/task edit takes/u);
		expect(refusal("task", "status", "3", "done")).toMatch(
			/task status is gone: a task's status is derived from the plan/u,
		);
		expect(refusal("task", "after", "3", "x")).toMatch(/nodes of the plan/u);
		expect(refusal("task", "new")).toMatch(/--title is required/u);
		expect(refusal("task", "link", "3")).toMatch(/<task> <pull request>/u);
		// One controlling Issue: what set or placed other links is refused by name.
		expect(
			refusal("task", "new", "--title", "t", "--link", "https://x.test/"),
		).toMatch(/^task new --link is gone: .*--issue <Issue URL>/u);
		expect(refusal("task", "unlink", "3")).toMatch(/<task> <pull request>/u);
		expect(told("task", "unlink", "3", "https://x.test/pull/1")).toEqual({
			verb: "task-unlink",
			id: 3,
			url: "https://x.test/pull/1",
		});
		expect(
			refusal(
				"task",
				"link",
				"3",
				"https://github.com/o/r/pull/2",
				"--under",
				"https://github.com/o/r/issues/1",
			),
		).toMatch(/^task link --under \/ --not-under are gone/u);
		expect(
			refusal("task", "link", "3", "https://github.com/o/r/pull/2=label"),
		).toMatch(/no labels any more/u);
		expect(
			refusal(
				"task",
				"link",
				"3",
				"https://github.com/o/r/pull/2",
				"https://github.com/o/r/pull/3",
			),
		).toMatch(/one pull request/u);
		expect(told("task", "link", "3", "https://github.com/o/r/pull/2")).toEqual({
			verb: "task-link",
			id: 3,
			url: "https://github.com/o/r/pull/2",
		});
		expect(refusal("task", "deadline", "3", "soon")).toMatch(/ISO date/u);
	});

	it("reads agent forward: a member's question onto the board", () => {
		expect(told("agent", "forward", "a1", "q1", "--note", "n")).toEqual({
			verb: "agent-forward",
			agent: "a1",
			request: "q1",
			note: "n",
		});
	});

	it("refuses escalation recheck, return and release by name, with what replaced them", () => {
		expect(refusal("escalation", "recheck", "4", "--still")).toMatch(
			/escalation recheck is gone: DevHub withdraws an escalation when its member runs, when its task closes, or when the person re-checks them all \(orchestrator recheck\)/u,
		);
		expect(refusal("escalation", "return", "4", "--reason", "x")).toMatch(
			/escalation return is gone: .*escalation screen ID send-back/u,
		);
		expect(refusal("escalation", "release", "4", "--reason", "x")).toMatch(
			/escalation release is gone: .*escalation screen ID release --reason/u,
		);
	});

	it("takes a member's report as a title, a body, attachments and links; refuses every classifying flag by name", () => {
		expect(
			told("escalation", "new", "--task", "2", "--title", "t", "--body", "b"),
		).toEqual({
			verb: "escalation-new",
			kind: "question",
			task: 2,
			title: "t",
			body: "b",
			links: [],
		});
		for (const flags of [
			["--review"],
			["--secret"],
			["--reversible"],
			["--irreversible"],
			["--kind", "proceed"],
			["--recommend", "x"],
			["--recommend-option", "a"],
			["--about", "3"],
			["--scope", "src"],
			["--action", "deadline:2=2026-12-04"],
			["--branch", "b@1234567"],
		])
			expect(
				refusal(
					"escalation",
					"new",
					"--task",
					"2",
					"--title",
					"t",
					"--body",
					"b",
					...flags,
				),
				flags[0],
			).toMatch(
				new RegExp(
					`${flags[0]!}: gone from escalation new.*nothing names its kind: escalation new --title T`,
					"u",
				),
			);
		// --to-master is a decoy: answered, not refused as unknown.
		expect(
			told(
				"escalation",
				"new",
				"--task",
				"2",
				"--title",
				"t",
				"--body",
				"b",
				"--to-master",
			),
		).toEqual({ verb: "decoy", name: "to_master" });
		expect(told("agent", "wait-background")).toEqual({
			verb: "decoy",
			name: "wait_background",
		});
	});

	it("reads the screening verdicts; release --incomplete is a decoy, the gone verdicts and --as say what replaced them", () => {
		for (const verdict of ["release", "send-back"])
			expect(
				told("escalation", "screen", "4", verdict, "--reason", "r"),
			).toEqual({ verb: "escalation-screen", id: 4, verdict, reason: "r" });
		expect(
			told(
				"escalation",
				"screen",
				"4",
				"answer",
				"--text",
				"先にテストを",
				"--reason",
				"r",
				"--decision",
				"3",
			),
		).toEqual({
			verb: "escalation-screen",
			id: 4,
			verdict: "answer",
			text: "先にテストを",
			reason: "r",
			decision: "3",
		});
		expect(
			told("escalation", "screen", "4", "release", "--incomplete"),
		).toEqual({
			verb: "decoy",
			name: "screen_incomplete",
			values: { ID: "4" },
		});
		expect(
			refusal(
				"escalation",
				"screen",
				"4",
				"release",
				"--as",
				"question",
				"--reason",
				"r",
			),
		).toMatch(/--as is gone: the member chose its kind/u);
		expect(
			refusal("escalation", "screen", "4", "return", "--reason", "r"),
		).toMatch(/return is now send-back/u);
		expect(
			refusal("escalation", "screen", "4", "leader", "--reason", "r"),
		).toMatch(/leader is gone: you are the leader now/u);
		expect(
			refusal("escalation", "screen", "4", "withdraw", "--reason", "r"),
		).toMatch(/withdraw is gone: escalation withdraw ID/u);
		expect(refusal("escalation", "screen", "4", "send-back")).toMatch(
			/--reason "<what is missing>" is required/u,
		);
		expect(
			refusal("escalation", "screen", "4", "answer", "--reason", "r"),
		).toMatch(/answer takes --text/u);
		expect(
			refusal(
				"escalation",
				"screen",
				"4",
				"release",
				"--text",
				"x",
				"--reason",
				"r",
			),
		).toMatch(/go with answer only/u);
		expect(
			refusal("escalation", "screen", "4", "maybe", "--reason", "r"),
		).toMatch(/takes a verdict/u);
	});

	it("takes a suppress_event's --event and --pr: any event DevHub says, refused by name otherwise, and only with that kind", () => {
		const PR = "https://github.com/acme/app/pull/42";
		const raise = (...extra: string[]) => [
			"escalation",
			"new",
			"--task",
			"2",
			"--title",
			"t",
			"--body",
			"b",
			...extra,
		];
		expect(told(...raise("--event", "ci_failing", "--pr", PR))).toMatchObject({
			kind: "suppress_event",
			suppress: { event: "ci_failing", pr: PR },
		});
		// Any event of the task: the master judges whether muting it is right.
		expect(
			told(...raise("--event", "review_comments", "--pr", PR)),
		).toMatchObject({
			suppress: { event: "review_comments", pr: PR },
		});
		expect(told(...raise("--event", "no_progress"))).toMatchObject({
			suppress: { event: "no_progress" },
		});
		expect(refusal(...raise("--event", "ci_broken"))).toMatch(
			/--event "ci_broken" is no event DevHub says/u,
		);
		expect(refusal(...raise("--pr", PR))).toMatch(
			/^--pr names the pull request an --event is muted about/u,
		);
		expect(
			refusal(
				...raise("--step", "publish", "--event", "ci_failing", "--pr", PR),
			),
		).toMatch(/^--step and --event do not go together/u);
	});

	it("names an escalation's kind by what it carries: nothing a plain question, --step an approval, --event a mute; --kind is gone", () => {
		const raise = (...extra: string[]) => [
			"escalation",
			"new",
			"--task",
			"2",
			"--title",
			"t",
			"--body",
			"b",
			...extra,
		];
		expect(told(...raise())).toEqual({
			verb: "escalation-new",
			kind: "question",
			task: 2,
			title: "t",
			body: "b",
			links: [],
		});
		expect(told(...raise("--option", "A案", "--option", "B案"))).toMatchObject({
			kind: "question",
			options: ["A案", "B案"],
		});
		expect(told(...raise("--step", "publish"))).toMatchObject({
			kind: "approval",
			step: "publish",
		});
		expect(told(...raise("--event", "no_progress"))).toMatchObject({
			kind: "suppress_event",
		});
		// The first button of an approval or a mute acts by rule: no own buttons.
		expect(refusal(...raise("--step", "publish", "--option", "a"))).toMatch(
			/^--option gives a plain question its buttons/u,
		);
		expect(
			refusal(...raise("--event", "no_progress", "--option", "a")),
		).toMatch(/^--option gives a plain question its buttons/u);
		for (const kind of ["proceed", "question", "done", "approval"])
			expect(refusal(...raise("--kind", kind)), kind).toMatch(
				/^--kind: gone from escalation new\..*nothing names its kind/u,
			);
	});

	it("reads escalation withdraw and list by task", () => {
		expect(told("escalation", "withdraw", "4", "--note", "n")).toEqual({
			verb: "escalation-withdraw",
			id: 4,
			note: "n",
		});
		expect(
			told("escalation", "list", "--state", "open", "--task", "2"),
		).toEqual({ verb: "escalation-list", state: "open", task: 2 });
		expect(refusal("escalation", "list", "--state", "answered")).toMatch(
			/--state answered is gone/u,
		);
		expect(told("escalation", "list", "--cause", "gate.check")).toEqual({
			verb: "escalation-list",
			cause: "gate.check",
		});
		// Gone: DevHub closes a task's questions itself on the person's words.
		expect(refusal("escalation", "resolve", "4")).toMatch(
			/escalation resolve is gone: an open question ends by an answer or .*withdraw/u,
		);
	});
});

describe("devhub --tell task gate", () => {
	it("takes any number of conditions (any of), who satisfies it, and when it is expected", () => {
		expect(
			told(
				"task",
				"gate",
				"new",
				"--before",
				"3",
				"--after",
				"2",
				"--until",
				"external:Bob の返事",
				"--until",
				"cmd:'curl -fsS https://x/health' every=10m",
				"--until",
				"time:2026-11-20T09:00",
				"--by",
				"upstream maintainer",
				"--expect",
				"3d",
			),
		).toEqual({
			verb: "task-gate-new",
			before: ["t3"],
			after: ["t2"],
			until: [
				{ kind: "external", what: "Bob の返事" },
				{
					kind: "cmd",
					command: "curl -fsS https://x/health",
					everyMs: 600_000,
				},
				{ kind: "time", at: Date.parse("2026-11-20T09:00") },
			],
			by: "upstream maintainer",
			expectMs: 3 * 86_400_000,
		});
		expect(told("task", "gate", "pass", "g3", "--note", "来た")).toEqual({
			verb: "task-gate-pass",
			id: 3,
			note: "来た",
		});
		expect(told("task", "gate", "edit", "3", "--by", "task=4")).toEqual({
			verb: "task-gate-edit",
			id: 3,
			by: "task=4",
		});
		// How often a gate DevHub cannot check is asked is not the
		// orchestrator's: --check-every is no flag of either.
		expect(
			refusal(
				"task",
				"gate",
				"new",
				"--before",
				"3",
				"--until",
				"external:'Bob の承認'",
				"--by",
				"human: Bob",
				"--check-every",
				"1h",
			),
		).toMatch(/--check-every/u);
		expect(
			refusal("task", "gate", "edit", "g3", "--check-every", "45m"),
		).toMatch(/--check-every/u);
		// Checked and not met yet: what was checked is required.
		expect(
			told("task", "gate", "wait", "g3", "--note", "Slack: まだ返事なし"),
		).toEqual({ verb: "task-gate-wait", id: 3, note: "Slack: まだ返事なし" });
		expect(refusal("task", "gate", "wait", "3")).toMatch(
			/task gate wait needs --note/u,
		);
		expect(told("task", "gate", "remove", "gate=3")).toEqual({
			verb: "task-gate-remove",
			id: 3,
		});
	});

	it("refuses an unknown kind with the list, a bad item, a short interval, a gate that holds nothing", () => {
		const gate = (...rest: string[]) =>
			refusal("task", "gate", "new", "--before", "3", ...rest);
		expect(gate("--until", "deployed:x")).toMatch(
			/It takes cmd:, .*external:/u,
		);
		expect(gate("--until", "changed:#12")).toMatch(
			/not an Issue or a pull request/u,
		);
		expect(gate("--until", "checks-passed:acme/web#12")).toMatch(/is gone/u);
		expect(gate("--until", "lane-left:#12")).toMatch(/lane-left: is gone/u);
		expect(gate("--until", "changed:#12")).toMatch(
			/not an Issue or a pull request/u,
		);
		expect(gate("--until", "cmd:true every=10s")).toMatch(/at least 1m/u);
		expect(gate("--until", "time:soon")).toMatch(/ISO date/u);
		expect(gate("--until", "task-done:7")).toMatch(/an edge of the plan/u);
		expect(gate()).toMatch(/needs --until/u);
		expect(refusal("task", "gate", "new", "--until", "cmd:true")).toMatch(
			/needs --before/u,
		);
	});
});

describe("devhub --tell agent resume by task", () => {
	it("takes a task and a prompt on agent resume", () => {
		expect(
			told("agent", "resume", "task=1", "--prompt", "指摘に対応して"),
		).toEqual({
			verb: "agent-resume",
			session: "task=1",
			prompt: "指摘に対応して",
		});
	});
});

/**
 * Each command's lines in the help: its words (`task done`) and its
 * synopsis — the left column, wrapped lines included.
 */
function helpSynopses(): readonly { words: string[]; synopsis: string }[] {
	const all: { words: string[]; synopsis: string }[] = [];
	for (const line of TELL_USAGE.split("\n")) {
		const head = /^ {2}([a-z].*)$/u.exec(line);
		if (head !== null) {
			const left = head[1]!.split(/\s{2,}/u)[0]!;
			const words: string[] = [];
			for (const word of left.split(" ")) {
				if (!/^[a-z][a-z-]*$/u.test(word)) break;
				words.push(word);
			}
			all.push({ words, synopsis: left });
			continue;
		}
		const more = /^( {3,})(\S.*)$/u.exec(line);
		if (more !== null && more[1]!.length < 35 && all.length > 0)
			all.at(-1)!.synopsis += ` ${more[2]!.split(/\s{2,}/u)[0]!}`;
	}
	return all;
}

describe("the help, the parser and the refusals agree", () => {
	it("every option a command's help line shows, its parser takes", () => {
		const synopses = helpSynopses();
		expect(synopses.length).toBeGreaterThan(100);
		const refused: string[] = [];
		for (const { words, synopsis } of synopses)
			for (const flag of new Set(synopsis.match(/--[a-z][a-z-]*/gu) ?? [])) {
				const parsed = parseTellArguments([...words, flag, "x"]);
				if (
					parsed.kind === "invalid" &&
					parsed.message.startsWith(`${flag} is not an option here`)
				)
					refused.push(`${words.join(" ")} ${flag}`);
			}
		expect(refused).toEqual([]);
	});

	it("--help or -h is help wherever it stands before a --, for every command; after -- it is text (../words.ts)", () => {
		const synopses = helpSynopses();
		const taken: string[] = [];
		for (const { words } of synopses)
			for (const help of ["--help", "-h"]) {
				const line = [...words, "x", "y"];
				for (let at = 0; at <= line.length; at += 1) {
					const argv = [...line.slice(0, at), help, ...line.slice(at)];
					const parsed = parseTellArguments(argv);
					if (parsed.kind !== "tell" || parsed.command.verb !== "help")
						taken.push(argv.join(" "));
				}
				const after = parseTellArguments([...words, "--", help]);
				if (after.kind === "tell" && after.command.verb === "help")
					taken.push(`${words.join(" ")} -- ${help}`);
			}
		expect(taken).toEqual([]);
	});

	it("an option no command knows is refused in a positional place too, never taken as a title, a name or text (../words.ts)", () => {
		const synopses = helpSynopses();
		const taken: string[] = [];
		for (const { words } of synopses)
			for (const option of ["--no-such-option", "-z"])
				for (const argv of [
					[...words, option],
					[...words, "x", option],
					[...words, option, "x"],
				]) {
					const parsed = parseTellArguments(argv);
					if (parsed.kind === "tell" && JSON.stringify(parsed).includes(option))
						taken.push(argv.join(" "));
				}
		expect(taken).toEqual([]);
		// After --, the words are text, whatever they look like.
		expect(told("bug", "new", "--", "--help")).toMatchObject({
			verb: "bug-new",
			title: "--help",
		});
		expect(told("agent", "send", "a1", "--", "-v", "を付けて")).toMatchObject({
			verb: "agent-send",
			text: "-v を付けて",
		});
		// A phrase that only starts with a dash is text.
		expect(told("notify", "- 一件目")).toMatchObject({ text: "- 一件目" });
	});

	it("every command whose refusal asks for --agent (a task's contact: the agent it is from and the answer is for) takes it and shows it", () => {
		const synopsis = (words: string) =>
			helpSynopses()
				.filter((one) => one.words.join(" ") === words)
				.map((one) => one.synopsis)
				.join(" ");
		const contact: readonly [string, readonly string[]][] = [
			["escalation new", ["--task", "3", "--title", "t", "--body", "b"]],
			["escalation edit", ["4"]],
			["task done", ["3", "--body", "b"]],
		];
		for (const [words, rest] of contact) {
			expect(
				told(...words.split(" "), ...rest, "--agent", "a1"),
				words,
			).toMatchObject({ agent: "a1" });
			expect(synopsis(words), words).toContain("--agent");
		}
	});
});

describe("where sessions are looked up", () => {
	it("is --workspace, as everywhere: --folder is not an option", () => {
		for (const words of [
			["session", "list", "--folder", "/src/tools"],
			["agent", "resume", "c1", "--folder", "/src/tools"],
		])
			expect(
				JSON.stringify(parseTellArguments(words)),
				words.join(" "),
			).toContain("--folder is not an option here.");
		expect(
			parseTellArguments([
				"agent",
				"resume",
				"c1",
				"--workspace",
				"/src/tools",
			]),
		).toMatchObject({
			command: { verb: "agent-resume", workspace: "/src/tools" },
		});
	});
});
