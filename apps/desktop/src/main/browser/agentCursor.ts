/**
 * Where an Agent is looking and acting in a tab: a cursor of its own over the
 * page, gliding to each target; a ripple on a press; a caret while it types;
 * a soft box round the element it pressed or typed into, labelled with its
 * role and name; and a brief frame round the page when it reads it (a
 * snapshot, a screenshot). `docs/browser.md`, "Seeing the Agent".
 *
 * **The cursor gets there first.** An Agent's input — a move, a press, a
 * wheel, a key — waits for the cursor to arrive where it acts before it is
 * sent (`glideMs`, by distance, at most 300 ms; at once under Reduce Motion),
 * so the person sees the cursor go to the button and then the press land
 * there, not a press and then a cursor catching up. Only while the cursor
 * is on screen: a tab not in front, a page not on screen, waits for nothing.
 *
 * **Never in the page, never in the way.** It is drawn by the window's
 * document over the tab's `<webview>`, taking no input
 * (`shell/side/BrowserOverlay.tsx`), so a page can neither see nor break it
 * and the person's moves and presses reach the page. What it shows comes
 * from the commands an Agent sends through the tab's shared debugger
 * (`DebuggerMux.onAgentCommand`) — the one road the CLI's verbs, scripts and
 * a CDP client all take — and the element boxes from the debugger
 * (`DOM.getContentQuads`), in the page's CSS pixels, scaled by the page's
 * zoom into the webview's. Both are in the document's CSS pixels, so the
 * screen's pixel ratio is the window's business, not this.
 *
 * **Only while an Agent drives the tab in front**, Agents switched on and
 * nobody else holding it: gone at once on a take-over, when switched off, and
 * when the person moves the mouse over the page.
 */

import type { DebuggerMux } from "./debuggerMux.js";
import type { CursorState, PaneRect } from "../../ipc/contract.js";

/** What one Agent command says about where it looks or acts. */
export type Gesture =
	| { readonly kind: "point"; readonly x: number; readonly y: number }
	| { readonly kind: "press"; readonly x: number; readonly y: number }
	| { readonly kind: "scroll"; readonly x: number; readonly y: number }
	| { readonly kind: "type" }
	| { readonly kind: "target"; readonly node: NodeRef }
	| { readonly kind: "look" };

export type NodeRef =
	| { readonly backendNodeId: number }
	| { readonly objectId: string };

/** The gesture in a command an Agent sent to a page, if it has one. */
export function gestureOf(
	method: string,
	params: Readonly<Record<string, unknown>>,
): Gesture | undefined {
	const at = (): { x: number; y: number } | undefined => {
		const x = params["x"];
		const y = params["y"];
		return typeof x === "number" && typeof y === "number"
			? { x, y }
			: undefined;
	};
	const node = (): NodeRef | undefined => {
		const id = params["backendNodeId"];
		if (typeof id === "number") return { backendNodeId: id };
		const object = params["objectId"];
		if (typeof object === "string") return { objectId: object };
		return undefined;
	};
	switch (method) {
		case "Input.dispatchMouseEvent": {
			const point = at();
			if (point === undefined) return undefined;
			const type = params["type"];
			if (type === "mousePressed") return { kind: "press", ...point };
			if (type === "mouseWheel") return { kind: "scroll", ...point };
			return { kind: "point", ...point };
		}
		case "Input.insertText":
		case "Input.dispatchKeyEvent":
		case "Input.imeSetComposition":
			return { kind: "type" };
		case "DOM.focus":
		case "DOM.scrollIntoViewIfNeeded":
		case "DOM.getContentQuads":
		case "DOM.getBoxModel":
		case "DOM.setFileInputFiles": {
			const ref = node();
			return ref === undefined ? undefined : { kind: "target", node: ref };
		}
		case "Accessibility.getFullAXTree":
		case "Page.captureScreenshot":
		case "DOMSnapshot.captureSnapshot":
			return { kind: "look" };
		default:
			return undefined;
	}
}

/**
 * A content quad of the page's (CSS pixels from its viewport's corner) as a
 * box over its webview: scaled by the page's zoom.
 */
export function toPane(quad: readonly number[], zoom: number): PaneRect {
	const xs = [quad[0]!, quad[2]!, quad[4]!, quad[6]!].map((v) => v * zoom);
	const ys = [quad[1]!, quad[3]!, quad[5]!, quad[7]!].map((v) => v * zoom);
	const x = Math.min(...xs);
	const y = Math.min(...ys);
	return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

/** The shortest glide (`--motion-fast`) and the longest. */
export const GLIDE_MIN_MS = 120;
export const GLIDE_MAX_MS = 300;
/** Closer than this is a nudge: drawn at once, nothing to watch. */
const NUDGE_PX = 8;

/**
 * How long the cursor takes from where it was drawn to `to`: a hop is
 * quick, across the page a little longer, never long enough to wait on.
 * Nothing drawn before (its first appearance) or a nudge is at once.
 */
export function glideMs(
	from: { readonly x: number; readonly y: number } | undefined,
	to: { readonly x: number; readonly y: number } | undefined,
): number {
	if (from === undefined || to === undefined) return 0;
	const distance = Math.hypot(to.x - from.x, to.y - from.y);
	if (distance < NUDGE_PX) return 0;
	return Math.min(GLIDE_MAX_MS, GLIDE_MIN_MS + distance / 4);
}

/** The gestures an Agent's command waits on: its input, where the cursor acts. */
function waitsForCursor(gesture: Gesture): boolean {
	return (
		gesture.kind === "point" ||
		gesture.kind === "press" ||
		gesture.kind === "scroll" ||
		gesture.kind === "type"
	);
}

function far(
	a: { readonly x: number; readonly y: number } | undefined,
	b: { readonly x: number; readonly y: number },
): boolean {
	return a === undefined || Math.hypot(a.x - b.x, a.y - b.y) >= NUDGE_PX;
}

/** How long the box, the caret and a press's emphasis stay. */
const BOX_MS = 1_200;
const TYPING_MS = 700;
/** How often an element followed is measured again (the page may scroll). */
const FOLLOW_MS = 120;

/** What the overlay needs of the tab it is over. */
export interface CursorTab {
	readonly contents: Electron.WebContents;
	readonly mux: DebuggerMux;
	/** The zoom its document is drawn at, DevHub's (`zoom.ts`); 1 when unset. */
	readonly zoom?: number;
}

/**
 * One Workspace browser's overlay: what the document draws over the tab in
 * front, for the Agent's cursor on that tab. This holds it and says it
 * (`output`); the document draws it.
 */
export class AgentCursor {
	private tab: CursorTab | undefined;
	private onScreen = false;
	private state: CursorState = {
		shown: false,
		presses: 0,
		typing: false,
		looks: 0,
	};
	/** The element the cursor and box are on, followed while they show. */
	private anchor:
		| { node: NodeRef; label: string; boxUntil: number }
		| undefined;
	private typingUntil = 0;
	private follow: ReturnType<typeof setInterval> | undefined;
	/** The person moved over the page: hidden until the Agent's next act. */
	private personHere = false;
	/** When the cursor is where it was last drawn: the end of its glide there. */
	private arriving: Promise<void> = Promise.resolve();
	/** The glide under way: how long it was drawn over, and when it ends. */
	private gliding: { readonly ms: number; readonly ends: number } | undefined;
	private readonly unsubscribe = new Map<CursorTab, () => void>();
	/** The gestures heard, drawn in turn (`watch`). */
	private gestures: Promise<void> = Promise.resolve();
	private readonly driving: (tab: CursorTab) => boolean;
	private readonly output: (state: CursorState, glideMs: number) => void;

	constructor(options: {
		/** An Agent drives this tab now, switched on, nobody else holding it. */
		readonly driving: (tab: CursorTab) => boolean;
		/** What the document is to draw now, the cursor gliding for `glideMs`. */
		readonly output?: (state: CursorState, glideMs: number) => void;
	}) {
		this.driving = options.driving;
		this.output = options.output ?? (() => undefined);
	}

	/** What it draws now: for tests and the pane's own checks. */
	current(): CursorState {
		return this.state;
	}

	/** Hear a tab's Agent commands. */
	watch(tab: CursorTab): void {
		if (this.unsubscribe.has(tab)) return;
		this.unsubscribe.set(
			tab,
			tab.mux.onAgentCommand((method, params, sessionId) => {
				// A frame's own session is not the page's coordinates.
				if (sessionId !== undefined) return;
				const gesture = gestureOf(method, params);
				if (gesture === undefined) return undefined;
				// One after another, in the order they were sent: each may ask
				// the page about an element first, and a press drawn before
				// the element it presses (its box, its label) would miss it.
				const drawn = this.gestures
					.then(() => this.gesture(tab, gesture))
					.catch((error: unknown) => {
						console.warn("[devhub] browser: the Agent's cursor:", error);
					});
				this.gestures = drawn;
				// An input goes once the cursor is where it acts.
				return waitsForCursor(gesture) ? drawn : undefined;
			}),
		);
	}

	forget(tab: CursorTab): void {
		this.unsubscribe.get(tab)?.();
		this.unsubscribe.delete(tab);
		if (this.tab === tab) this.reset();
	}

	/** The tab in front, and whether its page is on screen. */
	place(tab: CursorTab | undefined, onScreen: boolean): void {
		if (tab !== this.tab) this.reset();
		this.tab = tab;
		this.onScreen = onScreen;
		this.sync();
	}

	/** Who holds the browser changed: shown or gone at once. */
	sync(): void {
		const shown =
			this.tab !== undefined &&
			this.onScreen &&
			!this.personHere &&
			this.state.cursor !== undefined &&
			this.driving(this.tab);
		if (!shown) {
			this.stopFollowing();
			if (this.state.shown) void this.render({ ...this.state, shown: false });
			return;
		}
		if (!this.state.shown) void this.render({ ...this.state, shown: true });
	}

	dispose(): void {
		for (const off of this.unsubscribe.values()) off();
		this.unsubscribe.clear();
		this.stopFollowing();
	}

	private reset(): void {
		this.anchor = undefined;
		this.personHere = false;
		this.stopFollowing();
		this.state = {
			...this.state,
			cursor: undefined,
			box: undefined,
			typing: false,
		};
	}

	private async gesture(tab: CursorTab, gesture: Gesture): Promise<void> {
		if (tab !== this.tab) return;
		this.personHere = false;
		// Back on screen where it was last, if it went (the Agent paused, the
		// person moved over the page): from there it glides to what is next.
		this.sync();
		const zoom = tab.zoom ?? 1;
		switch (gesture.kind) {
			case "point":
			case "scroll": {
				const point = { x: gesture.x * zoom, y: gesture.y * zoom };
				// Off the element it was on: no longer followed there.
				if (far(this.state.cursor, point)) this.anchor = undefined;
				await this.moveTo(point);
				break;
			}
			case "press": {
				const point = { x: gesture.x * zoom, y: gesture.y * zoom };
				if (far(this.state.cursor, point)) this.anchor = undefined;
				await this.moveTo(point);
				const anchor = this.anchor;
				const box =
					anchor === undefined ? undefined : await this.box(tab, anchor.node);
				const inside =
					anchor !== undefined &&
					box !== undefined &&
					point.x >= box.x - 1 &&
					point.x <= box.x + box.width + 1 &&
					point.y >= box.y - 1 &&
					point.y <= box.y + box.height + 1;
				if (inside) {
					anchor.boxUntil = Date.now() + BOX_MS;
					this.anchor = anchor;
				} else this.anchor = undefined;
				// The ripple, as the press goes.
				void this.render({
					...this.state,
					cursor: point,
					presses: this.state.presses + 1,
					box: inside ? { ...box, label: anchor.label } : undefined,
				});
				break;
			}
			case "type": {
				this.typingUntil = Date.now() + TYPING_MS;
				if (this.anchor !== undefined)
					this.anchor.boxUntil = Date.now() + BOX_MS;
				const anchor = this.anchor;
				const box =
					anchor === undefined ? undefined : await this.box(tab, anchor.node);
				const arrival = this.render({
					...this.state,
					typing: true,
					...(box === undefined || anchor === undefined
						? {}
						: {
								box: { ...box, label: anchor.label },
								cursor: centre(box),
							}),
				});
				this.sync();
				this.startFollowing();
				// The keys go once the cursor is on the field.
				await arrival;
				return;
			}
			case "target": {
				const box = await this.box(tab, gesture.node);
				if (box === undefined) break;
				this.anchor = {
					node: gesture.node,
					label: await this.label(tab, gesture.node),
					boxUntil: 0,
				};
				void this.render({ ...this.state, cursor: centre(box) });
				break;
			}
			case "look":
				void this.render({
					...this.state,
					looks: this.state.looks + 1,
					cursor: this.state.cursor ?? { x: 24, y: 24 },
				});
				break;
		}
		this.sync();
		this.startFollowing();
	}

	/**
	 * Glide to `point` and answer when the cursor is drawn there — at once
	 * when nobody can see it glide (not shown, its page not on screen).
	 */
	private async moveTo(point: { x: number; y: number }): Promise<void> {
		const arrival = this.render({ ...this.state, cursor: point });
		// Its first appearance is where it first acts.
		this.sync();
		this.startFollowing();
		await arrival;
	}

	/** Measure the element followed again: the page may have scrolled under it. */
	private startFollowing(): void {
		if (this.follow !== undefined) return;
		this.follow = setInterval(() => void this.tick(), FOLLOW_MS);
		this.follow.unref?.();
	}

	private stopFollowing(): void {
		if (this.follow !== undefined) clearInterval(this.follow);
		this.follow = undefined;
	}

	private async tick(): Promise<void> {
		const tab = this.tab;
		if (tab === undefined || !this.state.shown) return this.stopFollowing();
		const anchor = this.anchor;
		const box =
			anchor === undefined ? undefined : await this.box(tab, anchor.node);
		// As things are once it has measured, not as they were before: a
		// take-over or a gesture meanwhile is not undone by this.
		if (tab !== this.tab || !this.state.shown || anchor !== this.anchor) return;
		const now = Date.now();
		const typing = now < this.typingUntil;
		let next: CursorState = { ...this.state, typing };
		if (this.anchor !== undefined) {
			if (box === undefined) this.anchor = undefined;
			else {
				next = {
					...next,
					cursor: centre(box),
					box:
						now < this.anchor.boxUntil
							? { ...box, label: this.anchor.label }
							: undefined,
				};
			}
		} else if (next.box !== undefined) next = { ...next, box: undefined };
		if (JSON.stringify(next) !== JSON.stringify(this.state))
			void this.render(next);
		if (this.anchor === undefined && !typing && next.box === undefined)
			this.stopFollowing();
	}

	private async box(
		tab: CursorTab,
		node: NodeRef,
	): Promise<PaneRect | undefined> {
		if (tab.contents.isDestroyed()) return undefined;
		try {
			const { quads } = (await tab.mux.internal(
				"DOM.getContentQuads",
				node,
			)) as {
				quads: number[][];
			};
			const quad = quads[0];
			return quad === undefined ? undefined : toPane(quad, tab.zoom ?? 1);
		} catch {
			return undefined;
		}
	}

	private async label(tab: CursorTab, node: NodeRef): Promise<string> {
		try {
			const { nodes } = (await tab.mux.internal(
				"Accessibility.getPartialAXTree",
				{
					...node,
					fetchRelatives: false,
				},
			)) as {
				nodes: { role?: { value?: string }; name?: { value?: string } }[];
			};
			const one = nodes.at(-1);
			const role = one?.role?.value ?? "";
			const name = (one?.name?.value ?? "").trim().slice(0, 40);
			return name.length === 0 ? role : `${role} "${name}"`;
		} catch {
			return "";
		}
	}

	/** The person moved over the page: the cursor goes until the Agent acts again. */
	personMoved(): void {
		if (this.personHere) return;
		this.personHere = true;
		this.sync();
	}

	/**
	 * Draw `state`, the cursor gliding from where it was drawn; answers when
	 * it has arrived — at once when nobody can see it go (not shown: the tab
	 * not in front, its page not on screen).
	 */
	private render(state: CursorState): Promise<void> {
		const before = this.state;
		this.state = state;
		const now = Date.now();
		const going = this.gliding !== undefined && now < this.gliding.ends;
		const moved =
			before.cursor?.x !== state.cursor?.x ||
			before.cursor?.y !== state.cursor?.y;
		if (!state.shown || !before.shown) this.gliding = undefined;
		else if (moved) {
			const ms = glideMs(before.cursor, state.cursor);
			this.gliding = ms > 0 ? { ms, ends: now + ms } : undefined;
		} else if (!going) this.gliding = undefined;
		// Drawn where it already is (a caret, a box, a label) while a glide
		// is under way, the glide's duration is said again: the document's
		// transition is cancelled by a duration of 0 (measured: the cursor
		// jumped to the end of its glide at the next state).
		this.output(state, this.gliding?.ms ?? 0);
		// The document glides it over that long (`BrowserOverlay.tsx`): the
		// act waits for it, the time the person watches it go. Drawn where it
		// already is, it arrives when the glide still going there ends: a
		// press right after the element was found is not before the cursor.
		if (this.gliding === undefined) this.arriving = Promise.resolve();
		else if (moved) {
			const ends = this.gliding.ends;
			this.arriving = new Promise((arrived) => setTimeout(arrived, ends - now));
		}
		return this.arriving;
	}
}

function centre(box: PaneRect): { x: number; y: number } {
	return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}
