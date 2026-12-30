/**
 * Where an Agent is looking and acting in a tab, for the page's overlay to draw
 * (`docs/browser.md`, "Seeing the Agent"; `pageOverlay/PageOverlayApp.tsx`),
 * and the wait of its input for the cursor. What it shows comes from the
 * commands an Agent sends through the tab's shared debugger
 * (`DebuggerMux.onAgentCommand`), the one road that verbs, scripts and CDP
 * clients all take.
 */

import { TYPING_METHODS } from "./keys.js";
import type { AxNode } from "./snapshot.js";
import { lineTo, NAME_CHARS } from "../../model/cutText.js";
import { FAST_MOTION_MS } from "../../model/hand.js";
import { sameJson } from "../../model/jsonValue.js";
import { failureStack } from "../../model/failure.js";
import { boxOf, type DomNodeRef } from "./pagePoint.js";
import { type BrowserTab, zoomOf } from "./types.js";
import type { CursorState } from "../../ipc/pageOverlay.js";
import {
	type LayoutRect,
	type Point,
	samePoint,
} from "../../model/geometry.js";
import { oneAtATime } from "../../model/inTurn.js";

/** A place is in the page's own pixels. */
export type CursorGesture =
	| (Point & { readonly kind: "point" })
	| (Point & { readonly kind: "press" })
	| (Point & { readonly kind: "scroll" })
	| { readonly kind: "type" }
	| { readonly kind: "target"; readonly node: DomNodeRef }
	| { readonly kind: "look" };

export function gestureOf(
	method: string,
	params: Readonly<Record<string, unknown>>,
): CursorGesture | undefined {
	const at = (): Point | undefined => {
		const x = params["x"];
		const y = params["y"];
		return typeof x === "number" && typeof y === "number"
			? { x, y }
			: undefined;
	};
	const node = (): DomNodeRef | undefined => {
		const id = params["backendNodeId"];
		if (typeof id === "number") return { backendNodeId: id };
		const object = params["objectId"];
		if (typeof object === "string") return { objectId: object };
		return undefined;
	};
	if (TYPING_METHODS.has(method)) return { kind: "type" };
	switch (method) {
		case "Input.dispatchMouseEvent": {
			const point = at();
			if (point === undefined) return undefined;
			const type = params["type"];
			if (type === "mousePressed") return { kind: "press", ...point };
			if (type === "mouseWheel") return { kind: "scroll", ...point };
			return { kind: "point", ...point };
		}
		case "DOM.focus":
		case "DOM.scrollIntoViewIfNeeded":
		case "DOM.getContentQuads":
		case "DOM.getBoxModel": {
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

/** `quad`: in the page's CSS pixels, from its viewport's corner. */
export function toPane(quad: readonly number[], zoom: number): LayoutRect {
	return boxOf(quad.map((v) => v * zoom));
}

export const GLIDE_MIN_MS = FAST_MOTION_MS;
export const GLIDE_MAX_MS = 300;
/** Closer than this is a nudge, with nothing to watch. */
const NUDGE_PX = 8;
/**
 * Past a glide's own length, before the act goes without the document's word.
 */
export const ARRIVAL_SLACK_MS = 2_000;

export function glideMs(
	from: Point | undefined,
	to: Point | undefined,
): number {
	if (from === undefined || to === undefined) return 0;
	const distance = Math.hypot(to.x - from.x, to.y - from.y);
	if (distance < NUDGE_PX) return 0;
	return Math.min(GLIDE_MAX_MS, GLIDE_MIN_MS + distance / 4);
}

function waitsForCursor(gesture: CursorGesture): boolean {
	return (
		gesture.kind === "point" ||
		gesture.kind === "press" ||
		gesture.kind === "scroll" ||
		gesture.kind === "type"
	);
}

function far(a: Point | undefined, b: Point): boolean {
	return a === undefined || Math.hypot(a.x - b.x, a.y - b.y) >= NUDGE_PX;
}

/** How long each stays. */
const BOX_MS = 1_200;
const TYPING_MS = 700;
/** The page may scroll under the element followed. */
const FOLLOW_MS = 120;

/** One Workspace browser's, on the tab in front. */
export class AgentCursor {
	private tab: BrowserTab | undefined;
	private onScreen = false;
	private state: CursorState = {
		shown: false,
		presses: 0,
		typing: false,
		looks: 0,
	};
	/** What the cursor and the box are on, while they show. */
	private anchor:
		| { node: DomNodeRef; label: string; boxUntil: number }
		| undefined;
	private typingUntil = 0;
	private follow: ReturnType<typeof setInterval> | undefined;
	/** Until the Agent's next act. */
	private personHere = false;
	/**
	 * Until the document says it drew the cursor at its end. The acts waiting are
	 * each from a glide up to this one: a glide turned elsewhere midway arrives
	 * where the last one ends.
	 */
	private gliding:
		| (Glide & {
				readonly arrived: Promise<void>;
				readonly arrive: () => void;
				readonly late: ReturnType<typeof setTimeout>;
		  })
		| undefined;
	private glides = 0;
	private readonly unsubscribe = new Map<BrowserTab, () => void>();
	/** Drawn in turn. */
	private readonly gestures = oneAtATime();
	private readonly driving: (tab: BrowserTab) => boolean;
	private readonly output: (state: CursorState, glide: Glide) => void;

	constructor(options: {
		/** An Agent operates it now (`WorkspaceBrowserImpl.operated`). */
		readonly driving: (tab: BrowserTab) => boolean;
		/**
		 * What the document is to draw now; it says back when the cursor is drawn
		 * at `glide`'s end (`arrived`).
		 */
		readonly output?: (state: CursorState, glide: Glide) => void;
	}) {
		this.driving = options.driving;
		this.output = options.output ?? (() => undefined);
	}

	/** What it draws now: for tests and the pane's own checks. */
	current(): CursorState {
		return this.state;
	}

	watch(tab: BrowserTab): void {
		if (this.unsubscribe.has(tab)) return;
		this.unsubscribe.set(
			tab,
			tab.mux.onAgentCommand((method, params, cdpSession) => {
				// A frame's own session is not the page's coordinates.
				if (cdpSession !== undefined) return;
				const gesture = gestureOf(method, params);
				if (gesture === undefined) return undefined;
				// One after another, in the order they were sent: each may ask
				// the page about an element first, and a press drawn before
				// the element it presses (its box, its label) would miss it.
				const drawn = this.gestures(() => this.gesture(tab, gesture)).catch(
					(error: unknown) => {
						console.warn(
							"[devhub] browser: the Agent's cursor:",
							failureStack(error),
						);
					},
				);
				return waitsForCursor(gesture) ? drawn : undefined;
			}),
		);
	}

	forget(tab: BrowserTab): void {
		this.unsubscribe.get(tab)?.();
		this.unsubscribe.delete(tab);
		if (this.tab === tab) this.reset();
	}

	/** `tab`: the one in front. */
	place(tab: BrowserTab | undefined, onScreen: boolean): void {
		if (tab !== this.tab) this.reset();
		this.tab = tab;
		this.onScreen = onScreen;
		this.sync();
	}

	/** After `driving` may have changed. */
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
		this.landed();
	}

	/**
	 * The document drew the cursor at the end of glide `n`. A number from before
	 * the glide under way (one turned elsewhere midway) is no arrival.
	 */
	arrived(n: number): void {
		if (this.gliding !== undefined && n >= this.gliding.n) this.landed();
	}

	/** What waited for one goes. */
	private landed(): void {
		const gliding = this.gliding;
		if (gliding === undefined) return;
		this.gliding = undefined;
		clearTimeout(gliding.late);
		gliding.arrive();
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

	/** `at` is in the page's pixels, the answer in the window's. */
	private async pointAt(at: Point, zoom: number): Promise<Point> {
		const point = { x: at.x * zoom, y: at.y * zoom };
		// Off the element it was on: no longer followed there.
		if (far(this.state.cursor, point)) this.anchor = undefined;
		await this.moveTo(point);
		return point;
	}

	private async gesture(
		tab: BrowserTab,
		gesture: CursorGesture,
	): Promise<void> {
		if (tab !== this.tab) return;
		this.personHere = false;
		// Back on screen where it was last, if it went (the Agent paused, the
		// person moved over the page): from there it glides to what is next.
		this.sync();
		const zoom = zoomOf(tab);
		switch (gesture.kind) {
			case "point":
			case "scroll":
				await this.pointAt(gesture, zoom);
				break;
			case "press": {
				const point = await this.pointAt(gesture, zoom);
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

	/** Answers when the cursor is drawn there (`render`). */
	private async moveTo(point: Point): Promise<void> {
		const arrival = this.render({ ...this.state, cursor: point });
		// Its first appearance is where it first acts.
		this.sync();
		this.startFollowing();
		await arrival;
	}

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
		if (!sameJson(next, this.state)) void this.render(next);
		if (this.anchor === undefined && !typing && next.box === undefined)
			this.stopFollowing();
	}

	private async box(
		tab: BrowserTab,
		node: DomNodeRef,
	): Promise<LayoutRect | undefined> {
		if (tab.contents.isDestroyed()) return undefined;
		try {
			const { quads } = (await tab.mux.internal(
				"DOM.getContentQuads",
				node,
			)) as {
				quads: number[][];
			};
			const quad = quads[0];
			return quad === undefined ? undefined : toPane(quad, zoomOf(tab));
		} catch {
			return undefined;
		}
	}

	private async label(tab: BrowserTab, node: DomNodeRef): Promise<string> {
		try {
			const { nodes } = (await tab.mux.internal(
				"Accessibility.getPartialAXTree",
				{
					...node,
					fetchRelatives: false,
				},
			)) as {
				nodes: AxNode[];
			};
			const one = nodes.at(-1);
			const role = String(one?.role?.value ?? "");
			const name = lineTo(String(one?.name?.value ?? ""), NAME_CHARS);
			return name.length === 0 ? role : `${role} "${name}"`;
		} catch {
			return "";
		}
	}

	personMoved(): void {
		if (this.personHere) return;
		this.personHere = true;
		this.sync();
	}

	/**
	 * Answers when the document says the cursor is drawn there: at once when
	 * nobody can see it go (its tab not in front, its page not on screen) or
	 * there is no glide to watch.
	 */
	private render(state: CursorState): Promise<void> {
		const before = this.state;
		this.state = state;
		const moved = !samePoint(before.cursor, state.cursor);
		const ms =
			state.shown && before.shown && moved
				? glideMs(before.cursor, state.cursor)
				: 0;
		if (ms > 0) {
			// Turned elsewhere midway: what waited for the glide before waits
			// for this one, which ends where the cursor now goes.
			const turned = this.gliding;
			if (turned !== undefined) clearTimeout(turned.late);
			let arrive: () => void = () => undefined;
			const arrived = new Promise<void>((resolve) => (arrive = resolve));
			if (turned !== undefined) void arrived.then(turned.arrive);
			this.glides += 1;
			const n = this.glides;
			const late = setTimeout(() => {
				console.warn(
					`[devhub] browser: the Agent's cursor: the document did not say it drew glide ${String(n)} (${String(ms)} ms) at its end within ${String(ARRIVAL_SLACK_MS)} ms after; the Agent's act goes without it`,
				);
				this.arrived(n);
			}, ms + ARRIVAL_SLACK_MS);
			late.unref?.();
			this.gliding = { n, ms, arrived, arrive, late };
		} else if (!state.shown || !before.shown || moved) {
			// Hidden, first drawn, or a jump: nothing glides any more.
			this.landed();
		}
		// Drawn where it already is (a caret, a box, a label) while a glide
		// is under way, the glide is said again: the document's transition
		// is cancelled by a duration of 0 (measured: the cursor jumped to the
		// end of its glide at the next state).
		const gliding = this.gliding;
		this.output(state, { ms: gliding?.ms ?? 0, n: gliding?.n ?? 0 });
		return gliding?.arrived ?? Promise.resolve();
	}
}

/** `n` 0: none. */
export interface Glide {
	readonly ms: number;
	readonly n: number;
}

function centre(box: LayoutRect): Point {
	return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}
