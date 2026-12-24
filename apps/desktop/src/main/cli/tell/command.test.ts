import { describe, expect, it } from "vitest";
import { TEXT_RULE } from "../../../model/tellArguments.js";
import {
	DEFAULT_AGENT_WAIT_SECONDS,
	VERB_CARDS,
	helpEntriesOf,
	type CardedVerb,
} from "../../../model/verbCards.js";
import {
	TELL_USAGE,
	parseTellArguments,
	tellHelp,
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

	// Trouble is written like every noun with records.
	it("reads trouble new, list and show; a bare title is refused with what to write", () => {
		expect(
			told(
				"trouble",
				"new",
				"--title",
				"Wrong pane",
				"--body",
				"b",
				"--task",
				"2",
				"--blocking",
			),
		).toMatchObject({
			verb: "trouble-new",
			title: "Wrong pane",
			body: "b",
			task: 2,
			blocking: true,
		});
		expect(
			told(
				"trouble",
				"new",
				"--title",
				"Wrong pane",
				"--body",
				"b",
				"--no-task",
			),
		).toEqual({
			verb: "trouble-new",
			title: "Wrong pane",
			body: "b",
			blocking: false,
		});
		// Nothing is filled in: the body and the task (or --no-task) are said.
		expect(
			refusal("trouble", "new", "--title", "Wrong pane", "--task", "2"),
		).toMatch(/--body が要ります/u);
		expect(
			refusal("trouble", "new", "--title", "Wrong pane", "--body", "b"),
		).toMatch(/--task <t>.*--no-task/u);
		expect(
			refusal(
				"trouble",
				"new",
				"--title",
				"W",
				"--body",
				"b",
				"--task",
				"2",
				"--no-task",
			),
		).toMatch(/どちらか一方/u);
		expect(
			refusal(
				"trouble",
				"new",
				"--title",
				"W",
				"--body",
				"b",
				"--no-task",
				"--blocking",
			),
		).toMatch(/--blocking/u);
		// sure is gone: the gate is made at once.
		expect(refusal("sure", "0000")).toMatch(/task gate remove/u);
		expect(told("trouble", "list")).toEqual({ verb: "trouble-list" });
		expect(told("trouble", "list", "--task", "%2")).toEqual({
			verb: "trouble-list",
			task: 2,
		});
		expect(told("trouble", "show", "3")).toEqual({
			verb: "trouble-show",
			id: 3,
		});
		expect(refusal("trouble", "show", "x")).toContain("trouble list");
		// The leader's memory.
		expect(told("memory", "show")).toEqual({ verb: "memory-show" });
		expect(told("memory", "edit", "2", "--text", "L")).toEqual({
			verb: "memory-edit",
			line: 2,
			text: "L",
		});
		expect(told("memory", "forget", "3")).toEqual({
			verb: "memory-forget",
			line: 3,
		});
		expect(refusal("memory", "edit", "2")).toContain("--text");
		expect(refusal("memory", "forget", "x")).toContain("memory show");
		expect(refusal("memory")).toContain("memory show");
		for (const words of [["trouble", "Wrong pane"], ["trouble"]]) {
			const said = refusal(...words);
			expect(said).toContain("trouble new --title <t> --body");
			expect(said).toContain("trouble list");
		}
		// The bug report is the 困りごと: `bug` is refused by name, with the
		// new form, whatever followed it.
		for (const words of [
			["bug", "new", "W", "--body", "b", "--no-task"],
			["bug", "list"],
			["bug"],
		]) {
			const said = refusal(...words);
			expect(said).toMatch(
				/^bug はなくなり、trouble \(困りごと\) になりました/u,
			);
			expect(said).toContain("devhub --tell trouble new --title <t>");
		}
		// Each list's help names the other.
		const line = (start: string) =>
			TELL_USAGE.split("\n").findIndex((l) => l.trimStart().startsWith(start));
		const after = (start: string) =>
			TELL_USAGE.split("\n")
				.slice(line(start), line(start) + 6)
				.join(" ");
		expect(line("trouble list")).toBeGreaterThan(-1);
		expect(after("trouble list")).toContain("escalation list");
		expect(after("escalation list")).toContain("trouble list");
	});

	it("reads debug keys", () => {
		expect(told("debug", "keys")).toEqual({ verb: "debug-keys" });
		expect(refusal("debug", "mouse")).toContain(
			"debug のあとには keys か cpu-profile",
		);
		expect(TELL_USAGE).toContain("debug keys");
		expect(TELL_USAGE.replace(/\s+/gu, "")).toContain(
			"リーダー自身のマスターへの道",
		);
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
			expect(refusal(gone)).toContain("は --tell のサブコマンドではありません");
		expect(refusal("agent", "status", "a1")).toContain("agent のあとには list");
		expect(refusal("workspace", "status", "w1")).toContain(
			"workspace のあとには list",
		);
		expect(refusal("profile", "show")).toContain("profile のあとには list");
		expect(refusal("command", "show")).toContain("command のあとには list");
		expect(refusal("session", "show")).toContain(
			"session のあとには list か meta",
		);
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
			"--worktree-name は --worktree <branch> のフォルダ名です。ブランチも付けてください。",
		);
		expect(refusal("workspace", "remove", ".")).toContain(
			'のどれかを付けてください ("remove" ではなく)',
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
		expect(refusal("workspace", "show")).toBe("<w> を付けてください。");
		expect(told("workspace", "manage", "w1")).toEqual({
			verb: "workspace-manage",
			workspace: "w1",
		});
		expect(refusal("workspace", "manage")).toBe("<w> を付けてください。");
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
			),
		).toEqual({
			verb: "agent-new",
			workspace: "w1",
			profile: "claude",
			name: "API fix",
			prompt: "fix it",
		});
	});

	// DevHub decides GUI or TUI by the
	// profile's kind; the flags that chose it are refused, saying so.
	it("refuses --gui and --tui wherever an agent starts, saying DevHub decides it", () => {
		for (const flag of ["--gui", "--tui"] as const)
			for (const line of [
				["agent", "new", "--workspace", "w", "--profile", "claude", flag],
				["issue", "assign", "https://github.com/o/r/issues/7", "--root", flag],
				["orchestrator", "start", "--root", "/srv/o", flag],
				["agent", "resume", "c1aa-0001", flag],
			])
				expect(refusal(...line)).toBe(
					`${flag} はなくなりました。GUI か TUI かは DevHub がプロファイルの種類で決めます (GUI のある種類は GUI、custom だけが TUI)。${flag} を外して、同じコマンドをもう一度実行してください。`,
				);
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
			"--managed と --unmanaged は一緒に使えません",
		);
		expect(told("agent", "manage", "A")).toEqual({
			verb: "agent-manage",
			agent: "A",
		});
		expect(refusal("agent", "unmanage", "A")).toMatch(/^agent のあとには /u);
		expect(refusal("workspace", "unmanage", "W")).toMatch(
			/^workspace のあとには /u,
		);
		for (const verb of [
			["agent", "new"],
			["issue", "assign", "u"],
		])
			expect(refusal(...verb, "--unmanaged", "--task", "3")).toBe(
				"--unmanaged と --task は一緒に使えません。タスクに付けるなら --managed、マスターのものにするなら --task を外してください。",
			);
		expect(
			told("agent", "new", "--managed", "--task", "3", "--primary"),
		).toEqual({
			verb: "agent-new",
			managed: true,
			task: 3,
			role: "primary",
		});
	});

	it("requires --primary or --secondary with a task, never choosing one", () => {
		expect(
			told("agent", "new", "--managed", "--task", "3", "--secondary"),
		).toMatchObject({ task: 3, role: "secondary" });
		expect(refusal("agent", "new", "--managed", "--task", "3")).toMatch(
			/^agent new --task には --primary か --secondary を付けてください/u,
		);
		expect(refusal("agent", "new", "--managed", "--primary")).toMatch(
			/--task <t> を一緒に付けるか/u,
		);
		expect(
			refusal("agent", "new", "--task", "3", "--primary", "--secondary"),
		).toMatch(/一緒に使えません/u);
		expect(refusal("issue", "assign", "u", "--task", "3")).toMatch(
			/^issue assign --task には --primary か --secondary を付けてください/u,
		);
		expect(refusal("issue", "assign", "u", "--secondary")).toMatch(
			/--task <t> を一緒に付けるか/u,
		);
		expect(told("task", "bind", "3", "A", "--primary")).toEqual({
			verb: "task-bind",
			id: 3,
			agents: ["A"],
			role: "primary",
		});
		expect(told("task", "bind", "3", "A", "B", "--secondary")).toMatchObject({
			agents: ["A", "B"],
			role: "secondary",
		});
		expect(refusal("task", "bind", "3", "A")).toMatch(
			/--primary.*--secondary/u,
		);
		expect(refusal("task", "bind", "3", "A", "B", "--primary")).toMatch(
			/主担当は 1 体/u,
		);
		expect(told("task", "primary", "3", "A")).toEqual({
			verb: "task-primary",
			id: 3,
			agent: "A",
		});
		expect(refusal("task", "primary", "3")).toMatch(
			/^task primary には <task> <agent> を付けてください/u,
		);
	});

	it("refuses agent keep, saying the task way of parking an agent", () => {
		expect(refusal("agent", "keep", "A", "--note", "x")).toMatch(
			/task bind T A --primary.*task after T.*task gate new --before T/u,
		);
	});

	it("names after a noun every verb the cards have of it, and how each is typed", () => {
		const cards = Object.values(VERB_CARDS).filter((card) => "takes" in card);
		const spelled = cards.map((card) => card.spelled.split(" "));
		const nouns = new Set(
			spelled.flatMap((words) =>
				words.slice(1).map((_word, at) => words.slice(0, at + 1).join(" ")),
			),
		);
		// One that is a verb itself is read as that; `task` alone is the list.
		for (const verb of spelled) nouns.delete(verb.join(" "));
		expect(nouns.size).toBeGreaterThan(15);
		for (const noun of nouns) {
			const said = refusal(...noun.split(" "), "no-such-verb");
			const [named, ...forms] = said.split("\n");
			const under = cards.filter(({ spelled }) =>
				spelled.startsWith(`${noun} `),
			);
			const following = under.map(
				({ spelled }) => spelled.slice(noun.length + 1).split(" ")[0]!,
			);
			expect({
				noun,
				named: /のあとには (.*?) (?:のどれか)?を付けて/u
					.exec(named!)?.[1]
					?.split(/、| か /u),
			}).toEqual({ noun, named: [...new Set(following)] });
			for (const verb of Object.keys(VERB_CARDS) as CardedVerb[])
				if (VERB_CARDS[verb].spelled.startsWith(`${noun} `))
					for (const { synopsis } of helpEntriesOf(verb))
						expect(forms).toContain(`  ${synopsis.split("\n")[0]!}`);
		}
	});

	it("refuses words it would otherwise pass over", () => {
		// Past a deadline's own; a time typed apart from its date is half of it.
		expect(refusal("task", "deadline", "3", "2026-11-10", "x")).toMatch(
			/^task deadline には/u,
		);
		expect(refusal("task", "deadline", "3", "2026-11-10", "18:00")).toContain(
			"2026-11-10T18:00",
		);
		expect(refusal("task", "deadline", "3", "2026-11-10 (金)")).toMatch(
			/ISO の日時/u,
		);
		// A list of nodes that names none.
		for (const none of ["", " ", ","]) {
			expect(refusal("task", "new", "--title", "t", "--after", none)).toMatch(
				/^--after には計画のノード/u,
			);
			expect(refusal("task", "after", "3", none)).toMatch(
				/^task after には計画のノード/u,
			);
		}
		expect(told("task", "after", "3", "4,", "5")).toMatchObject({
			refs: ["t4", "t5"],
		});
		// A second way to say the prompt, whose words one of the two lost.
		expect(
			refusal("issue", "assign", "u", "--prompt", "a", "--prompt-extra", "b"),
		).toMatch(/^--prompt-extra はなくなりました/u);
		expect(
			refusal(
				...["escalation", "screen", "4", "answer", "--text", "t"],
				...["--reason", "r", "--incomplete"],
			),
		).toMatch(/^answer に --incomplete は付けられません/u);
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
			/--model にはモデル名を渡してください: haiku、sonnet、opus、fable、または .*完全なモデル id/u,
		);
		expect(refusal("agent", "new", "--model", "-x")).toMatch(/--model/u);
		expect(TELL_USAGE).toContain("[--model haiku|sonnet|opus|fable|<id>]");
	});

	it("reads agent new and issue assign with --task", () => {
		expect(
			told(
				"agent",
				"new",
				"--workspace",
				"w",
				"--managed",
				"--task",
				"task=4",
				"--primary",
			),
		).toMatchObject({ verb: "agent-new", task: 4 });
		expect(
			told(
				"issue",
				"assign",
				"https://github.com/o/r/issues/1",
				"--root",
				"--task",
				"#5",
				"--primary",
			),
		).toMatchObject({ verb: "issue-assign", task: 5 });
		expect(refusal("agent", "new", "--task", "x", "--primary")).toMatch(
			/はタスクの id ではありません/u,
		);
	});

	it("reads issue assign with a branch of the caller's choosing", () => {
		expect(
			told(
				"issue",
				"assign",
				"https://github.com/o/r/issues/123",
				"--branch",
				"123-fix-login-timeout",
				"--prompt",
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
			parseTellArguments([
				"agent",
				"send",
				"a1",
				"--text",
				"please",
				"--also",
				"this",
			]),
		).toEqual({
			kind: "invalid",
			message: "--also はここでは使えないオプションです。",
		});
		// Text is a flag's value, never
		// positional words (`TEXT_RULE`), as in every verb.
		for (const words of [
			["agent", "send", "a1", "please"],
			["agent", "send", "a1", "--", "please"],
			["notify", "done"],
			["trouble", "new", "Wrong pane", "--body", "b", "--no-task"],
		]) {
			const said = refusal(...words);
			expect(said).toContain(TEXT_RULE);
			expect(said).toMatch(/--(text|title) /u);
		}
		expect(told("agent", "send", "a1", "--text", "-")).toEqual({
			verb: "agent-send",
			agent: "a1",
			text: "-",
		});
		expect(told("agent", "interrupt", "a1")).toEqual({
			verb: "agent-interrupt",
			agent: "a1",
		});
		// A goal: its objective is text, like every verb's; pause, resume
		// and clear are words of their own and take none.
		expect(
			told("agent", "goal", "a1", "--text", "-", "--budget", "50000"),
		).toEqual({
			verb: "agent-goal",
			agent: "a1",
			action: "set",
			text: "-",
			budget: 50000,
		});
		expect(told("agent", "goal", "a1", "clear")).toEqual({
			verb: "agent-goal",
			agent: "a1",
			action: "clear",
		});
		expect(refusal("agent", "goal", "a1")).toContain("--text");
		expect(refusal("agent", "goal", "a1", "pause", "--text", "x")).toContain(
			"pause",
		);
		expect(refusal("agent", "goal", "a1", "ship", "it")).toContain("--text");
		// A loop: as a goal, its Agent left out for the asker's own.
		expect(
			told("agent", "loop", "--every", "45m", "--times", "1", "--text", "x"),
		).toEqual({
			verb: "agent-loop",
			action: "set",
			text: "x",
			every: 45 * 60_000,
			times: 1,
		});
		expect(told("agent", "loop", "next", "20m")).toEqual({
			verb: "agent-loop",
			action: "next",
			every: 20 * 60_000,
		});
		expect(told("agent", "loop", "a1", "stop")).toEqual({
			verb: "agent-loop",
			agent: "a1",
			action: "stop",
		});
		expect(refusal("agent", "loop")).toContain("--text");
		expect(refusal("agent", "loop", "next")).toContain("next 20m");
		expect(refusal("agent", "loop", "--every", "x", "--text", "y")).toContain(
			"5m",
		);
		expect(refusal("agent", "loop", "a1", "ship", "it")).toContain("--text");
		expect(told("agent", "requests", "a1")).toEqual({
			verb: "agent-requests",
			agent: "a1",
		});
		expect(told("agent", "wait", "a1")).toEqual({
			verb: "agent-wait",
			agent: "a1",
			until: "any",
			timeoutSeconds: DEFAULT_AGENT_WAIT_SECONDS,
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
			"許可の確認",
		);
		expect(refusal("agent", "answer", "a1", "r1", "--deny")).toContain(
			"許可の確認",
		);
	});

	it("refuses what it does not know, in a sentence", () => {
		expect(refusal("launch-missiles")).toContain(
			"は --tell のサブコマンドではありません",
		);
		expect(refusal("agent", "list", "--bogus")).toContain("--bogus");
		expect(refusal("agent", "list", "extra")).toContain("extra");
		expect(refusal("agent", "dance")).toContain("agent のあとには list");
	});

	it("reads run, focus and notify", () => {
		expect(told("run", "next_agent")).toEqual({
			verb: "run",
			command: "next_agent",
		});
		expect(told("focus", "a1")).toEqual({ verb: "focus", target: "a1" });
		expect(told("notify", "--text", "all done")).toEqual({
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
		expect(refusal("term", "keys", "%3", "<CR>")).toMatch(
			/はペーンを指していません/,
		);
		expect(refusal("term", "wait", "self")).toMatch(/のどれか 1 つ/);
		expect(refusal("pane", "resize", "self")).toMatch(/--width か --height/);
	});

	it("refuse a name no Agent may have, in every verb that gives one", () => {
		const long = "あ".repeat(257);
		for (const line of [
			["agent", "new", "--name", long],
			["agent", "rename", "7f3a", long],
			["agent", "resume", "7f3a", "--name", long],
			["issue", "assign", "u", "--name", long],
		])
			expect(refusal(...line), line.join(" ").slice(0, 20)).toMatch(
				/256 文字以内の名前/u,
			);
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
		expect(refusal("agent", "stop", "A1", "B2")).toMatch(/は余分です/);
		// No sheet to answer and nothing to force: the command is the decision.
		expect(refusal("agent", "stop", "A1", "--force")).toMatch(
			/使えないオプション/,
		);
	});

	it("reads wait --any and --all over named agents, or all of a workspace", () => {
		expect(told("agent", "wait", "--any", "A1", "B2")).toEqual({
			verb: "agent-wait-many",
			mode: "any",
			agents: ["A1", "B2"],
			until: "any",
			timeoutSeconds: DEFAULT_AGENT_WAIT_SECONDS,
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
		expect(refusal("agent", "wait", "--any", "--all")).toMatch(
			/一緒に使えません/,
		);
		expect(refusal("agent", "wait", "A1", "--workspace", "w")).toMatch(
			/--any か --all と一緒に/,
		);
		expect(refusal("agent", "wait", "--any", "--timeout", "601")).toMatch(
			/1 から 600 の数/,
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
		expect(refusal("session", "list", "--limit", "0")).toMatch(/1 から/);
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
		expect(refusal("link", "file", "a.ts:0")).toMatch(/1 から数えます/u);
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
				/^--replaces はなくなりました。.*escalation edit <id>.*escalation reraise <id>/u,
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
			"--integrates はここでは使えないオプションです。",
		);
		expect(refusal("task", "conflict", "3", "4")).toMatch(
			/^task のあとには .*のどれかを付けてください \("conflict" ではなく\)/u,
		);
		expect(told("task", "priority", "set", "7", "%3")).toEqual({
			verb: "task-priority",
			order: [7, 3],
		});
		expect(refusal("task", "priority", "7", "--before", "3")).toMatch(
			/task priority のあとには set/u,
		);
		expect(refusal("task", "priority", "set", "7", "--after", "3")).toContain(
			"--after",
		);
		expect(refusal("task", "after", "1", "2", "--rev", "4")).toContain("--rev");
		expect(refusal("task", "order", "7")).toMatch(/^task のあとには/u);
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
			/^escalation edit には --title <t>、--body <text>\|- \(出る前の自分の下書きだけ.*--agent <id>/u,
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
		).toMatch(/マスターの言葉を捨てません/u);
		expect(refusal("orchestrator", "forks", "drop")).toMatch(
			/^orchestrator forks drop には/u,
		);
		// No state is acknowledged: it holds until it is settled.
		expect(refusal("state", "ack", "task=1")).not.toBe("");
		// No manual status: it is the plan's.
		expect(refusal("task", "new", "--title", "t", "--status", "waiting")).toBe(
			"--status はここでは使えないオプションです。",
		);
		// A priority is a number, never a word.
		expect(refusal("task", "new", "--title", "t", "--priority", "high")).toBe(
			'優先度は数です (大きいほど先)。"high" は使えません。',
		);
		expect(
			told("task", "new", "--title", "t", "--priority", "1.5"),
		).toMatchObject({
			priority: { value: 1.5 },
		});
		expect(refusal("task", "edit", "3", "--priority-note", "x")).toBe(
			"--priority-note はここでは使えないオプションです。",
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
			/task deps set には <task>=/u,
		);
		expect(refusal("task", "deps", "set", "3=1", "%3=2")).toMatch(
			/に %3 が 2 回あります/u,
		);
		expect(refusal("task", "deps", "set")).toMatch(/1 つ以上/u);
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
		expect(told("task", "bind", "3", "a", "b", "--secondary")).toEqual({
			verb: "task-bind",
			id: 3,
			agents: ["a", "b"],
			role: "secondary",
		});
		expect(refusal("task", "bind", "3", "a", "b")).toMatch(
			/task bind には <task> <agent> --primary/u,
		);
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
			/task done --note はなくなりました/u,
		);
		expect(refusal("task", "done", "3")).toMatch(/task done には --body/u);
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
			/task list の --all はなくなりました/u,
		);
		expect(refusal("task", "plan", "--all")).toMatch(
			/task plan の --all はなくなりました/u,
		);
		expect(refusal("task", "edit", "3")).toMatch(/task edit には/u);
		expect(refusal("task", "status", "3", "done")).toMatch(
			/task status はなくなりました。タスクの状態は計画から導かれます/u,
		);
		expect(refusal("task", "after", "3", "x")).toMatch(/計画のノード/u);
		expect(refusal("task", "new")).toMatch(/--title を付けてください/u);
		expect(refusal("task", "link", "3")).toMatch(/<task> <pull request>/u);
		// One controlling Issue: what set or placed other links is refused by name.
		expect(
			refusal("task", "new", "--title", "t", "--link", "https://x.test/"),
		).toMatch(/^task new --link はなくなりました。.*--issue <Issue の URL>/u);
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
		).toMatch(/^task link --under \/ --not-under はなくなりました/u);
		expect(
			refusal("task", "link", "3", "https://github.com/o/r/pull/2=label"),
		).toMatch(/もうラベルがありません/u);
		expect(
			refusal(
				"task",
				"link",
				"3",
				"https://github.com/o/r/pull/2",
				"https://github.com/o/r/pull/3",
			),
		).toMatch(/pull request 1 つ/u);
		expect(told("task", "link", "3", "https://github.com/o/r/pull/2")).toEqual({
			verb: "task-link",
			id: 3,
			url: "https://github.com/o/r/pull/2",
		});
		expect(refusal("task", "deadline", "3", "soon")).toMatch(/ISO の日時/u);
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
			/escalation recheck はなくなりました。DevHub は、メンバーが動き出したとき、タスクが閉じたとき、マスターが一括再確認したとき \(orchestrator recheck\)/u,
		);
		expect(refusal("escalation", "return", "4", "--reason", "x")).toMatch(
			/escalation return はなくなりました。.*escalation screen ID answer --text/u,
		);
		expect(refusal("escalation", "release", "4", "--reason", "x")).toMatch(
			/escalation release はなくなりました。.*escalation screen ID release --reason/u,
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
					`${flags[0]!} は escalation new からなくなりました.*種類を名前で選びません: マスターに聞くことは escalation new --task N --title T`,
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
		expect(
			told("escalation", "screen", "4", "release", "--reason", "r"),
		).toEqual({
			verb: "escalation-screen",
			id: 4,
			verdict: "release",
			reason: "r",
		});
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
			),
		).toEqual({
			verb: "escalation-screen",
			id: 4,
			verdict: "answer",
			text: "先にテストを",
			reason: "r",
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
		).toMatch(/--as はなくなりました。種類はメンバーが選び/u);
		// Sending back is the screener's: the leader answers for the master.
		for (const gone of ["return", "send-back"])
			expect(
				refusal("escalation", "screen", "4", gone, "--reason", "r"),
			).toMatch(
				new RegExp(
					`${gone} はなくなりました。文面だけで判断できないものはスクリーナーが差し戻しています。.*answer --text`,
					"u",
				),
			);
		expect(
			refusal("escalation", "screen", "4", "leader", "--reason", "r"),
		).toMatch(/leader はなくなりました。あなたがリーダーです/u);
		expect(
			refusal("escalation", "screen", "4", "withdraw", "--reason", "r"),
		).toMatch(/withdraw はなくなりました: escalation withdraw ID/u);
		expect(refusal("escalation", "screen", "4", "release")).toMatch(
			/--reason "<理由>" を付けてください/u,
		);
		expect(
			refusal("escalation", "screen", "4", "answer", "--reason", "r"),
		).toMatch(/answer には --text/u);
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
		).toMatch(/answer にだけ付けます/u);
		expect(
			refusal("escalation", "screen", "4", "maybe", "--reason", "r"),
		).toMatch(/には判定を付けてください/u);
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
			/--event "ci_broken" は DevHub が知らせるイベントではありません/u,
		);
		expect(refusal(...raise("--pr", PR))).toMatch(
			/^--pr は --event で止める通知の pull request です/u,
		);
		expect(
			refusal(
				...raise("--step", "publish", "--event", "ci_failing", "--pr", PR),
			),
		).toMatch(/^--step と --event は一緒に使えません/u);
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
		// An approval's or a mute's buttons are by rule: --option on one is
		// passed on, and DevHub refuses it together with what else needs the
		// task, such as the contact.
		expect(
			told(...raise("--event", "no_progress", "--option", "a")),
		).toMatchObject({ kind: "suppress_event", options: ["a"] });
		// What the command line shows is named at once.
		expect(
			refusal(
				"escalation",
				"new",
				"--task",
				"2",
				"--pr",
				"https://example.com",
			),
		).toMatch(
			/^直すことが 3 つあります.*\n1\. --title を付けてください。\n2\. --pr は --event で止める通知の pull request です.*\n3\. --body を付けてください/su,
		);
		for (const kind of ["proceed", "question", "done", "approval"])
			expect(refusal(...raise("--kind", kind)), kind).toMatch(
				/^--kind は escalation new からなくなりました。.*種類を名前で選びません/u,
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
			/--state answered はなくなりました/u,
		);
		expect(told("escalation", "list", "--cause", "gate.check")).toEqual({
			verb: "escalation-list",
			cause: "gate.check",
		});
		// Gone: DevHub closes a task's questions itself on the person's words.
		expect(refusal("escalation", "resolve", "4")).toMatch(
			/escalation resolve はなくなりました。開いている問いは答えか .*withdraw/u,
		);
	});
});

// --meta where it is no flag says where it
// goes, and that task new needs none.
describe("a misplaced --meta", () => {
	it("says which commands take it, and that the parent is DevHub's", () => {
		const said = refusal(
			"task",
			"new",
			"--title",
			"fork の作業",
			"--meta",
			"parent=bbbb2222",
		);
		expect(said).toMatch(/^--meta はこのコマンドには付けられません/u);
		expect(said).toContain("agent new、issue assign");
		expect(said).toContain("agent list、session list");
		expect(said).toContain("parent は DevHub が付けます");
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
		// The conditions too, given whole.
		expect(
			told(
				"task",
				"gate",
				"edit",
				"g3",
				"--until",
				"external:Bob",
				"--until",
				"time:2026-11-20T09:00",
			),
		).toEqual({
			verb: "task-gate-edit",
			id: 3,
			until: [
				{ kind: "external", what: "Bob" },
				{ kind: "time", at: Date.parse("2026-11-20T09:00") },
			],
		});
		expect(refusal("task", "gate", "edit", "g3")).toBe(
			"task gate edit には --until、--by、--expect、--note のどれかを付けてください。",
		);
		expect(
			refusal("task", "gate", "edit", "g3", "--until", "lane-left:#1"),
		).toMatch(/lane-left: はなくなりました/u);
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
			/task gate wait には --note/u,
		);
		expect(told("task", "gate", "remove", "gate=3")).toEqual({
			verb: "task-gate-remove",
			id: 3,
		});
	});

	// A refused --expect says which forms it
	// takes, with examples, on new and on edit alike.
	it("says which forms --expect takes when it refuses one, on new and on edit", () => {
		const forms = [
			["task", "gate", "edit", "g3"],
			[
				"task",
				"gate",
				"new",
				"--before",
				"3",
				"--until",
				"external:x",
				"--by",
				"upstream maintainer",
			],
		];
		for (const head of forms) {
			// A date and a time split by a space, unquoted: the time is not
			// "extra", it is half of the date.
			const split = refusal(...head, "--expect", "2026-12-20", "18:00");
			expect(split).toMatch(
				/--expect の日時が空白で 2 つに分かれています \("2026-12-20" と "18:00"\)/u,
			);
			expect(split).toContain("--expect 2026-12-20T18:00");
			// A form it does not take: both forms, with examples.
			for (const bad of ["1w", "1.5h", "12-20 18:00"]) {
				const said = refusal(...head, "--expect", bad);
				expect(said).toContain(JSON.stringify(bad));
				expect(said).toMatch(/期間 \(整数と単位 s・m・h・d: 90m、2h、3d\)/u);
				expect(said).toMatch(/日時 \(2026-12-20T18:00、2026-12-20\)/u);
			}
		}
		// The same split in a time: condition.
		expect(
			refusal(
				"task",
				"gate",
				"new",
				"--before",
				"3",
				"--until",
				"time:2026-12-20",
				"18:00",
				"--expect",
				"1d",
			),
		).toContain("--until time:2026-12-20T18:00");
	});

	it("refuses an unknown kind with the list, a bad item, a short interval, a gate that holds nothing", () => {
		const gate = (...rest: string[]) =>
			refusal("task", "gate", "new", "--before", "3", ...rest);
		expect(gate("--until", "deployed:x")).toMatch(/cmd:、.*external:/u);
		expect(gate("--until", "changed:#12")).toMatch(
			/は Issue でも PR でもありません/u,
		);
		expect(gate("--until", "checks-passed:acme/web#12")).toMatch(
			/はなくなりました/u,
		);
		expect(gate("--until", "lane-left:#12")).toMatch(
			/lane-left: はなくなりました/u,
		);
		expect(gate("--until", "changed:#12")).toMatch(
			/は Issue でも PR でもありません/u,
		);
		expect(gate("--until", "cmd:true every=10s")).toMatch(
			/1m 以上にしてください/u,
		);
		expect(gate("--until", "time:soon")).toMatch(/ISO の日時/u);
		expect(gate("--until", "task-done:7")).toMatch(/計画の辺です/u);
		expect(gate()).toMatch(/には --until/u);
		expect(refusal("task", "gate", "new", "--until", "cmd:true")).toMatch(
			/には --before/u,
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
	// A section's heading (unindented) ends the command before it: what
	// follows it before the next command (a section's examples) is not its.
	let current: { words: string[]; synopsis: string } | undefined;
	for (const line of TELL_USAGE.split("\n")) {
		if (/^\S/u.test(line)) {
			current = undefined;
			continue;
		}
		const head = /^ {2}([a-z].*)$/u.exec(line);
		if (head !== null) {
			const left = head[1]!.split(/\s{2,}/u)[0]!;
			const words: string[] = [];
			for (const word of left.split(" ")) {
				if (!/^[a-z][a-z-]*$/u.test(word)) break;
				words.push(word);
			}
			current = { words, synopsis: left };
			all.push(current);
			continue;
		}
		const more = /^( {3,})(\S.*)$/u.exec(line);
		if (more !== null && more[1]!.length < 35 && current !== undefined)
			current.synopsis += ` ${more[2]!.split(/\s{2,}/u)[0]!}`;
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
					parsed.message.startsWith(`${flag} はここでは使えないオプションです`)
				)
					refused.push(`${words.join(" ")} ${flag}`);
			}
		expect(refused).toEqual([]);
	});

	it("--help or -h is help wherever it stands before a --, for every command; after -- it is text (model/argumentWords.ts)", () => {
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

	it("--help on a command says that command alone, on a noun its commands, and the whole on neither", () => {
		const said = (...argv: string[]) => {
			const parsed = parseTellArguments(argv);
			if (parsed.kind !== "tell" || parsed.command.verb !== "help")
				throw new Error("not help");
			return tellHelp(parsed.command.of);
		};
		const one = said("escalation", "reraise", "3", "--help");
		expect(one).toMatch(/^ {2}escalation reraise <id>/u);
		expect(one).not.toMatch(/^ {2}escalation new/mu);
		// Wherever it stands, and whatever goes before the command.
		expect(said("--json", "-h", "escalation", "reraise")).toBe(one);
		const noun = said("escalation", "--help");
		expect(noun).toContain("escalation reraise <id>");
		expect(noun).toMatch(/^ {2}escalation new/mu);
		expect(noun).not.toMatch(/^ {2}trouble new/mu);
		expect(said("--as", "x", "escalation", "reraise", "--help")).toBe(one);
		expect(said("--help")).toBe(TELL_USAGE);
		expect(said("no-such-command", "--help")).toBe(TELL_USAGE);
		// Every command has something of its own said.
		for (const { spelled } of Object.values(VERB_CARDS))
			if (spelled !== "help")
				expect(said(...spelled.split(" "), "--help"), spelled).not.toBe(
					TELL_USAGE,
				);
	});

	it("an option no command knows is refused in a positional place too, never taken as a title, a name or text (model/argumentWords.ts)", () => {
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
		// A flag's value is text, whatever it looks like.
		expect(told("agent", "send", "a1", "--text", "-v を付けて")).toMatchObject({
			verb: "agent-send",
			text: "-v を付けて",
		});
		expect(told("notify", "--text", "- 一件目")).toMatchObject({
			text: "- 一件目",
		});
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
			).toContain("--folder はここでは使えないオプションです。");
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

describe("agent-access", () => {
	it("reads an Agent and each grant to check or uncheck", () => {
		expect(told("agent-access", "alice")).toEqual({
			verb: "agent-access-show",
			agent: "alice",
		});
		expect(told("agent-access", "alice", "private=off")).toMatchObject({
			verb: "agent-access-take",
		});
		expect(
			told("agent-access", "a1", "private=on", "full_session=off"),
		).toEqual({
			verb: "agent-access",
			agent: "a1",
			set: [
				{ grant: "private", on: true },
				{ grant: "full_session", on: false },
			],
		});
	});

	it("refuses no Agent, an unknown grant and a word that is not on or off", () => {
		expect(refusal("agent-access")).toMatch(/<agent>/u);
		expect(refusal("agent-access", "a1", "full=on")).toMatch(/full_session/u);
		expect(refusal("agent-access", "a1", "private=yes")).toMatch(/<grant>=on/u);
	});
});

describe("secrets exec", () => {
	it("reads each --env and --stdin reference, and the program's argv after -- word for word", () => {
		expect(
			told(
				"secrets",
				"exec",
				"--env",
				"GITHUB_TOKEN=devhub://local/github-token",
				"--stdin",
				"devhub://local/api-header",
				"--",
				"curl",
				"-sS",
				"-H",
				"@-",
				"--help",
				"https://api.example.com/",
			),
		).toEqual({
			verb: "secrets-exec",
			env: [{ name: "GITHUB_TOKEN", ref: "devhub://local/github-token" }],
			stdin: "devhub://local/api-header",
			argv: ["curl", "-sS", "-H", "@-", "--help", "https://api.example.com/"],
		});
	});

	it("refuses no --, no program, no secret, a malformed --env, a variable twice and a word before --", () => {
		expect(
			refusal("secrets", "exec", "--env", "A=devhub://x/y", "curl"),
		).toMatch(/-- のあと/u);
		expect(refusal("secrets", "exec", "--env", "A=devhub://x/y", "--")).toMatch(
			/プログラムを書いて/u,
		);
		expect(refusal("secrets", "exec", "--", "curl")).toMatch(
			/--env <VAR>=<参照> か --stdin <参照>/u,
		);
		expect(
			refusal("secrets", "exec", "--env", "1A=devhub://x/y", "--", "curl"),
		).toMatch(/--env <VAR>=<参照>/u);
		expect(refusal("secrets", "exec", "--env", "TOKEN", "--", "curl")).toMatch(
			/--env <VAR>=<参照>/u,
		);
		expect(
			refusal(
				"secrets",
				"exec",
				"--env",
				"A=devhub://x/y",
				"--env",
				"A=devhub://x/z",
				"--",
				"curl",
			),
		).toMatch(/2 回/u);
		expect(
			refusal("secrets", "exec", "curl", "--env", "A=devhub://x/y", "--", "x"),
		).toMatch(/-- の前には書けません/u);
	});

	it("is in the usage", () => {
		expect(TELL_USAGE).toContain(
			"\n  secrets exec [--env <VAR>=<reference>]...",
		);
	});
});

describe("secrets askpass", () => {
	it("reads ssh's one prompt", () => {
		expect(
			told("secrets", "askpass", "--", "alice@build.example.com's password: "),
		).toEqual({
			verb: "secrets-askpass",
			prompt: "alice@build.example.com's password: ",
		});
		// ssh runs it with the prompt alone, no `--`.
		expect(
			told(
				"secrets",
				"askpass",
				"Enter passphrase for key '/home/user/.ssh/id': ",
			),
		).toEqual({
			verb: "secrets-askpass",
			prompt: "Enter passphrase for key '/home/user/.ssh/id': ",
		});
		expect(told("secrets", "askpass", "--", "--looks like a flag")).toEqual({
			verb: "secrets-askpass",
			prompt: "--looks like a flag",
		});
	});

	it("refuses no prompt, and two", () => {
		expect(refusal("secrets", "askpass")).toMatch(/問いを 1 つ取ります/u);
		expect(refusal("secrets", "askpass", "--", "a", "b")).toMatch(
			/問いを 1 つ取ります/u,
		);
	});

	it("is in the usage", () => {
		expect(TELL_USAGE).toContain("\n  secrets askpass [--] <prompt>");
	});
});

describe("agent-access for the grant beside the browser's", () => {
	it("checks or unchecks secrets_for_programs as it does a browser grant", () => {
		expect(told("agent-access", "a1", "secrets_for_programs=on")).toEqual({
			verb: "agent-access",
			agent: "a1",
			set: [{ grant: "secrets_for_programs", on: true }],
		});
	});
});
