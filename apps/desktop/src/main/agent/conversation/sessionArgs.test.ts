import { sessionId } from "../../../model/ids.js";
import { describe, it, expect } from "vitest";
import {
	resumeArgs,
	resumedSession,
	resumedWord,
	sideArgs,
	pickedSession,
	withSession,
} from "./sessionArgs.js";
import { forkArgs, forksClaudeSession } from "./claude/sessionArgs.js";
import { sideOf } from "./sessionWords.js";
import { codexStructuredArgs } from "./codex/sessionArgs.js";

describe("the one spelling of a resume", () => {
	it("is the terminal mode's arguments, and reads back from the end of an argv", () => {
		expect(resumeArgs("claude", sessionId("s1"))).toEqual(["--resume", "s1"]);
		expect(resumeArgs("codex", sessionId("t1"))).toEqual(["resume", "t1"]);
		expect(
			resumedSession({
				kind: "claude",
				args: ["--model", "x", "--resume", "s1"],
			}),
		).toBe("s1");
		expect(
			resumedSession({ kind: "codex", args: ["-c", "a=b", "resume", "t1"] }),
		).toBe("t1");
		expect(
			resumedSession({ kind: "claude", args: ["--model", "x"] }),
		).toBeUndefined();
		expect(
			resumedSession({ kind: "codex", args: ["--resume", "t1"] }),
		).toBeUndefined();
		expect(
			resumedSession({ kind: "cursor", args: ["--resume", "s1"] }),
		).toBeUndefined();
	});

	it("tells what is no session's id, which a profile's own arguments can say, from no resume at all", () => {
		expect(
			resumedSession({ kind: "claude", args: ["--resume", "../x"] }),
		).toBeUndefined();
		expect(resumedWord({ kind: "claude", args: ["--resume", "../x"] })).toBe(
			"../x",
		);
		expect(
			resumedWord({ kind: "claude", args: ["--model", "x"] }),
		).toBeUndefined();
	});

	it("is found wherever a rewind or a fork put it", () => {
		const session = sessionId("s1");
		const fork = [...forkArgs(session), "--verbose"];
		expect(pickedSession({ kind: "claude", args: fork })).toBe("s1");
		expect(forksClaudeSession(fork)).toBe(true);
		const cut = [...resumeArgs("claude", session), "--resume-session-at", "m"];
		expect(pickedSession({ kind: "claude", args: cut })).toBe("s1");
		expect(forksClaudeSession(cut)).toBe(false);
	});

	it("begins a side conversation as a fork, which a later resume takes the place of", () => {
		const session = sessionId("s1");
		expect(forksClaudeSession(sideArgs("claude", session))).toBe(true);
		const side = [...sideArgs("codex", session), "-c", "a=b"];
		expect(codexStructuredArgs(side)).toMatchObject({
			args: codexStructuredArgs(["-c", "a=b"]).args,
			forkThreadId: "s1",
			side: true,
		});
		expect(
			withSession({ kind: "codex", args: side }, ["resume", "t2"]),
		).toEqual(["-c", "a=b", "resume", "t2"]);
		expect(sideOf(["acp", ...sideArgs("acp", session), "--pure"])).toEqual({
			rest: ["acp", "--pure"],
			session: "s1",
		});
	});

	it("becomes thread/resume for Codex's app-server, which has no such argument", () => {
		expect(codexStructuredArgs(["-c", "a=b", "resume", "t1"])).toEqual({
			args: ["-c", "a=b", "app-server"],
			resumeThreadId: "t1",
			forkThreadId: undefined,
			side: false,
		});
		expect(codexStructuredArgs(["-c", "a=b"])).toEqual({
			args: ["-c", "a=b", "app-server"],
			resumeThreadId: undefined,
			forkThreadId: undefined,
			side: false,
		});
	});

	it("takes the thread out wherever it is, so options after it never leave app-server a TUI's prompt", () => {
		const trust = ["-c", 'projects={"/r"={trust_level="trusted"}}'];
		expect(
			codexStructuredArgs(["-c", "a=b", "resume", "t1", ...trust]),
		).toEqual({
			args: ["-c", "a=b", ...trust, "app-server"],
			resumeThreadId: "t1",
			forkThreadId: undefined,
			side: false,
		});
		expect(codexStructuredArgs(["fork", "t1", ...trust])).toEqual({
			args: [...trust, "app-server"],
			resumeThreadId: undefined,
			forkThreadId: "t1",
			side: false,
		});
	});

	it("refuses an argv app-server would not be the subcommand of, as DevHub's bug", () => {
		expect(() => codexStructuredArgs(["resume", "t1", "fork", "t2"])).toThrow(
			/^DevHub bug: .* picks 2 threads/u,
		);
		expect(() => codexStructuredArgs(["resume", "--last"])).toThrow(
			/goes on with a thread by its id/u,
		);
		expect(() => codexStructuredArgs(["-c", "a=b", "exec"])).toThrow(
			/^DevHub bug: .* has "exec" where only options belong/u,
		);
		expect(() => codexStructuredArgs(["--search", "-m", "x", "hi"])).toThrow(
			/has "hi" where only options belong/u,
		);
	});

	it("becomes thread/fork for Codex's app-server: fork <thread>, as `codex fork` spells it", () => {
		expect(codexStructuredArgs(["-c", "a=b", "fork", "t1"])).toEqual({
			args: ["-c", "a=b", "app-server"],
			resumeThreadId: undefined,
			forkThreadId: "t1",
			side: false,
		});
		expect(
			withSession(
				{ kind: "codex", args: ["-c", "a=b", "fork", "t1"] },
				resumeArgs("codex", sessionId("t2")),
			),
		).toEqual(["-c", "a=b", "resume", "t2"]);
	});
});

describe("the CLI's argv for a session", () => {
	it("replaces every argument that picks a session, rather than adding to them", () => {
		expect(
			withSession(
				{
					kind: "claude",
					args: ["--model", "x", "--resume", "old", "--verbose"],
				},
				["--resume", "new"],
			),
		).toEqual(["--model", "x", "--verbose", "--resume", "new"]);
		expect(
			withSession(
				{
					kind: "claude",
					args: [
						"--continue",
						"-r",
						"a",
						"--resume=b",
						"--resume-session-at",
						"m1",
						"--resume-session-at=m2",
						"--resume-drops-turn",
						"-c",
						"--model",
						"x",
					],
				},
				["--resume", "s", "--resume-session-at", "m3"],
			),
		).toEqual(["--model", "x", "--resume", "s", "--resume-session-at", "m3"]);
		expect(
			withSession({ kind: "codex", args: ["-c", "a=b", "resume", "old"] }, [
				"resume",
				"new",
			]),
		).toEqual(["-c", "a=b", "resume", "new"]);
		expect(
			withSession({ kind: "codex", args: ["resume", "--last", "-m", "x"] }, [
				"resume",
				"t",
			]),
		).toEqual(["-m", "x", "resume", "t"]);
	});

	it("takes a flag out with its value, and leaves no word of it behind", () => {
		const id = "0199a213-81c0-7800-8aa1-bbab2a035a53";
		for (const picks of [
			["--resume-drops-turn", "u1", "--resume", "old"],
			["--resume-drops-turn=u1", "--resume=old"],
			["--session-id", id],
			[`--session-id=${id}`],
			["--resume", "old", "--fork-session", "--session-id", id],
		])
			expect(
				withSession(
					{ kind: "claude", args: ["--model", "x", ...picks, "--verbose"] },
					["--resume", "new"],
				),
			).toEqual(["--model", "x", "--verbose", "--resume", "new"]);
	});

	it("starts a new session when nothing picks one", () => {
		expect(
			withSession(
				{ kind: "claude", args: ["--resume", "old", "--model", "x"] },
				[],
			),
		).toEqual(["--model", "x"]);
	});

	it("is what a launch resuming a session runs, which reads its session back", () => {
		const args = withSession(
			{ kind: "claude", args: ["--resume", "old"] },
			resumeArgs("claude", sessionId("new")),
		);
		expect(args).toEqual(["--resume", "new"]);
		expect(resumedSession({ kind: "claude", args })).toBe("new");
	});
});
