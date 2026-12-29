import { tick } from "./forks.testKit.js";
import { anAgentId } from "../../model/ids.testKit.js";
import { agentAs } from "../../model/agents.testKit.js";
import { describe, expect, it } from "vitest";
import {
	entryId,
	type TranscriptEntry,
	type UserOrigin,
} from "../../model/conversation.js";
import {
	leaderTurnOf,
	readWords,
	RouterWords,
	unreadWordsReport,
	WordsUnread,
	wordsNote,
	wordsPrompt,
	wordsVerdict,
	WORDS_READ_EVERY_MS,
	type LeaderTurn,
	type UnreadWords,
	type WordsVerdict,
} from "./leaderWords.js";

function user(id: string, text: string, origin: UserOrigin): TranscriptEntry {
	return {
		kind: "user",
		id,
		parent: null,
		text,
		images: [],
		origin,
		rewindable: true,
	} as unknown as TranscriptEntry;
}

function said(id: string, markdown: string): TranscriptEntry {
	return {
		kind: "assistant",
		id,
		parent: null,
		blocks: [{ kind: "text", markdown }],
		streaming: false,
	} as unknown as TranscriptEntry;
}

function ended(id: string): TranscriptEntry {
	return {
		kind: "turn-end",
		id,
		outcome: "succeeded",
	} as unknown as TranscriptEntry;
}

describe("the step on a leader's last words", () => {
	it("asks with the words, and reads YES / NO off its first line", () => {
		expect(wordsPrompt("マスターへ: 見てください")).toContain(
			"マスターへ: 見てください",
		);
		expect(wordsVerdict("YES")).toBe("master");
		expect(wordsVerdict("\n **no**\n理由")).toBe("record");
		expect(wordsVerdict("たぶん")).toBeUndefined();
	});

	it("is a failure, never a verdict, with no profile or a reply that is neither", async () => {
		await expect(
			readWords(() => Promise.resolve(undefined), "x"),
		).rejects.toThrow(/プロファイル/u);
		await expect(
			readWords(() => Promise.resolve("maybe"), "x"),
		).rejects.toThrow(/YES でも NO でもない/u);
		await expect(readWords(() => Promise.resolve("YES"), "x")).resolves.toBe(
			"master",
		);
	});

	it("quotes the words back to the leader and names the escalation", () => {
		const note = wordsNote("一行目\n二行目");
		expect(note).toMatch(/^システム: /u);
		expect(note).toContain("> 一行目\n> 二行目");
		expect(note).toContain("devhub --tell escalation new --task");
	});
});

describe("the main leader's last turn", () => {
	it("is the turn on its last message, with its origin", () => {
		expect(
			leaderTurnOf([
				user("u1", "a", "person"),
				said("a1", "x"),
				ended("e1"),
				user("u2", "!12 にマスターが答えました", "event"),
				said("a2", "了解。マスター、ほかも見ますか？"),
				ended("e2"),
			]),
		).toEqual({
			asked: "u2",
			origin: "event",
			askedText: "!12 にマスターが答えました",
			over: true,
			text: "了解。マスター、ほかも見ますか？",
		});
		expect(
			leaderTurnOf([user("u1", "a", "event"), said("a1", "x")])?.over,
		).toBe(false);
		expect(leaderTurnOf([])).toBeUndefined();
	});
});

/** A main leader on fake ports, its last turn as the test sets it. */
function routerWords(verdict: WordsVerdict | Error = "master") {
	const state: { turn: LeaderTurn | undefined; now: number } = {
		turn: undefined,
		now: 0,
	};
	const read: string[] = [];
	const told: string[] = [];
	const logs: string[] = [];
	const unread: UnreadWords[] = [];
	const words = new RouterWords({
		turn: () => Promise.resolve(state.turn),
		read: (text) => {
			read.push(text);
			return verdict instanceof Error
				? Promise.reject(verdict)
				: Promise.resolve(verdict);
		},
		tell: (_id, text) => {
			told.push(text);
			return Promise.resolve({ kind: "written", written: 0 });
		},
		now: () => state.now,
		log: (line) => logs.push(line),
		unread: (one) => unread.push(one),
	});
	/** It works a turn, which ends on `turn`. */
	const turn = async (next: LeaderTurn) => {
		words.observe(agentAs({ id: anAgentId("orch"), status: "working" }));
		state.turn = next;
		state.now += WORDS_READ_EVERY_MS;
		words.observe(agentAs({ id: anAgentId("orch"), status: "idle" }));
		await tick();
	};
	return { words, state, read, told, logs, unread, turn };
}

const ON_EVENT: LeaderTurn = {
	asked: entryId("u1"),
	origin: "event",
	askedText: "!12 にマスターが答えました",
	over: true,
	text: "他の件にも当てはめた。マスター、%9 は止めてよいですか？",
};

describe("the main leader's words, read for the master", () => {
	it("tells it once when its turn on DevHub's message ends with words for the master, and never reads its reply to that", async () => {
		const run = routerWords();
		await run.turn(ON_EVENT);
		expect(run.read).toEqual([ON_EVENT.text]);
		expect(run.told).toEqual([wordsNote(ON_EVENT.text!)]);
		await run.turn({
			asked: entryId("u2"),
			origin: "event",
			askedText: `${run.told[0]!}\n\n---\n\n■ リーダーの記憶`,
			over: true,
			text: "マスター、%9 を !20 で上げました",
		});
		expect(run.read).toHaveLength(1);
		expect(run.told).toHaveLength(1);
	});

	it("reads its turn on the person's board words DevHub carried, but never one on what the person typed to it", async () => {
		const run = routerWords();
		await run.turn({ ...ON_EVENT, origin: "person" });
		expect(run.read).toEqual([]);
		await run.turn({
			...ON_EVENT,
			asked: entryId("u2"),
			origin: "person-words",
		});
		expect(run.read).toHaveLength(1);
		expect(run.told).toHaveLength(1);
	});

	it("reads a turn once, only once it is over and was seen at work", async () => {
		const run = routerWords();
		// Idle, never seen at work (a turn from before DevHub started): not read.
		run.state.turn = ON_EVENT;
		// What it is restored as is no reading of it.
		run.words.observe(
			agentAs({ id: anAgentId("orch"), status: "waiting", notRead: true }),
		);
		run.words.observe(agentAs({ id: anAgentId("orch"), status: "idle" }));
		await tick();
		expect(run.read).toEqual([]);
		// Seen at work, idle while its turn is not over yet: read once over.
		run.words.observe(agentAs({ id: anAgentId("orch"), status: "working" }));
		run.state.turn = { ...ON_EVENT, over: false };
		run.state.now += WORDS_READ_EVERY_MS;
		run.words.observe(agentAs({ id: anAgentId("orch"), status: "idle" }));
		await tick();
		expect(run.read).toEqual([]);
		run.state.turn = ON_EVENT;
		run.state.now += WORDS_READ_EVERY_MS;
		run.words.observe(agentAs({ id: anAgentId("orch"), status: "idle" }));
		await tick();
		expect(run.read).toHaveLength(1);
		// The same turn again (a compaction in between): not read twice.
		await run.turn(ON_EVENT);
		expect(run.read).toHaveLength(1);
	});

	it("tells nothing when the words are its record, and raises a check that failed as a trouble", async () => {
		const record = routerWords("record");
		await record.turn(ON_EVENT);
		expect(record.told).toEqual([]);
		expect(record.unread).toEqual([]);
		const failed = routerWords(
			new WordsUnread("no_profile", "短い問いに使えるプロファイルがない"),
		);
		await failed.turn(ON_EVENT);
		expect(failed.told).toEqual([]);
		expect(failed.unread).toHaveLength(1);
		expect(failed.unread[0]!.failure.kind).toBe("no_profile");
		expect(failed.unread[0]!.text).toBe(ON_EVENT.text);
		expect(failed.unread[0]!.on).toContain(ON_EVENT.askedText);
		// Any other failure of the step: its own cause.
		const broke = routerWords(new Error("timed out"));
		await broke.turn(ON_EVENT);
		expect(broke.unread[0]!.failure.kind).toBe("failed");
		expect(broke.unread[0]!.failure.message).toContain("timed out");
	});

	it("raises a note it did not take as a trouble", async () => {
		const run = routerWords();
		const words = new RouterWords({
			turn: () => Promise.resolve(ON_EVENT),
			read: () => Promise.resolve("master"),
			tell: () => Promise.resolve({ kind: "failed" }),
			now: () => WORDS_READ_EVERY_MS,
			log: () => undefined,
			unread: (one) => run.unread.push(one),
		});
		words.observe(agentAs({ id: anAgentId("orch"), status: "working" }));
		words.observe(agentAs({ id: anAgentId("orch"), status: "idle" }));
		await tick();
		expect(run.unread.map((one) => one.failure.kind)).toEqual(["not_taken"]);
	});
});

describe("the trouble on words not checked", () => {
	it("is keyed by its cause, quotes the words and says why", () => {
		const report = unreadWordsReport(
			{
				failure: new WordsUnread(
					"unclear",
					"短い問いの答えが YES でも NO でもない",
				),
				who: "メインのリーダー",
				text: "マスター、%9 は止めてよいですか？\n理由は下に",
				on: "DevHub からのメッセージ「!12 にマスターが答えました」",
			},
			0,
		);
		expect(report.condition).toEqual({
			subject: "devhub",
			kind: "unseen_words",
			marks: "unclear",
		});
		expect(report.title).toContain("リーダーの言葉を確かめられない");
		expect(report.markdown).toContain(
			"理由: 短い問いの答えが YES でも NO でもない",
		);
		expect(report.markdown).toContain(
			"> マスター、%9 は止めてよいですか？\n> 理由は下に",
		);
		expect(report.markdown).toContain("!12 にマスターが答えました");
		expect(report.markdown).not.toMatch(/unseen_words|no_profile|unclear/u);
	});
});
