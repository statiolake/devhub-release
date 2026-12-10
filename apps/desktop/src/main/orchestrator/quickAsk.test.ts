import { describe, expect, it, vi } from "vitest";

// No quick_text step runs a program of its own: each is a GUI session.
vi.mock("node:child_process", () => {
	const refused = () => {
		throw new Error("a quick_text step spawned a process");
	};
	return {
		execFile: refused,
		execFileSync: refused,
		spawn: refused,
		spawnSync: refused,
		exec: refused,
		fork: refused,
	};
});

import type { Transcript, TranscriptEntry } from "../../model/conversation.js";
import {
	QUICK_ASK_TIMEOUT_MS,
	quickAsk,
	quickReplyOf,
	relatedIds,
	relatedPrompt,
	type QuickSessionPorts,
} from "./quickAsk.js";

const candidates = [
	{ id: 3, taskId: 1, title: "本番DB" },
	{ id: 7, taskId: 2, title: "リリース日" },
];

const user = (text: string): TranscriptEntry =>
	({
		kind: "user",
		id: `u:${text}`,
		parent: null,
		text,
		images: [],
	}) as never;
const said = (markdown: string): TranscriptEntry =>
	({
		kind: "assistant",
		id: `a:${markdown}`,
		parent: null,
		blocks: [{ kind: "text", markdown }],
		streaming: false,
	}) as never;
const ended = (
	outcome: "completed" | "interrupted" | "failed",
): TranscriptEntry =>
	({ kind: "turn-end", id: `end:${outcome}`, outcome }) as never;

type Seen = Pick<Transcript, "entries" | "dropped" | "state">;
const ready = (entries: readonly TranscriptEntry[]): Seen => ({
	entries,
	dropped: [],
	state: { phase: "ready", turn: "none" },
});

/**
 * DevHub's sessions as a test sees them: each started session answers its
 * own first message with `answer(prompt)` after `readsBefore` reads.
 */
function sessions(
	answer: (prompt: string) => string,
	readsBefore = 1,
): QuickSessionPorts & {
	readonly started: string[];
	readonly closed: string[];
	readonly seen: Map<string, Seen[]>;
} {
	const started: string[] = [];
	const closed: string[] = [];
	const seen = new Map<string, Seen[]>();
	const reads = new Map<string, number>();
	let clock = 0;
	return {
		started,
		closed,
		seen,
		start: async (prompt) => {
			started.push(prompt);
			const id = `quick-${String(started.length)}`;
			reads.set(id, 0);
			seen.set(id, []);
			return id;
		},
		transcript: async (agentId) => {
			const index = Number(agentId.split("-")[1]) - 1;
			const prompt = started[index]!;
			const read = (reads.get(agentId) ?? 0) + 1;
			reads.set(agentId, read);
			const now =
				read <= readsBefore
					? ready([user(prompt)])
					: ready([user(prompt), said(answer(prompt)), ended("completed")]);
			seen.get(agentId)!.push(now);
			return now;
		},
		close: (agentId) => {
			closed.push(agentId);
		},
		sleep: async (ms) => {
			clock += ms;
		},
		now: () => clock,
	};
}

describe("a quick_text step is a GUI session of its own", () => {
	it("starts a session with the question as its first message, reads the final text of that turn, and closes it", async () => {
		const ports = sessions(() => "  PROGRESS \n");
		await expect(quickAsk(ports, "judge this turn")).resolves.toBe("PROGRESS");
		expect(ports.started).toEqual(["judge this turn"]);
		expect(ports.closed).toEqual(["quick-1"]);
	});

	it("gives each question a fresh session: no question sees another's context", async () => {
		const ports = sessions((prompt) => `answer to ${prompt}`);
		await expect(quickAsk(ports, "first")).resolves.toBe("answer to first");
		await expect(quickAsk(ports, "second")).resolves.toBe("answer to second");
		expect(ports.started).toEqual(["first", "second"]);
		expect(ports.closed).toEqual(["quick-1", "quick-2"]);
		// The second session's conversation holds its own question alone.
		for (const read of ports.seen.get("quick-2")!)
			expect(
				read.entries.filter((entry) => entry.kind === "user"),
			).toHaveLength(1);
	});

	it("is skipped with no usable quick_text profile: nothing is started", async () => {
		const ports = sessions(() => "x");
		await expect(
			quickAsk({ ...ports, start: async () => undefined }, "q"),
		).resolves.toBeUndefined();
		expect(ports.closed).toEqual([]);
	});

	it("gives up after QUICK_ASK_TIMEOUT_MS, saying so, and closes the session", async () => {
		const ports = sessions(() => "late", Number.POSITIVE_INFINITY);
		await expect(quickAsk(ports, "q")).rejects.toThrow(
			`did not answer within ${String(QUICK_ASK_TIMEOUT_MS / 1000)} s`,
		);
		expect(ports.closed).toEqual(["quick-1"]);
	});

	it("fails loudly when the session breaks, its question is dropped, or its turn does not complete", async () => {
		const broken = sessions(() => "x");
		await expect(
			quickAsk(
				{
					...broken,
					transcript: async () => ({
						entries: [],
						dropped: [],
						state: {
							phase: "broken",
							failure: { code: "not_signed_in", detail: "Not logged in" },
						},
					}),
				},
				"q",
			),
		).rejects.toThrow("Not logged in");
		expect(broken.closed).toEqual(["quick-1"]);
		expect(
			quickReplyOf({
				...ready([]),
				dropped: [{ send: "s", reason: "start_refused" }],
			}),
		).toEqual({
			kind: "failed",
			why: "its CLI dropped the question (start_refused)",
		});
		expect(
			quickReplyOf(ready([user("q"), said("half"), ended("interrupted")])),
		).toEqual({ kind: "failed", why: "its turn ended interrupted" });
		expect(quickReplyOf(ready([user("q"), said("so far")]))).toEqual({
			kind: "waiting",
		});
		expect(quickReplyOf(ready([user("q"), ended("completed")]))).toEqual({
			kind: "answered",
			text: "",
		});
	});

	it("asks with the answer and every candidate, and reads back only candidates' ids", () => {
		const prompt = relatedPrompt(
			{ id: 1, title: "移行", text: "月曜に" },
			candidates,
		);
		expect(prompt).toContain("月曜に");
		expect(prompt).toContain("!7: %2 「リリース日」");
		expect(relatedIds("7, 99", candidates)).toEqual([7]);
		expect(relatedIds("NONE", candidates)).toEqual([]);
		expect(relatedIds("I am not sure", candidates)).toBeUndefined();
	});
});
