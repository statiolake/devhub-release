import { kitMarks } from "./taskStore.testKit.js";
import { aTaskId, aWorkspaceId } from "../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import { MemberRuns } from "./runBackground.js";

function world() {
	const open = new Set([aTaskId(1), aTaskId(2)]);
	const limit = { of: 0 };
	const runs = new MemberRuns({
		open: (task) => open.has(task),
		markOf: kitMarks.taskMark,
		limit: () => limit.of,
		busy: () => new Set(),
		waits: () => () => false,
		pinned: () => false,
		order: () => 0,
		now: () => 0,
		written: () => undefined,
		started: () => false,
		lapsed: () => undefined,
		changed: () => undefined,
		log: () => undefined,
	});
	return { open, limit, runs };
}

describe("the Workspace a start was prepared in", () => {
	it("is held from the ask until the start ends", async () => {
		const { limit, runs } = world();
		const start = Promise.withResolvers<boolean>();
		runs.accept(aTaskId(1), "issue-assign", () => start.promise, "start", {
			workspace: aWorkspaceId("ws"),
		});
		expect(runs.queued(aTaskId(1))).toBe(true);
		expect([...runs.startsIn()]).toEqual([["ws", aTaskId(1)]]);
		limit.of = 1;
		runs.pump();
		expect(runs.queued(aTaskId(1))).toBe(false);
		expect([...runs.startsIn()]).toEqual([["ws", aTaskId(1)]]);
		start.resolve(false);
		await start.promise;
		await Promise.resolve();
		expect([...runs.startsIn()]).toEqual([]);
	});

	it("is held no longer once its task has ended", () => {
		const { open, runs } = world();
		runs.accept(aTaskId(1), "agent-new", () => Promise.resolve(true), "start", {
			workspace: aWorkspaceId("ws"),
		});
		open.delete(aTaskId(1));
		expect([...runs.startsIn()]).toEqual([]);
	});
});
