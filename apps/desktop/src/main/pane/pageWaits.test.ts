import { aPageId, aPaneId, aWorkspaceId } from "../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import { cover, single, split, uncover } from "../../model/layoutTree.js";
import { aNewPane, pageOfPane } from "../../model/layout.testKit.js";
import { PageWaits } from "./pageWaits.js";
import { THIS_MACHINE } from "../../model/machineId.js";

const wait = { marker: "/tmp/devhub-wait-1/marker", machine: THIS_MACHINE };
const W1 = aWorkspaceId("w1");
const W2 = aWorkspaceId("w2");
const PANE = aPaneId("r1");
const WINDOW = aPageId("editor-1");

describe("PageWaits", () => {
	it("holds a wait while a pane holds its page and answers it once none does", () => {
		const waits = new PageWaits();
		const terminal = single(aNewPane("r1"));
		const over = cover(terminal, PANE, WINDOW);
		waits.wait(W1, WINDOW, wait);
		expect(waits.changed(W1, over)).toEqual([]);
		// A sibling made from the window does not end the wait.
		const beside = split(over, PANE, "right", aNewPane("r2"), { focus: true });
		expect(waits.changed(W1, beside)).toEqual([]);
		// Nor does another page over the window: the pane holds it still.
		const covered = cover(beside, PANE, aPageId("editor-2"));
		expect(waits.changed(W1, covered)).toEqual([]);
		// The window closed: the terminal is back, and the wait is over.
		const closed = uncover(beside, PANE);
		expect(waits.changed(W1, closed)).toEqual([wait]);
		expect(waits.changed(W1, closed)).toEqual([]);
	});

	it("answers every wait of a Workspace whose layout is lost, and no other Workspace's", () => {
		const waits = new PageWaits();
		waits.wait(W1, WINDOW, wait);
		waits.wait(W2, pageOfPane("r9"), { ...wait, marker: "/tmp/other/marker" });
		expect(waits.changed(W1, undefined)).toEqual([wait]);
		expect(waits.changed(W2, single(aNewPane("r9")))).toEqual([]);
	});
});
