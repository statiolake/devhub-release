import { itemAt } from "../../model/github.testKit.js";
import { describe, expect, it } from "vitest";
import { ISSUE_URL, issue, world } from "./orchestratorWorld.testKit.js";

describe("a task's moment is read off what stands now, not off the last pass", () => {
	it("says of a task made since the last pass whether its cards' facts are read", () => {
		const { store, service } = world({ items: [issue()] });
		const read = (request: Parameters<typeof store.createTask>[0]) => {
			// No pass between the task and its reading.
			let facts: boolean | undefined;
			store.transaction(() => {
				const task = store.createTask(request, 1);
				facts = service.states.momentOf(task).factsRead;
			});
			return facts;
		};
		expect(read({ title: "no card" })).toBe(true);
		expect(read({ title: "read", issue: itemAt(ISSUE_URL) })).toBe(true);
		expect(
			read({
				title: "not read",
				issue: itemAt("https://github.com/acme/web/issues/999"),
			}),
		).toBe(false);
	});
});
