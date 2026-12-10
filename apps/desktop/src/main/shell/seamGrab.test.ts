/**
 * Every divider takes one pixel of the layout, its line, so the views either
 * side are flush against it whatever they draw; what the hand takes is a grab
 * layer over the line, three pixels either side (project-items#190). The
 * seams used to take six pixels, the line and a strip of ground, which beside
 * the browser's white page read as a gap between the divider and the page.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("../electron.js", () => ({ electron: {} }));

const { forwardedPoint } = await import("./seamGrab.js");
const {
	agentsRect,
	boardTerminalRect,
	conversationsRect,
	orchestratorBoardWidth,
	seamGrabs,
	surfaceRect,
	terminalSeam,
	windowLayout,
	workbenchRect,
} = await import("./windowLayout.js");
type LayoutState = import("./windowLayout.js").LayoutState;
type LayoutInput = import("./windowLayout.js").LayoutInput;

const WINDOW = { width: 1440, height: 900 };
const W = "11111111-1111-4111-8111-111111111111";

function state(overrides: Partial<LayoutState> = {}): LayoutState {
	return {
		titleBar: "shown",
		density: "compact",
		sidebar: { width: 248, collapsed: false },
		surface: { kind: "editor", editorKey: "/a" },
		keyboard: "editor",
		...overrides,
	};
}

function input(layoutState: LayoutState): LayoutInput {
	return {
		windowSize: WINDOW,
		state: layoutState,
		workspaceTerminals: ["/a", "/b"],
		sides: [W],
		editors: [W],
		toasts: undefined,
		picker: false,
		tooltip: undefined,
	};
}

const side = (tab: "terminal" | "browser" | "editor") =>
	({
		workspaceId: W,
		share: 0.4,
		tab,
		...(tab === "terminal" ? { terminalKey: "/b" } : {}),
		chromeHeight: 38,
	}) as const;

const split = state({
	surface: { kind: "split", editorKey: "/a", ratio: 0.5 },
	keyboard: "agents",
});

describe("a seam is its line: the neighbours are flush against it", () => {
	it("beside a full Agent, on every tab of the right area", () => {
		for (const tab of ["terminal", "browser", "editor"] as const) {
			const full = state({ surface: { kind: "agent" }, side: side(tab) });
			const agent = agentsRect(WINDOW, full);
			const seam = terminalSeam(WINDOW, full)!;
			const area = windowLayout(input(full)).find(
				(one) => one.identity.kind === "side" && one.visible,
			)!;
			// The Agent ends where the line is, and the area starts on the
			// next pixel: no ground on either side.
			expect(seam.x, tab).toBe(agent.x + agent.width);
			expect(seam.width, tab).toBe(1);
			expect(area.rect.x, tab).toBe(seam.x + 1);
			expect(agent.width + 1 + area.rect.width, tab).toBe(
				surfaceRect(WINDOW, full).width,
			);
		}
	});

	it("in a split", () => {
		const editor = workbenchRect(WINDOW, split);
		expect(agentsRect(WINDOW, split).x).toBe(editor.x + editor.width + 1);
	});

	it("on the Orchestrator's board: its Terminal and Editor tabs reach the hairline", () => {
		const board = state({
			surface: { kind: "agent" },
			keyboard: "agents",
			board: true,
			boardTerminal: "/b",
		});
		const agents = agentsRect(WINDOW, board);
		const width = orchestratorBoardWidth(agents.width);
		expect(boardTerminalRect(WINDOW, board).width).toBe(width - 1);
	});
});

describe("a seam's grab layer", () => {
	it("lies over the line and three pixels either side, for the page that draws it", () => {
		const editor = workbenchRect(WINDOW, split);
		const line = editor.x + editor.width;
		expect(seamGrabs(WINDOW, split)).toEqual([
			{
				seam: "split",
				orientation: "vertical",
				owner: "shell",
				line: { x: line, y: editor.y, width: 1, height: editor.height },
				rect: { x: line - 3, y: editor.y, width: 7, height: editor.height },
			},
		]);
	});

	it("is over the right area's seam beside a full Agent", () => {
		const full = state({ surface: { kind: "agent" }, side: side("browser") });
		const seam = terminalSeam(WINDOW, full)!;
		expect(seamGrabs(WINDOW, full)).toEqual([
			{
				seam: "side",
				orientation: "vertical",
				owner: "shell",
				line: seam,
				rect: { ...seam, x: seam.x - 3, width: 7 },
			},
		]);
	});

	it("is over the board's hairline while the board is on screen, for the Agents page", () => {
		const board = state({
			surface: { kind: "agent" },
			keyboard: "agents",
			board: true,
			conversation: "beside-board",
		});
		const conversation = conversationsRect(WINDOW, board);
		const agents = agentsRect(WINDOW, board);
		expect(seamGrabs(WINDOW, board)).toEqual([
			{
				seam: "board",
				orientation: "vertical",
				owner: "agents",
				line: {
					x: conversation.x - 1,
					y: agents.y,
					width: 1,
					height: agents.height,
				},
				rect: {
					x: conversation.x - 4,
					y: agents.y,
					width: 7,
					height: agents.height,
				},
			},
		]);
		expect(seamGrabs(WINDOW, state({ surface: { kind: "agent" } }))).toEqual(
			[],
		);
	});

	it("is stacked over the content's views and under the popups and the layers, hidden with no seam", () => {
		const full = state({ surface: { kind: "agent" }, side: side("browser") });
		const children = windowLayout(input(full));
		const kinds = children.map((one) => one.identity.kind);
		const grabs = children.filter((one) => one.identity.kind === "seamGrab");
		expect(grabs.map((one) => [one.identity, one.visible])).toEqual([
			[{ kind: "seamGrab", seam: "split" }, false],
			[{ kind: "seamGrab", seam: "side" }, true],
			[{ kind: "seamGrab", seam: "board" }, false],
		]);
		expect(kinds.indexOf("seamGrab")).toBeGreaterThan(
			kinds.lastIndexOf("browserPage"),
		);
		expect(kinds.indexOf("seamGrab")).toBeGreaterThan(
			kinds.lastIndexOf("editor"),
		);
		expect(kinds.lastIndexOf("seamGrab")).toBeLessThan(kinds.indexOf("picker"));
		// A page lifted for its popup is over them.
		const lifted = windowLayout(input({ ...full, popups: ["agents"] })).map(
			(one) => one.identity.kind,
		);
		expect(lifted.indexOf("agents")).toBeGreaterThan(
			lifted.lastIndexOf("seamGrab"),
		);
	});
});

describe("what a grab layer passes on", () => {
	const upright = {
		line: { x: 900, y: 33, width: 1, height: 867 },
		orientation: "vertical" as const,
	};
	const bounds = { x: 897, y: 33, width: 7, height: 867 };

	it("puts the pointer on the line until a press, whichever side of it it is", () => {
		expect(forwardedPoint(upright, bounds, 0, 100, false)).toEqual({
			x: 900,
			y: 133,
		});
		expect(forwardedPoint(upright, bounds, 6, 100, false)).toEqual({
			x: 900,
			y: 133,
		});
		const level = {
			line: { x: 248, y: 500, width: 600, height: 1 },
			orientation: "horizontal" as const,
		};
		expect(
			forwardedPoint(
				level,
				{ x: 248, y: 497, width: 600, height: 7 },
				40,
				1,
				false,
			),
		).toEqual({ x: 288, y: 500 });
	});

	it("follows the pointer while pressed, over the whole window", () => {
		expect(
			forwardedPoint(
				upright,
				{ x: 0, y: 0, ...{ width: 1440, height: 900 } },
				700,
				400,
				true,
			),
		).toEqual({ x: 700, y: 400 });
	});
});
