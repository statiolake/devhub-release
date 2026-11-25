/*
 * Every open task is in exactly one state (`taskStateOf`), and a task in
 * 放置 is always said (`task.needs_handling[not_blocked]`): with no agent, or with agents none
 * of whom is at work — whatever the slots. There is no grace: only the
 * queue states (処理待ち, 確認待ち, 確認中), 処理中, 回答待ち and 待機
 * keep it from being said.
 */
import { describe, expect, it } from "vitest";
import { isUnconfirmed, taskStateOf } from "../../model/taskState.js";
import {
	readInvariant,
	type InvariantAgent,
	type InvariantTask,
} from "./invariant.js";

const STATUSES = [
	"working",
	"background",
	"idle",
	"waiting",
	"error",
	"unknown",
] as const;

function agent(id: string, status: string, stopping = false): InvariantAgent {
	return {
		id,
		name: id,
		ws: "w",
		workspaceId: "w",
		managed: true,
		status,
		stopping,
	};
}

function task(id: number, over: Partial<InvariantTask> = {}): InvariantTask {
	return {
		id,
		title: `t${String(id)}`,
		status: "in_progress",
		links: [],
		agents: [],
		escalations: [],
		...over,
	};
}

/** A small seeded generator, so a failure replays. */
function random(seed: number): () => number {
	let state = seed;
	return () => {
		state = (state * 1103515245 + 12345) % 2 ** 31;
		return state / 2 ** 31;
	};
}

describe("a runnable task nobody moves", () => {
	it("is said past the free slots: waiting its turn moves nothing", () => {
		const reading = readInvariant({
			items: [],
			agents: [],
			tasks: [task(1), task(2)],
			scheduled: new Set([1]),
			slots: { running: 3, limit: 3 },
		});
		const two = reading.needsAction.find((one) => one.key === "task 2")!;
		expect(two.breach.reasons).toEqual(["not_blocked"]);
		expect(two.breach.onset).toMatch(
			/担当のエージェントがいない.*実行枠は埋まっている.*起動を預ければ/u,
		);
	});

	it("is said with its agents stopped, errored, unknown, waiting on a prompt or on their way out", () => {
		for (const [status, stopping] of [
			["idle", false],
			["error", false],
			["unknown", false],
			["waiting", false],
			["working", true],
		] as const) {
			const reading = readInvariant({
				items: [],
				agents: [agent("a", status, stopping)],
				tasks: [task(1, { agents: ["a"] })],
			});
			expect(
				reading.tasks.get(1)?.clause,
				`${status} ${String(stopping)}`,
			).toBe("needs_handling");
			expect(reading.needsAction[0]?.breach.onset).toMatch(/が止まった/u);
		}
		// Its agents gone (closed, exited): nobody — the same one kind.
		const gone = readInvariant({
			items: [],
			agents: [],
			tasks: [task(1, { agents: ["gone"] })],
		});
		expect(gone.tasks.get(1)?.reasons).toEqual(["not_blocked"]);
		expect(gone.needsAction[0]?.breach.onset).toMatch(
			/担当のエージェントがいない/u,
		);
	});

	it("is in exactly one state, not_blocked said exactly when that state is 放置, ci_failing whatever the state", () => {
		const next = random(7);
		const pick = <T>(all: readonly T[]): T =>
			all[Math.floor(next() * all.length)]!;
		for (let round = 0; round < 500; round++) {
			const agents: InvariantAgent[] = [];
			const tasks: InvariantTask[] = [];
			const count = 1 + Math.floor(next() * 5);
			for (let id = 1; id <= count; id++) {
				const bound: string[] = [];
				const n = Math.floor(next() * 3);
				for (let a = 0; a < n; a++) {
					const agentId = `a${String(id)}-${String(a)}`;
					bound.push(agentId);
					// Some bound agents are gone (not live).
					if (next() < 0.8) {
						const one = agent(agentId, pick(STATUSES), next() < 0.15);
						// Some have a pull request whose checks fail on its head.
						agents.push(
							next() < 0.3
								? {
										...one,
										pull: {
											number: id * 10 + a,
											url: `https://github.com/acme/app/pull/${String(id * 10 + a)}`,
											state: "open",
											review: "none",
											unresolved: 0,
											checks: "failing",
											head: "abc",
										},
									}
								: one,
						);
					}
				}
				tasks.push(
					task(id, {
						agents: bound,
						status: pick(["in_progress", "in_progress", "answer", "waiting"]),
						...(next() < 0.15
							? { startOrder: 1 + Math.floor(next() * 3) }
							: {}),
						...(next() < 0.15 ? { handling: true } : {}),
						...(next() < 0.15
							? { eventOrder: 1 + Math.floor(next() * 3) }
							: {}),
					}),
				);
			}
			const scheduled = new Set(
				tasks.filter(() => next() < 0.5).map((one) => one.id),
			);
			const reading = readInvariant({
				items: [],
				agents,
				tasks,
				scheduled,
				slots: { running: 2, limit: 3 },
			});
			for (const one of tasks) {
				const live = one.agents.flatMap((id) =>
					agents.filter((a) => a.id === id),
				);
				const atWork = live.some(
					(a) =>
						!a.stopping &&
						(a.status === "working" || a.status === "background"),
				);
				const facts = {
					done: false,
					atWork,
					handling: one.handling === true,
					answer: one.status === "answer",
					...(one.startOrder === undefined
						? {}
						: { startOrder: one.startOrder }),
					...(one.eventOrder === undefined
						? {}
						: { eventOrder: one.eventOrder }),
					waiting: one.status === "waiting",
				};
				// Exactly one state holds, by precedence; the conditions say
				// which may.
				const holds = [
					atWork,
					facts.handling,
					facts.answer,
					facts.startOrder !== undefined,
					facts.eventOrder !== undefined,
					facts.waiting,
				];
				const state = taskStateOf(facts);
				const kinds = [
					"processing",
					"checking",
					"answer",
					"queued",
					"pending",
					"waiting",
				];
				const first = holds.indexOf(true);
				expect(state.kind).toBe(first < 0 ? "neglected" : kinds[first]);
				// Not unconfirmed once a delivery about it is queued (or handled):
				// 確認待ち (確認中) or higher.
				if (facts.eventOrder !== undefined || facts.handling)
					expect(isUnconfirmed(state)).toBe(false);
				// not_blocked is said exactly when it is in no queue (its own
				// line left out); the PR reasons whatever the state.
				const exempt = !isUnconfirmed(state);
				const reasons = reading.tasks.get(one.id)?.reasons ?? [];
				expect(
					reasons.includes("not_blocked"),
					`round ${String(round)} task ${String(one.id)}`,
				).toBe(!exempt);
				expect(reasons.includes("ci_failing")).toBe(
					live.some((a) => a.pull?.checks === "failing"),
				);
			}
		}
	});
});
