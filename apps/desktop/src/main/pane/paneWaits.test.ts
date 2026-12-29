import { aPageId, aWorkspaceId } from "../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import { pop, pushPage, single, split } from "../../model/layoutTree.js";
import { PaneWaits } from "./paneWaits.js";
import { THIS_MACHINE } from "../../model/machineId.js";

const wait = { marker: "/tmp/devhub-wait-1/marker", machine: THIS_MACHINE };

describe("PaneWaits", () => {
	it("holds a wait while its pane is shown and answers it once the pane is gone", () => {
		const waits = new PaneWaits();
		const terminal = single({ id: aPageId("rterm0001"), of: "terminal" });
		const over = pushPage(terminal, aPageId("rterm0001"), {
			id: aPageId("redit0001"),
			of: "editor",
			page: "3",
		});
		waits.wait(aWorkspaceId("w1"), aPageId("redit0001"), wait);
		expect(waits.changed(aWorkspaceId("w1"), over)).toEqual([]);
		// A sibling made from the window does not end the wait.
		const beside = split(
			over,
			aPageId("redit0001"),
			"right",
			{ id: aPageId("redit0002"), of: "editor", page: "4" },
			{ focus: true },
		);
		expect(waits.changed(aWorkspaceId("w1"), beside)).toEqual([]);
		// The window closed: the terminal is back, and the wait is over.
		expect(
			waits.changed(aWorkspaceId("w1"), pop(beside, aPageId("redit0001"))),
		).toEqual([wait]);
		expect(
			waits.changed(aWorkspaceId("w1"), pop(beside, aPageId("redit0001"))),
		).toEqual([]);
	});

	it("answers every wait of a Workspace whose layout is lost, and no other Workspace's", () => {
		const waits = new PaneWaits();
		waits.wait(aWorkspaceId("w1"), aPageId("redit0001"), wait);
		waits.wait(aWorkspaceId("w2"), aPageId("redit0009"), {
			...wait,
			marker: "/tmp/other/marker",
		});
		expect(waits.changed(aWorkspaceId("w1"), undefined)).toEqual([wait]);
		expect(
			waits.changed(
				aWorkspaceId("w2"),
				single({ id: aPageId("redit0009"), of: "editor" }),
			),
		).toEqual([]);
	});
});
