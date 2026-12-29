import { nextMoment } from "../../model/waiting.testKit.js";
import { HandClock } from "../../model/clock.testKit.js";
import { describe, expect, it } from "vitest";
import { aWorkspaceId } from "../../model/ids.testKit.js";
import { bothRead, type Reason } from "../../model/refusal.js";
import { UnheldCloser } from "./unheldWorkspaces.js";

function harness(initial: string[]) {
	let unheld = initial;
	const clock = new HandClock();
	const closed: string[] = [];
	const notes: { line: string; failed: Reason | undefined }[] = [];
	let refuse: string | undefined;
	const closer = new UnheldCloser({
		unheld: () =>
			unheld.map((id) => ({
				id: aWorkspaceId(id),
				label: `ws-${id}`,
			})),
		close: (workspace) => {
			if (refuse !== undefined)
				return Promise.resolve({ problem: bothRead(refuse) });
			closed.push(workspace.id);
			unheld = unheld.filter((id) => id !== workspace.id);
			return Promise.resolve({});
		},
		note: (line, failed) => notes.push({ line, failed }),
		after: clock.after,
	});
	return {
		closer,
		set: (next: string[]) => {
			unheld = next;
		},
		refuse: (why: string | undefined) => {
			refuse = why;
		},
		fire: async () => {
			clock.advance(60_000);
			await nextMoment();
		},
		clock,
		closed,
		notes,
	};
}

describe("a Workspace nothing holds", () => {
	it("is closed once it has stayed so for the delay, and said", async () => {
		const h = harness(["a"]);
		h.closer.observe();
		expect(h.clock.waits).toEqual([60_000]);
		expect(h.closed).toEqual([]);
		await h.fire();
		expect(h.closed).toEqual(["a"]);
		expect(h.notes).toEqual([
			{
				line: "[workspace.unheld_closed] ws-a: エージェントがいなくなって 1 分、人のサイドバーにないので閉じた",
				failed: undefined,
			},
		]);
	});

	it("is read again at the end of the delay: held again (an agent started in it), it stays", async () => {
		const h = harness(["a"]);
		h.closer.observe();
		h.set([]);
		await h.fire();
		expect(h.closed).toEqual([]);
	});

	it("is disarmed when it is held again before the delay, and armed afresh after", async () => {
		const h = harness(["a"]);
		h.closer.observe();
		h.set([]);
		h.closer.observe();
		expect(h.clock.waits).toEqual([]);
		h.set(["a"]);
		h.closer.observe();
		await h.fire();
		expect(h.closed).toEqual(["a"]);
	});

	it("is observed once however often the projection moves", () => {
		const h = harness(["a"]);
		h.closer.observe();
		h.closer.observe();
		h.closer.observe();
		expect(h.clock.waits).toHaveLength(1);
	});

	it("a refused close (unsaved buffers) is said and not tried again while it stays unheld", async () => {
		const h = harness(["a"]);
		h.refuse("unsaved editors: a.ts");
		h.closer.observe();
		await h.fire();
		expect(h.closed).toEqual([]);
		expect(h.notes.map((one) => one.failed?.shown)).toEqual([
			"ws-a: unsaved editors: a.ts",
		]);
		expect(h.notes[0]?.line).toContain("unsaved editors: a.ts");
		h.closer.observe();
		expect(h.clock.waits).toEqual([]);
		// Held again and let go again: tried again.
		h.set([]);
		h.closer.observe();
		h.set(["a"]);
		h.refuse(undefined);
		h.closer.observe();
		await h.fire();
		expect(h.closed).toEqual(["a"]);
	});
});
