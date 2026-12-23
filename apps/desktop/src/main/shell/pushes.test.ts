/** What the document is told without asking (`pushes.ts`), and that a closed page is told nothing. */

import { afterEach, describe, expect, it } from "vitest";
import { WINDOW_CALLS } from "../../ipc/window.js";
import { resetLifecycleForTests, shutdown } from "./lifecycle.js";
import { Pushes } from "./pushes.js";

afterEach(() => {
	resetLifecycleForTests();
});

const told = () => {
	new Pushes().tell(WINDOW_CALLS.onFocusSidebar, undefined);
};

describe("drawing on the pages", () => {
	it("needs the window while DevHub runs", () => {
		expect(told).toThrow(/has not been created/);
	});

	it("draws nothing, and asks no window, once the pages are closed", async () => {
		await shutdown(
			{ stopping: [], stopped: [] },
			{ log: () => undefined, warn: () => undefined, deadlineMs: 60_000 },
		);
		expect(told).not.toThrow();
	});
});
