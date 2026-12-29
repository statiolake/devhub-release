/**
 * Where the window's keyboard is (`keyboardPlace.ts`): the Sidebar, until a
 * move or a click takes it out, and what Back does over an open lightbox.
 */

import { aWorkspaceId, aBrowserTabId } from "../../model/ids.testKit.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UserIntent } from "../../model/intents.js";
import { scratchModel } from "../../model/workspaces.testKit.js";
import { keysForCommand, MainKeymap } from "../../model/keybindings.js";
import type { BrowserHost } from "../browser/browserHost.js";
import { KeyboardPlace } from "./keyboardPlace.js";
import type { BoardNotice } from "./noticeBoard.js";
import { noticesInto } from "./notices.testKit.js";
import type { PagePublication } from "./pagePublication.js";
import { fakeOf } from "../../model/fake.testKit.js";

const window = vi.hoisted(() => ({
	focusSurface: vi.fn(),
	modals: { isAsking: vi.fn(() => false) },
	regionUnder: vi.fn(() => "terminal"),
}));
vi.mock("./shellWindow.js", () => ({
	shellWindow: () => window,
}));

function world() {
	const published = vi.fn();
	const said: BoardNotice[] = [];
	const dispatched: UserIntent[] = [];
	const told: unknown[] = [];
	const model = scratchModel();
	const walked = vi.fn();
	const keyboard = new KeyboardPlace({
		model: () => model,
		pages: () =>
			fakeOf<PagePublication>("PagePublication", {
				publishLayoutState: published,
			}),
		browsers: () => fakeOf<BrowserHost>("BrowserHost", { history: walked }),
		notices: noticesInto(said),
		dispatch: (intent) => dispatched.push(intent),
		tell: (_push, payload) => {
			told.push(payload);
		},
	});
	return { keyboard, model, published, said, dispatched, told, walked };
}

const page = (id: number, gone = false) => ({
	id,
	isDestroyed: () => gone,
	send: vi.fn(),
});

beforeEach(() => {
	vi.clearAllMocks();
	window.modals.isAsking.mockReturnValue(false);
});

describe("where the keyboard is", () => {
	it("leaves the Sidebar for the surface, and the window is told only when it was there", () => {
		const { keyboard, published } = world();
		keyboard.placeOnSurface();
		expect(published).not.toHaveBeenCalled();
		keyboard.inSidebar = true;
		keyboard.placeOnSurface();
		expect(keyboard.inSidebar).toBe(false);
		expect(published).toHaveBeenCalledTimes(1);
		expect(window.focusSurface).toHaveBeenCalledTimes(2);
	});

	it("goes along with a move, out of the Sidebar", () => {
		const { keyboard, dispatched } = world();
		keyboard.inSidebar = true;
		keyboard.arrive({ type: "toggle_sidebar" });
		expect(keyboard.inSidebar).toBe(false);
		expect(dispatched).toEqual([{ type: "toggle_sidebar" }]);
		expect(window.focusSurface).toHaveBeenCalledTimes(1);
	});

	it("goes along with a key that selects a place, or toggles to one", () => {
		const { keyboard, dispatched } = world();
		keyboard.inSidebar = true;
		keyboard.commandActs["select-context"]({
			kind: "select-context",
			context: { kind: "orchestrator" },
			reason: "explicit",
		});
		expect(keyboard.inSidebar).toBe(false);
		keyboard.commandActs["toggle-place"]({
			kind: "toggle-place",
			place: "scratch",
		});
		expect(dispatched).toEqual([
			{
				type: "select_context",
				context: { kind: "orchestrator" },
				reason: "explicit",
			},
			{ type: "toggle_place", place: "scratch" },
		]);
		expect(window.focusSurface).toHaveBeenCalledTimes(2);
	});
});

describe("a find command", () => {
	it("goes to the document only where there is something to do, and no question is up", () => {
		const { keyboard, told } = world();
		expect(keyboard.findInPage("open")).toBe(false);
		keyboard.findHere = "closed";
		expect(keyboard.findInPage("next")).toBe(false);
		expect(keyboard.findInPage("open")).toBe(true);
		keyboard.findHere = "open";
		expect(keyboard.findInPage("previous")).toBe(true);
		window.modals.isAsking.mockReturnValue(true);
		expect(keyboard.findInPage("open")).toBe(false);
		expect(told).toEqual(["open", "previous"]);
	});

	it("is an Editor window's own search, by the keys it said", () => {
		const { keyboard, told } = world();
		const table = new MainKeymap([], "linux").bindings;
		const read = (command: string) =>
			keysForCommand(keyboard.readOut(table), command)[0];
		expect(read("find_in_page")).toBe("⌃⇧F");
		window.regionUnder.mockReturnValue("editor");
		keyboard.findHere = { own: { open: ["/"], next: ["gn"], previous: [] } };
		expect(read("find_in_page")).toBe("/");
		expect(read("find_in_page_next")).toBe("gn");
		expect(keyboard.findInPage("open")).toBe(true);
		expect(keyboard.findInPage("next")).toBe(true);
		// With no key for it there is nothing to do.
		expect(keyboard.findInPage("previous")).toBe(false);
		expect(told).toEqual(["open", "next"]);
		// Its Markdown preview has the find bar.
		keyboard.findHere = "closed";
		expect(read("find_in_page")).toBe("⌃F");
	});
});

describe("something done in the place on screen", () => {
	it("enters Back and Forward's history once", () => {
		const { keyboard, dispatched, model } = world();
		const isNew = vi.spyOn(model, "interactionIsNew");
		isNew.mockReturnValueOnce(true).mockReturnValue(false);
		keyboard.noteInteraction();
		keyboard.noteInteraction();
		expect(dispatched).toEqual([{ type: "note_interaction" }]);
	});
});

describe("Back", () => {
	it("is a move through the places shown", () => {
		const { keyboard, dispatched } = world();
		keyboard.navigateHistory("back");
		expect(dispatched).toEqual([
			{ type: "navigate_history", direction: "back" },
		]);
	});

	it("closes the lightbox open on a page instead, and forgets a page that is gone", () => {
		const { keyboard, dispatched } = world();
		const open = page(1);
		const gone = page(2, true);
		keyboard.lightboxOpen(open, true);
		keyboard.lightboxOpen(gone, true);
		// Over a question too: the lightbox is what is on top.
		window.modals.isAsking.mockReturnValue(true);
		keyboard.navigateHistory("back");
		expect(open.send).toHaveBeenCalledTimes(1);
		expect(gone.send).not.toHaveBeenCalled();
		expect(dispatched).toEqual([]);
		keyboard.lightboxOpen(open, false);
		expect(keyboard.closeLightboxInstead()).toBe(false);
	});

	it("is declined while a question is up", () => {
		window.modals.isAsking.mockReturnValue(true);
		const { keyboard, dispatched } = world();
		keyboard.navigateHistory("back");
		expect(dispatched).toEqual([]);
	});

	it("asked over a region walks the window's history as the key does, and takes the keyboard along", () => {
		const { keyboard, dispatched, walked } = world();
		keyboard.inSidebar = true;
		keyboard.history("back", "terminal");
		expect(dispatched).toEqual([
			{ type: "navigate_history", direction: "back" },
		]);
		expect(keyboard.inSidebar).toBe(false);
		expect(window.focusSurface).toHaveBeenCalledTimes(1);
		expect(walked).not.toHaveBeenCalled();
		// A question standing is not answered by leaving it.
		window.modals.isAsking.mockReturnValue(true);
		keyboard.history("back", "terminal");
		keyboard.history("back", "modal");
		expect(dispatched).toHaveLength(1);
	});

	it("asked over a browser pane walks that tab's own history, never the window's", () => {
		const { keyboard, dispatched, walked, model } = world();
		keyboard.history("forward", "pageHost", {
			workspaceId: aWorkspaceId("w9"),
			tab: aBrowserTabId(4),
		});
		// From where the keyboard is, no tab named: the one in front.
		const workspaceId = "w1" as ReturnType<typeof model.selectedWorkspaceId>;
		vi.spyOn(model, "selectedWorkspaceId").mockReturnValue(workspaceId);
		keyboard.history("back", "pageHost");
		expect(walked.mock.calls).toEqual([
			["w9", "forward", 4],
			["w1", "back", undefined],
		]);
		expect(dispatched).toEqual([]);
	});
});
