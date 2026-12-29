/**
 * Where the browsers' pages are in the window, and what is drawn over them:
 * the document says each page's place, the tabs say what is over it (the
 * Agent's cursor, the comments' pins, the guard of an operated page), and
 * both are laid again as either moves (`tabViews.ts`, rules e and f).
 */

import type { BrowserTabId } from "../../model/browserTabId.js";
import type { AgentId, WorkspaceId } from "../../model/ids.js";
import { hasPage } from "./types.js";
import { sameRect, type LayoutRect } from "../../model/geometry.js";
import {
	BROWSER_CALLS,
	type BrowserPlacesWire,
	type BrowserPlaceWire,
	type BrowserStillWire,
} from "../../ipc/browser.js";
import {
	PAGE_OVERLAY_CALLS,
	type PageOverlayWire,
} from "../../ipc/pageOverlay.js";
import { markBox, type DrawnPin } from "../../model/pinMark.js";
import type { DocumentOutbox } from "../shell/documentOutbox.js";
import type { LaidPage, TabViews } from "./tabViews.js";
import type { BrowserTab } from "./types.js";
import type {
	WorkspaceBrowserImpl,
	WorkspaceBrowserOptions,
	PlacedTab,
} from "./workspaceBrowser.js";

export interface PagesLaidPorts {
	readonly browsers: ReadonlyMap<WorkspaceId, WorkspaceBrowserImpl>;
	readonly views: Pick<TabViews, "lay" | "overlayOf" | "overlayListening">;
	/** The window's document, which lays the pages. */
	shell():
		| {
				readonly contents: Electron.WebContents;
				readonly document: Pick<DocumentOutbox, "tell">;
		  }
		| undefined;
	agentName(agentId: AgentId): string;
}

/** Where a page was laid last: the document's place, and where in the window it was laid. */
interface LaidAt {
	readonly place: BrowserPlaceWire;
	readonly at: LayoutRect;
}

/** How a page at `place` is laid: live, covered, or, one that shows nothing (not `fine`), neither. */
export function shownAt(
	place: Pick<BrowserPlaceWire, "show">,
	fine: boolean,
): Pick<LaidPage, "visible" | "covered"> {
	return {
		visible: place.show === "live" && fine,
		covered: place.show === "covered" && fine,
	};
}

/** The still of a page taken at `rect`, for the place it is covered at; undefined: it is not there any more. */
export function stillFor(
	laid: LaidAt | undefined,
	url: string,
	rect: LayoutRect,
): BrowserStillWire | undefined {
	if (laid === undefined || laid.place.show !== "covered") return undefined;
	const { at, place } = laid;
	if (!sameRect(at, rect)) return undefined;
	return {
		workspaceId: place.workspaceId,
		tab: place.tab,
		rect: place.rect,
		url,
	};
}

export class PagesLaid {
	/** Where the document last said each page on screen is (`BrowserPlacesWire`). */
	private places: BrowserPlacesWire["pages"] = [];
	/** Each page laid last. */
	private readonly laidAt = new Map<Electron.WebContents, LaidAt>();

	/** What main last said is drawn over each Workspace's tab in front. */
	private readonly overDrawn = new Map<
		WorkspaceId,
		{
			readonly cursor?: PageOverlayWire["cursor"];
			readonly pins: PageOverlayWire["pins"];
		}
	>();
	/**
	 * The pins' marks over each page no Agent operates, as its boxes were
	 * last laid (`overlayBoxes`): each box's pin, and where the box is in
	 * the page's place.
	 */
	private readonly marks = new Map<
		Electron.WebContents,
		readonly { readonly pin: DrawnPin; readonly at: LayoutRect }[]
	>();
	/** What each overlay was last told, so it is told only what changed. */
	private readonly toldOverlay = new WeakMap<Electron.WebContents, string>();

	constructor(private readonly ports: PagesLaidPorts) {}

	/** What a Workspace's browser draws over its tab in front (`WorkspaceBrowserOptions.overlay`). */
	draw(
		workspaceId: WorkspaceId,
		part: Parameters<WorkspaceBrowserOptions["overlay"]>[0],
	): void {
		const before = this.overDrawn.get(workspaceId) ?? { pins: [] };
		this.overDrawn.set(
			workspaceId,
			"pins" in part
				? { ...before, pins: part.pins }
				: {
						...before,
						cursor: {
							state: part.cursor,
							glideMs: part.glideMs,
							glide: part.glide,
						},
					},
		);
		// Pins moved: their boxes are laid again (`relay`), which says
		// what each draws.
		if ("pins" in part) this.relay();
		else this.sayOverlays(workspaceId);
	}

	/** The window's document started over: it has laid no page yet. */
	restarted(): void {
		this.places = [];
		this.relay();
	}

	/** An overlay's page is there and listens: it is told what it draws, whatever it was told before. */
	listening(workspaceId: WorkspaceId, overlay: Electron.WebContents): void {
		this.toldOverlay.delete(overlay);
		this.ports.views.overlayListening(overlay);
		this.sayOverlays(workspaceId);
	}

	/** Whether a pane on screen shows the page. */
	shows(contents: Electron.WebContents): boolean {
		return this.laidAt.has(contents);
	}

	/** The tab a place names: one whose page is a view (never a popup's window). */
	tabAt(workspaceId: WorkspaceId, id: BrowserTabId): BrowserTab | undefined {
		const tab = this.ports.browsers.get(workspaceId)?.tab(id);
		return tab?.popupWindow === undefined ? tab : undefined;
	}

	/**
	 * The document said where the pages on screen are: each laid there,
	 * live, or covered (`BrowserPlaceWire.show`): hidden at once, its still
	 * taken and sent (`tabViews.ts`, rule f).
	 */
	placed(wire: BrowserPlacesWire): void {
		this.places = wire.pages;
		this.relay();
	}

	/** A covered page's still, sent for the place the document gave it, if it is there still. */
	sendStill(
		contents: Electron.WebContents,
		url: string,
		rect: LayoutRect,
	): void {
		const wire = stillFor(this.laidAt.get(contents), url, rect);
		if (wire === undefined) return;
		this.ports.shell()?.document.tell(BROWSER_CALLS.onBrowserStill, wire);
	}

	/**
	 * Lay every page again where the document last said, as the tabs are
	 * now: one that shows nothing (its pane says why) is not seen, and one
	 * an Agent works on goes on drawing where no one sees it.
	 */
	relay(): void {
		const shell = this.ports.shell();
		if (shell === undefined) return;
		// The document's CSS pixels are the window's at its zoom.
		const scale = shell.contents.isDestroyed()
			? 1
			: shell.contents.getZoomFactor();
		const pages: LaidPage[] = [];
		/** The tabs shown not loaded yet: loaded once they are laid. */
		const shown: PlacedTab[] = [];
		const operated = new Set<Electron.WebContents>();
		for (const browser of this.ports.browsers.values())
			for (const tab of browser.operated().keys()) operated.add(tab.contents);
		this.marks.clear();
		this.laidAt.clear();
		for (const place of this.places) {
			const browser = this.ports.browsers.get(place.workspaceId);
			const tab = this.tabAt(place.workspaceId, place.tab);
			if (browser === undefined || tab === undefined) continue;
			if (tab.contents.isDestroyed()) continue;
			const rect = place.rect;
			const at = {
				x: Math.round(rect.x * scale),
				y: Math.round(rect.y * scale),
				width: Math.round(rect.width * scale),
				height: Math.round(rect.height * scale),
			};
			// A page that shows nothing (its pane says why: a problem, or
			// not loaded yet) is neither live nor a still. Shown, a tab not
			// loaded yet is loaded: its page is laid once it has come, its
			// first document committed. Shown before that, the document's
			// first frame was now and then drawn at 100 % and its next at
			// the site's zoom (measured: 23 of 500, none of 500 this way).
			const fine = hasPage(tab) && browser.handedOut(tab);
			if (tab.unloaded !== undefined) shown.push({ browser, tab });
			const overlay = !fine
				? undefined
				: this.overlayBoxes(place, tab, operated, at, scale);
			this.laidAt.set(tab.contents, { place, at });
			pages.push({
				contents: tab.contents,
				rect: at,
				radius: Math.round(place.radius * scale),
				...shownAt(place, fine),
				...(overlay === undefined ? {} : { overlay }),
			});
		}
		this.ports.views.lay(pages, (contents) => operated.has(contents), scale);
		for (const workspaceId of this.ports.browsers.keys())
			this.sayOverlays(workspaceId);
		// After laying: loading one says it changed, which lays again.
		for (const one of shown) one.browser.shown(one.tab);
	}

	/**
	 * What is over a page at its place (`tabViews.ts`, rule e), shown while
	 * the page is live: over an operated page, the one box over its whole
	 * place (the guard, the cursor, the pins); over the tab in front of a
	 * browser no Agent operates, one box per pin's mark (`model/pinMark.ts`),
	 * cut to the page, in the window's pixels at `rect` (its place there)
	 * and DevHub's zoom; nothing over any other.
	 */
	private overlayBoxes(
		place: BrowserPlaceWire,
		tab: BrowserTab,
		operated: ReadonlySet<Electron.WebContents>,
		rect: LayoutRect,
		scale: number,
	): LaidPage["overlay"] {
		const state = place.show === "live" ? "shown" : "kept";
		if (operated.has(tab.contents)) return { state, boxes: "whole" };
		const browser = this.ports.browsers.get(place.workspaceId);
		if (browser?.activeTab() !== tab) return undefined;
		const pins = this.overDrawn.get(place.workspaceId)?.pins ?? [];
		const marks = pins.flatMap((pin) => {
			const box = markBox(pin, rect.width / scale, rect.height / scale);
			return box === undefined ? [] : [{ pin, at: box }];
		});
		if (marks.length === 0) return undefined;
		this.marks.set(tab.contents, marks);
		return {
			state,
			boxes: marks.map(({ at }) => ({
				x: rect.x + Math.round(at.x * scale),
				y: rect.y + Math.round(at.y * scale),
				width: Math.round(at.width * scale),
				height: Math.round(at.height * scale),
			})),
		};
	}

	/**
	 * Tell each overlay box over a Workspace's pages what it draws: over an
	 * operated page, who operates it, and over the tab in front, the cursor
	 * and the pins; over any other, its pin's mark, where its box is.
	 */
	private sayOverlays(workspaceId: WorkspaceId): void {
		const browser = this.ports.browsers.get(workspaceId);
		if (browser === undefined) return;
		const operated = browser.operated();
		const front = browser.activeTab();
		const drawn = this.overDrawn.get(workspaceId) ?? { pins: [] };
		for (const tab of browser.tabs()) {
			const boxes = this.ports.views.overlayOf(tab.contents);
			const agentId = operated.get(tab);
			const marks = this.marks.get(tab.contents) ?? [];
			boxes.forEach((overlay, index) => {
				const mark = marks[index];
				const wire: PageOverlayWire | undefined =
					agentId !== undefined
						? {
								over: { kind: "guard", actor: this.ports.agentName(agentId) },
								...(tab === front && drawn.cursor !== undefined
									? { cursor: drawn.cursor }
									: {}),
								pins: tab === front ? drawn.pins : [],
							}
						: mark === undefined
							? undefined
							: {
									over: { kind: "mark", at: { x: mark.at.x, y: mark.at.y } },
									pins: [mark.pin],
								};
				if (wire === undefined) return;
				const said = JSON.stringify(wire);
				if (this.toldOverlay.get(overlay) === said) return;
				this.toldOverlay.set(overlay, said);
				overlay.send(PAGE_OVERLAY_CALLS.onOverlay.channel, wire);
			});
		}
	}
}
