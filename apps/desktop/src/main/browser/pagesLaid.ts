/**
 * Where the browsers' pages are in the window, and what is drawn over them: the
 * document says each page's place, the tabs what is over it, and both are laid
 * again as either moves (`tabViews.ts`, rules e and f).
 */

import type { PageId, WorkspaceId } from "../../model/ids.js";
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
import type { BrowserHostShell, BrowserHostPorts } from "./browserHost.js";
import type { LaidPage, TabViews } from "./tabViews.js";
import { hasPage, type BrowserTab, inAPane } from "./types.js";
import type {
	WorkspaceBrowserImpl,
	WorkspaceBrowserOptions,
	PlacedTab,
} from "./workspaceBrowser.js";

export interface PagesLaidPorts {
	readonly browsers: ReadonlyMap<WorkspaceId, WorkspaceBrowserImpl>;
	readonly views: Pick<TabViews, "lay" | "overlayOf" | "overlayListening">;
	shell(): Pick<BrowserHostShell, "contents" | "document"> | undefined;
	readonly agentName: BrowserHostPorts["agentName"];
}

/** The document's place, and where in the window that was. */
interface LaidAt {
	readonly place: BrowserPlaceWire;
	readonly at: LayoutRect;
}

/** Live, covered, or, one that shows nothing (not `fine`), neither. */
export function shownAt(
	place: Pick<BrowserPlaceWire, "show">,
	fine: boolean,
): Pick<LaidPage, "visible" | "covered"> {
	return {
		visible: place.show === "live" && fine,
		covered: place.show === "covered" && fine,
	};
}

/** `undefined`: it is not covered there any more. */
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
		pageId: place.pageId,
		rect: place.rect,
		url,
	};
}

export class PagesLaid {
	private places: BrowserPlacesWire["pages"] = [];
	private readonly laidAt = new Map<Electron.WebContents, LaidAt>();

	/** As main last said it, by Workspace. */
	private readonly overDrawn = new Map<
		WorkspaceId,
		Pick<PageOverlayWire, "cursor" | "pins">
	>();
	/**
	 * By page no Agent operates, as its boxes were last laid (`overlayBoxes`):
	 * each box's pin, and where the box is in the page's place.
	 */
	private readonly marks = new Map<
		Electron.WebContents,
		readonly { readonly pin: DrawnPin; readonly at: LayoutRect }[]
	>();
	/** So it is told only what changed. */
	private readonly toldOverlay = new WeakMap<Electron.WebContents, string>();

	constructor(private readonly ports: PagesLaidPorts) {}

	draw(
		workspaceId: WorkspaceId,
		part: Parameters<WorkspaceBrowserOptions["overlay"]>[0],
	): void {
		const before = this.overDrawn.get(workspaceId) ?? { pins: [] };
		this.overDrawn.set(
			workspaceId,
			part.kind === "pins"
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
		// Their boxes are laid again (`relay`), which says what each draws.
		if (part.kind === "pins") this.relay();
		else this.sayOverlays(workspaceId);
	}

	/** It has laid no page yet. */
	restarted(): void {
		this.places = [];
		this.relay();
	}

	/** It is told what it draws, whatever it was told before. */
	listening(workspaceId: WorkspaceId, overlay: Electron.WebContents): void {
		this.toldOverlay.delete(overlay);
		this.ports.views.overlayListening(overlay);
		this.sayOverlays(workspaceId);
	}

	shows(contents: Electron.WebContents): boolean {
		return this.laidAt.has(contents);
	}

	/** One whose page is a view: never a popup's window. */
	tabAt(workspaceId: WorkspaceId, id: PageId): BrowserTab | undefined {
		const tab = this.ports.browsers.get(workspaceId)?.tab(id);
		return tab !== undefined && inAPane(tab) ? tab : undefined;
	}

	placed(wire: BrowserPlacesWire): void {
		this.places = wire.pages;
		this.relay();
	}

	/** Sent for the place the document gave it, if it is there still. */
	sendStill(
		contents: Electron.WebContents,
		url: string,
		rect: LayoutRect,
	): void {
		const wire = stillFor(this.laidAt.get(contents), url, rect);
		if (wire === undefined) return;
		this.ports.shell()?.document.tell(BROWSER_CALLS.onBrowserStill, wire);
	}

	/** Where the document last said, as the tabs are now. */
	relay(): void {
		const shell = this.ports.shell();
		if (shell === undefined) return;
		// The document's CSS pixels are the window's at its zoom.
		const scale = shell.contents.isDestroyed()
			? 1
			: shell.contents.getZoomFactor();
		const pages: LaidPage[] = [];
		/** Shown and not loaded yet: loaded once they are laid. */
		const shown: PlacedTab[] = [];
		const operated = new Set<Electron.WebContents>();
		for (const browser of this.ports.browsers.values())
			for (const tab of browser.operated().keys()) operated.add(tab.contents);
		this.marks.clear();
		this.laidAt.clear();
		for (const place of this.places) {
			const browser = this.ports.browsers.get(place.workspaceId);
			const tab = this.tabAt(place.workspaceId, place.pageId);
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
	 * What is over a page at its place (`tabViews.ts`, rule e): `rect`, in the
	 * window's pixels. Nothing over a page that is neither operated nor in front.
	 */
	private overlayBoxes(
		place: BrowserPlaceWire,
		tab: BrowserTab,
		operated: ReadonlySet<Electron.WebContents>,
		rect: LayoutRect,
		scale: number,
	): LaidPage["overlay"] {
		const state = place.show === "live" ? "shown" : "kept";
		if (operated.has(tab.contents)) return { state, boxes: { kind: "whole" } };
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
			boxes: {
				kind: "marks",
				rects: marks.map(({ at }) => ({
					x: rect.x + Math.round(at.x * scale),
					y: rect.y + Math.round(at.y * scale),
					width: Math.round(at.width * scale),
					height: Math.round(at.height * scale),
				})),
			},
		};
	}

	/**
	 * Over an operated page, who operates it, and over the tab in front, the
	 * cursor and the pins; over any other, its pin's mark, where its box is.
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
