/** The members' runs (`runBackground.ts`): what one that waits holds. */

import { aWorkspaceId } from "../../model/ids.testKit.js";
import { taskId } from "../../model/orchestrationIds.js";
import { describe, expect, it } from "vitest";
import { MemberRuns } from "./runBackground.js";

function world() {
	const open = new Set([1, 2]);
	const limit = { of: 0 };
	const runs = new MemberRuns({
		open: (task) => open.has(task),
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
		runs.accept(taskId(1), "issue-assign", () => start.promise, "start", {
			workspace: aWorkspaceId("ws"),
		});
		expect(runs.queued(taskId(1))).toBe(true);
		expect([...runs.startsIn()]).toEqual([["ws", 1]]);
		limit.of = 1;
		runs.pump();
		expect(runs.queued(taskId(1))).toBe(false);
		expect([...runs.startsIn()]).toEqual([["ws", 1]]);
		start.resolve(false);
		await start.promise;
		await Promise.resolve();
		expect([...runs.startsIn()]).toEqual([]);
	});

	it("is held no longer once its task has ended", () => {
		const { open, runs } = world();
		runs.accept(taskId(1), "agent-new", () => Promise.resolve(true), "start", {
			workspace: aWorkspaceId("ws"),
		});
		open.delete(1);
		expect([...runs.startsIn()]).toEqual([]);
	});
});
