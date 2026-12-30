import type { OtherEscalation } from "../../model/escalations.js";
import { limitLength } from "../../model/amounts.js";
import {
	aRunningTask,
	agentSaid,
	theySaid,
	turnOver,
} from "../../model/conversation.testKit.js";
import {
	anAgentId,
	anEscalationId,
	aTaskId,
	anEscalationNumber,
	aTaskNumber,
} from "../../model/ids.testKit.js";
import { afterEach, describe, expect, it, vi } from "vitest";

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

import {
	EMPTY_TRANSCRIPT,
	type RunningTask,
	type Transcript,
	type TranscriptEntry,
} from "../../model/conversation.js";
import {
	GOAL_REASON_CHARS,
	goalPrompt,
	goalVerdict,
	QUICK_ASK_TIMEOUT_MS,
	QUICK_STEP_LONGEST_MS,
	withinStep,
	quickAsk,
	quickReplyOf,
	relatedIds,
	relatedPrompt,
	type QuickSessionPorts,
} from "./quickAsk.js";

const anOther = (
	number: number,
	task: number,
	title: string,
): OtherEscalation => ({
	id: anEscalationId(number),
	number: anEscalationNumber(number),
	taskId: aTaskId(task),
	taskNumber: aTaskNumber(task),
	title,
});
const candidates = [anOther(3, 1, "本番DB"), anOther(7, 2, "リリース日")];

const ready = (
	entries: readonly TranscriptEntry[],
	backgroundTasks: readonly RunningTask[] = [],
	turn: "none" | "running" = "none",
): Transcript => ({
	...EMPTY_TRANSCRIPT,
	entries,
	state: { kind: "ready", turn },
	backgroundTasks,
});
const search: RunningTask = aRunningTask({
	kind: "subagent",
	title: "Search the logs",
	stoppable: true,
});

/**
 * As a test sees them: each started session answers its own first message with
 * `answer(prompt)` after `readsBefore` reads.
 */
function sessions(
	answer: (prompt: string) => string,
	readsBefore = 1,
): QuickSessionPorts & {
	readonly started: string[];
	readonly closed: string[];
	readonly seen: Map<string, Transcript[]>;
} {
	const started: string[] = [];
	const closed: string[] = [];
	const seen = new Map<string, Transcript[]>();
	const reads = new Map<string, number>();
	let clock = 0;
	return {
		started,
		closed,
		seen,
		start: async (prompt) => {
			started.push(prompt);
			const id = anAgentId(`quick-${String(started.length)}`);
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
					? ready([theySaid(prompt)])
					: ready([
							theySaid(prompt),
							agentSaid(answer(prompt)),
							turnOver("completed"),
						]);
			seen.get(agentId)!.push(now);
			return now;
		},
		close: (agentId) => {
			closed.push(agentId);
		},
		moves: {
			mark: () => 0,
			after: async (_mark, _ids, ms) => {
				clock += Math.min(ms, 500);
			},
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

	it("gives up after QUICK_ASK_TIMEOUT_MS, saying so, and closes the session", async () => {
		const ports = sessions(() => "late", Number.POSITIVE_INFINITY);
		await expect(quickAsk(ports, "q")).rejects.toThrow(
			`did not answer within ${limitLength(QUICK_ASK_TIMEOUT_MS, "en")}`,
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
						...EMPTY_TRANSCRIPT,
						entries: [],
						dropped: [],
						backgroundTasks: [],
						state: {
							kind: "broken",
							failure: { code: "not_signed_in", detail: "Not logged in" },
						},
					}),
				},
				"q",
			),
		).rejects.toMatchObject({
			message: expect.stringContaining(
				"(not_signed_in: Not logged in)",
			) as string,
			shown:
				"短い問いが失敗しました。CLI の会話が止まりました（not_signed_in: Not logged in）。",
		});
		expect(broken.closed).toEqual(["quick-1"]);
		expect(
			quickReplyOf({
				...EMPTY_TRANSCRIPT,
				...ready([]),
				dropped: [{ send: "s", reason: "refused" }],
			}),
		).toEqual({
			kind: "failed",
			reason: {
				message: "its CLI dropped the message (refused)",
				shown: "CLI がメッセージに答えませんでした（refused）",
			},
		});
		expect(
			quickReplyOf(
				ready([theySaid("q"), agentSaid("half"), turnOver("interrupted")]),
			),
		).toMatchObject({
			kind: "failed",
			reason: { message: "its turn ended interrupted" },
		});
		expect(quickReplyOf(ready([theySaid("q"), agentSaid("so far")]))).toEqual({
			kind: "waiting",
		});
		expect(quickReplyOf(ready([theySaid("q"), turnOver("completed")]))).toEqual(
			{
				kind: "answered",
				text: "",
			},
		);
	});

	it("is not answered while what its turn started works in the background: the answer is the last turn's", async () => {
		const first = [
			theySaid("q"),
			agentSaid("started a search"),
			turnOver("completed"),
		];
		expect(quickReplyOf(ready(first, [search]))).toEqual({
			kind: "waiting",
			background: "Search the logs",
		});
		// The turn the CLI starts on its result.
		expect(quickReplyOf(ready(first, [], "running"))).toEqual({
			kind: "waiting",
		});
		expect(
			quickReplyOf(
				ready([...first, agentSaid("PROGRESS"), turnOver("completed")]),
			),
		).toEqual({ kind: "answered", text: "PROGRESS" });

		const ports = sessions(() => "x");
		await expect(
			quickAsk(
				{ ...ports, transcript: async () => ready(first, [search]) },
				"q",
			),
		).rejects.toThrow(
			"its turn is over, and what it started in the background still works (Search the logs)",
		);
		expect(ports.closed).toEqual(["quick-1"]);
	});

	it("asks with the answer and every candidate, and reads back only candidates' ids", () => {
		const prompt = relatedPrompt(
			{ number: anEscalationNumber(1), title: "移行", text: "月曜に" },
			candidates,
		);
		expect(prompt).toContain("月曜に");
		expect(prompt).toContain("!7「リリース日」 (%2)");
		expect(relatedIds("7, 99", candidates)).toEqual([anEscalationId(7)]);
		expect(relatedIds("NONE", candidates)).toEqual([]);
		expect(relatedIds("None.", candidates)).toEqual([]);
		expect(relatedIds("I am not sure", candidates)).toBeUndefined();
	});
});

describe("whether a goal is met", () => {
	it("is asked with the goal, what the Agent did and its last words", () => {
		const prompt = goalPrompt("全テストを通す", "ran the tests", "2 つ失敗");
		expect(prompt).toContain("--- goal\n全テストを通す");
		expect(prompt).toContain("ran the tests");
		expect(prompt).toContain("--- the agent's last words\n2 つ失敗");
		expect(goalPrompt("x", "y", undefined)).not.toContain("last words");
	});

	it("is read off the first word alone", () => {
		expect(goalVerdict("MET: 全部通った")).toEqual({
			kind: "met",
			reason: "全部通った",
		});
		expect(goalVerdict("**NOT_YET**: 2 つ失敗。\nMET ではない")).toEqual({
			kind: "not_yet",
			reason: "2 つ失敗。 MET ではない",
		});
		expect(goalVerdict("IMPOSSIBLE: 権限がない")?.kind).toBe("impossible");
		expect(goalVerdict("MET")).toEqual({ kind: "met", reason: "" });
		expect(goalVerdict("Met: 全部通った")?.kind).toBe("met");
		expect(goalVerdict("not_yet: 2 つ失敗")?.kind).toBe("not_yet");
		expect(goalVerdict("Impossible: 権限がない")?.kind).toBe("impossible");
	});

	it("is no answer without one, or unmet without why", () => {
		expect(goalVerdict("")).toBeUndefined();
		expect(goalVerdict("The goal is MET")).toBeUndefined();
		expect(goalVerdict("METRICS: fine")).toBeUndefined();
		expect(goalVerdict("NOT_YET:")).toBeUndefined();
	});

	it("keeps so much of the reason", () => {
		expect(goalVerdict(`NOT_YET: ${"x".repeat(5000)}`)?.reason).toHaveLength(
			GOAL_REASON_CHARS,
		);
	});
});

describe("withinStep", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("refuses a step that never ends once its longest is over, and hands on what one that ends says", async () => {
		vi.useFakeTimers();
		const hung = withinStep(() => new Promise<string>(() => undefined));
		const refused = expect(hung).rejects.toThrow("did not end within 75 s");
		await vi.advanceTimersByTimeAsync(QUICK_STEP_LONGEST_MS);
		await refused;
		await expect(withinStep(() => Promise.resolve("yes"))).resolves.toBe("yes");
		await expect(
			withinStep(() => Promise.reject(new Error("no"))),
		).rejects.toThrow("no");
		expect(vi.getTimerCount()).toBe(0);
	});
});
