import { describe, expect, it } from "vitest";
import { pop, push, single, split } from "../../model/layoutTree.js";
import { PaneWaits } from "./paneWaits.js";

const wait = { marker: "/tmp/devhub-wait-1/marker", machine: "local" };

describe("PaneWaits", () => {
	it("holds a wait while its pane is shown and answers it once the pane is gone", () => {
		const waits = new PaneWaits();
		const terminal = single({ id: "rterm0001", of: "terminal" });
		const over = push(terminal, "rterm0001", {
			id: "redit0001",
			of: "editor",
			page: "3",
		});
		waits.wait("w1", "redit0001", wait);
		expect(waits.changed("w1", over)).toEqual([]);
		// A sibling made from the window does not end the wait.
		const beside = split(
			over,
			"redit0001",
			"right",
			{ id: "redit0002", of: "editor", page: "4" },
			{ focus: true },
		);
		expect(waits.changed("w1", beside)).toEqual([]);
		// The window closed: the terminal is back, and the wait is over.
		expect(waits.changed("w1", pop(beside, "redit0001"))).toEqual([wait]);
		expect(waits.changed("w1", pop(beside, "redit0001"))).toEqual([]);
	});

	it("answers every wait of a Workspace whose layout is lost, and no other Workspace's", () => {
		const waits = new PaneWaits();
		waits.wait("w1", "redit0001", wait);
		waits.wait("w2", "redit0009", { ...wait, marker: "/tmp/other/marker" });
		expect(waits.changed("w1", undefined)).toEqual([wait]);
		expect(
			waits.changed("w2", single({ id: "redit0009", of: "editor" })),
		).toEqual([]);
	});
});
