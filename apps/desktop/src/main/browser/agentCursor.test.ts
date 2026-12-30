import { hushed } from "../../model/console.testKit.js";
import type { BrowserTab } from "./types.js";
import { describe, expect, it, vi } from "vitest";
import type { CursorState } from "../../ipc/pageOverlay.js";
import {
	AgentCursor,
	ARRIVAL_SLACK_MS,
	GLIDE_MAX_MS,
	GLIDE_MIN_MS,
	gestureOf,
	glideMs,
	toPane,
	type Glide,
} from "./agentCursor.js";
import { fakeOf } from "../../model/fake.testKit.js";

describe("the Agent's cursor", () => {
	it("reads where each command looks or acts, whichever road sent it", () => {
		expect(
			gestureOf("Input.dispatchMouseEvent", {
				type: "mousePressed",
				x: 10,
				y: 20,
			}),
		).toEqual({ kind: "press", x: 10, y: 20 });
		expect(
			gestureOf("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 2 }),
		).toEqual({ kind: "point", x: 1, y: 2 });
		expect(
			gestureOf("Input.dispatchMouseEvent", { type: "mouseWheel", x: 1, y: 2 }),
		).toEqual({ kind: "scroll", x: 1, y: 2 });
		expect(gestureOf("Input.insertText", { text: "x" })).toEqual({
			kind: "type",
		});
		// The CLI and scripts name a node; Playwright an object.
		expect(gestureOf("DOM.focus", { backendNodeId: 7 })).toEqual({
			kind: "target",
			node: { backendNodeId: 7 },
		});
		expect(gestureOf("DOM.getContentQuads", { objectId: "1.2.3" })).toEqual({
			kind: "target",
			node: { objectId: "1.2.3" },
		});
		expect(gestureOf("Accessibility.getFullAXTree", {})).toEqual({
			kind: "look",
		});
		expect(gestureOf("Page.captureScreenshot", {})).toEqual({ kind: "look" });
		expect(gestureOf("Runtime.evaluate", { expression: "1" })).toBeUndefined();
	});

	it("glides by distance, briefly: at once for a first appearance and a nudge, at most 300 ms", () => {
		expect(glideMs(undefined, { x: 10, y: 10 })).toBe(0);
		expect(glideMs({ x: 10, y: 10 }, { x: 13, y: 14 })).toBe(0);
		expect(glideMs({ x: 0, y: 0 }, { x: 40, y: 0 })).toBe(GLIDE_MIN_MS + 10);
		expect(glideMs({ x: 0, y: 0 }, { x: 0, y: 400 })).toBe(GLIDE_MIN_MS + 100);
		expect(glideMs({ x: 0, y: 0 }, { x: 3000, y: 2000 })).toBe(GLIDE_MAX_MS);
		expect(GLIDE_MAX_MS).toBe(300);
	});

	/**
	 * An Agent driving a tab whose page is on screen, the document played by
	 * the test: it says the cursor arrived only when told to.
	 */
	function driven() {
		let hear: (
			method: string,
			params: Record<string, unknown>,
			sessionId?: string,
		) => Promise<void> | undefined = () => undefined;
		const tab = fakeOf<BrowserTab>("BrowserTab", {
			zoom: undefined,
			contents: { isDestroyed: () => false },
			mux: {
				onAgentCommand: (
					listener: (
						method: string,
						params: Record<string, unknown>,
						sessionId?: string,
					) => Promise<void> | undefined,
				) => {
					hear = listener;
					return () => undefined;
				},
				internal: () => Promise.resolve({}),
			},
		});
		const said: { state: CursorState; glide: Glide }[] = [];
		const at = { work: true };
		const cursor = new AgentCursor({
			driving: () => at.work,
			output: (state, glide) => said.push({ state, glide }),
		});
		cursor.watch(tab);
		cursor.place(tab, true);
		/** A press at (x, y), and whether it has gone to the page. */
		const press = (x: number, y: number) => {
			const sent = { gone: false };
			const going = hear("Input.dispatchMouseEvent", {
				type: "mousePressed",
				x,
				y,
			});
			const done = (going ?? Promise.resolve()).then(() => {
				sent.gone = true;
			});
			return { sent, done };
		};
		return { cursor, said, press, tab, at, hear };
	}

	it("presses once the document has drawn the cursor there, however late it draws the glide", async () => {
		vi.useFakeTimers();
		try {
			const { cursor, said, press } = driven();
			// Its first appearance is where it first acts: nothing to watch.
			await press(10, 10).done;
			// Across the page: a glide, numbered for the document to answer.
			const far = press(600, 500);
			// The document got the state late (main busy, the renderer under
			// load): the glide's length has long gone by, and the cursor is
			// not drawn there yet, so the press has not gone.
			await vi.advanceTimersByTimeAsync(GLIDE_MAX_MS * 4);
			expect(far.sent.gone).toBe(false);
			const glide = said.at(-1)!.glide;
			expect(glide.ms).toBe(GLIDE_MAX_MS);
			expect(glide.n).toBeGreaterThan(0);
			// An arrival from a glide before it is not this one's.
			cursor.arrived(glide.n - 1);
			await vi.advanceTimersByTimeAsync(0);
			expect(far.sent.gone).toBe(false);
			cursor.arrived(glide.n);
			await far.done;
			expect(far.sent.gone).toBe(true);
			// The ripple is drawn where the cursor arrived.
			expect(said.at(-1)!.state.cursor).toEqual({ x: 600, y: 500 });
		} finally {
			vi.useRealTimers();
		}
	});

	it("presses without the document's word only past its slack, and says so", async () => {
		vi.useFakeTimers();
		const warn = hushed("warn");
		try {
			const { press } = driven();
			await press(10, 10).done;
			const far = press(600, 500);
			await vi.advanceTimersByTimeAsync(GLIDE_MAX_MS + ARRIVAL_SLACK_MS - 1);
			expect(far.sent.gone).toBe(false);
			expect(warn).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(1);
			await far.done;
			expect(far.sent.gone).toBe(true);
			expect(String(warn.mock.calls[0]?.[0])).toMatch(
				/did not say it drew glide \d+ .* at its end/u,
			);
		} finally {
			warn.mockRestore();
			vi.useRealTimers();
		}
	});

	it("waits for nothing once nobody can see the cursor", async () => {
		vi.useFakeTimers();
		try {
			const { cursor, press } = driven();
			await press(10, 10).done;
			const far = press(600, 500);
			await vi.advanceTimersByTimeAsync(0);
			expect(far.sent.gone).toBe(false);
			// The page went off screen mid-glide.
			cursor.place(undefined, false);
			await far.done;
			expect(far.sent.gone).toBe(true);
		} finally {
			vi.useRealTimers();
		}
	});

	it("is seen only while an Agent drives, and not from the person's move until its next act", async () => {
		const { cursor, said, press, at } = driven();
		const seen = () => said.at(-1)!.state.shown;
		await press(10, 10).done;
		expect(seen()).toBe(true);
		cursor.personMoved();
		expect(seen()).toBe(false);
		await press(10, 10).done;
		expect(seen()).toBe(true);
		at.work = false;
		cursor.sync();
		expect(seen()).toBe(false);
		await press(10, 10).done;
		expect(seen()).toBe(false);
	});

	it("draws nothing of a frame's own session nor of a tab not in front, and keeps no read waiting", async () => {
		const { cursor, said, tab, hear } = driven();
		const press = { type: "mousePressed", x: 1, y: 1 };
		expect(
			hear("Input.dispatchMouseEvent", press, "a frame's"),
		).toBeUndefined();
		cursor.place(fakeOf<BrowserTab>("BrowserTab", {}), true);
		await hear("Input.dispatchMouseEvent", press);
		expect(said).toEqual([]);
		cursor.place(tab, true);
		expect(hear("Page.captureScreenshot", {})).toBeUndefined();
	});

	it("maps a content quad into the view over the page by the page's zoom", () => {
		const quad = [100, 300, 220, 300, 220, 340, 100, 340];
		expect(toPane(quad, 1)).toEqual({ x: 100, y: 300, width: 120, height: 40 });
		expect(toPane(quad, 1.5)).toEqual({
			x: 150,
			y: 450,
			width: 180,
			height: 60,
		});
	});
});
