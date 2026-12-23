import { sessionId } from "../../../model/ids.js";
import { describe, expect, it } from "vitest";
import { entryId } from "../../../model/conversation.js";
import { AcpAdapter } from "./acp/adapter.js";
import { ClaudeAdapter } from "./claude/adapter.js";
import { CodexAdapter } from "./codex/adapter.js";
import {
	isForkAt,
	markLine,
	markOf,
	RESTART_MARK,
	resumeMark,
	rewindMark,
	type JournalMark,
} from "./journalMarks.js";
import { OldJournal } from "./oldJournal.js";
import { ownLineOf, ownLineText } from "./ownLines.js";

describe("a journal's marks", () => {
	it("are read back as they were made", () => {
		const marks: readonly JournalMark[] = [
			{ type: "devhub_restart" },
			{ type: "devhub_resume", session: sessionId("s-1") },
			{ type: "devhub_rewind", from: entryId("user:u1"), fresh: true },
			{ type: "devhub_forked", session: sessionId("s-2") },
			{ type: "devhub_fork_failed", reason: "no server" },
		];
		expect(marks.map((mark) => markOf(markLine(mark)))).toEqual(marks);
		expect(
			[
				RESTART_MARK,
				resumeMark(sessionId("s")),
				rewindMark(entryId("m"), false),
			].map((line) => markOf(line)?.type),
		).toEqual(["devhub_restart", "devhub_resume", "devhub_rewind"]);
	});

	it("of a journal written before a rewind said whether it was fresh are read", () => {
		const journal = new OldJournal();
		expect(
			markOf(journal.received('{"type":"devhub_rewind","message":"user:u1"}')),
		).toEqual({ type: "devhub_rewind", from: "user:u1", fresh: false });
		expect(journal.received(RESTART_MARK)).toBe(RESTART_MARK);
	});

	it("of a journal whose decisions about a usage limit had no number are read in their order", () => {
		const journal = new OldJournal();
		const read = (line: string) => ownLineOf(journal.own(line));
		const old = (stop: object) =>
			read(JSON.stringify({ type: "devhub_limit", record: stop }));
		expect(old({ entry: "t1", at: 5 })).toEqual({
			type: "devhub_limit",
			record: { n: 1, stop: { entry: "t1", at: 5 } },
		});
		expect(old({ entry: "t1" })).toEqual({
			type: "devhub_limit",
			record: { n: 2, stop: { entry: "t1" } },
		});
		const now = {
			type: "devhub_limit",
			record: { n: 3, stop: { entry: "t2" } },
		} as const;
		expect(read(ownLineText(now))).toEqual(now);
	});

	it("that do not say what they are to are skipped by every adapter, and said", () => {
		const options = {
			clientVersion: "0.1.0",
			cwd: "/home/user/project",
			resumeSessionId: undefined,
		};
		for (const adapter of [
			new ClaudeAdapter("boot"),
			new CodexAdapter({ ...options, resumeThreadId: undefined }),
			new AcpAdapter({ ...options, kind: "acp" }),
		]) {
			adapter.received('{"type":"devhub_resume"}');
			expect(adapter.transcript.entries).toMatchObject([{ kind: "notice" }]);
			expect(() => adapter.received(RESTART_MARK)).not.toThrow();
		}
	});

	it("are no line of a CLI's, nor one cut off", () => {
		expect(markOf('{"type":"result"}')).toBeUndefined();
		expect(markOf('{"type":"devhub_history","record":{}}')).toBeUndefined();
		expect(markOf('{"type":"devhub_resume","sess')).toBeUndefined();
	});
});

it("cuts OpenCode's session only at a message's name", () => {
	expect(isForkAt("user:msg_a1")).toBe(true);
	expect(isForkAt("reply:msg_a1")).toBe(true);
	expect(isForkAt("reply:$(true)")).toBe(false);
	expect(isForkAt("msg_a1")).toBe(false);
});
