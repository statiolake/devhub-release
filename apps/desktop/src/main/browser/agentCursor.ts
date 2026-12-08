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
 * is on screen: a tab not in front, a hidden overlay, waits for nothing.
 *
 * **Never in the page, never in the way.** It is drawn in a transparent
 * window of DevHub's own over the tab that ignores the mouse, so a page can
 * neither see nor break it and the person's moves and presses reach the page. What it shows comes
 * from the commands an Agent sends through the tab's shared debugger
 * (`DebuggerMux.onAgentCommand`) — the one road the CLI's verbs, scripts and
 * a CDP client all take — and the element boxes from the debugger
 * (`DOM.getContentQuads`), in the page's CSS pixels, scaled by the page's
 * zoom into the view's. Both views are in the window's DIPs, so the screen's
 * pixel ratio is the window's business, not this.
 *
 * **Only while an Agent drives the tab in front**, Agents switched on and
 * nobody else holding it: gone at once on a take-over, when switched off, and
 * when the person moves the mouse over the page.
 */

import { electron } from "../electron.js";
import type { DebuggerMux } from "./debuggerMux.js";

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

export interface PaneRect {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
}

/**
 * A content quad of the page's (CSS pixels from its viewport's corner) as a
 * box in the view over it: scaled by the page's zoom.
 */
export function toPane(quad: readonly number[], zoom: number): PaneRect {
	const xs = [quad[0]!, quad[2]!, quad[4]!, quad[6]!].map((v) => v * zoom);
	const ys = [quad[1]!, quad[3]!, quad[5]!, quad[7]!].map((v) => v * zoom);
	const x = Math.min(...xs);
	const y = Math.min(...ys);
	return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

/** What the overlay draws, as it is now. */
export interface CursorState {
	readonly shown: boolean;
	readonly cursor?: { readonly x: number; readonly y: number };
	readonly box?: PaneRect & { readonly label: string };
	/** Counts up: each press is one ripple. */
	readonly presses: number;
	readonly typing: boolean;
	/** Counts up: each read is one frame round the page. */
	readonly looks: number;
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
 * One Workspace browser's overlay: one view, over the tab in front, drawing
 * the Agent's cursor for that tab.
 */
export class AgentCursor {
	/**
	 * A window of its own, transparent and ignoring the mouse, over the
	 * tab: a view in the main window would take the presses meant for the
	 * page, and a view cannot let them through; a window can
	 * (`setIgnoreMouseEvents`).
	 *
	 * **Shown only while DevHub's window has the focus, then kept shown.**
	 * Showing a child window is never inactive on macOS: Electron's
	 * `showInactive` reattaches it to its parent and orders it
	 * `orderFrontRegardless`, over every other app's windows — DevHub's
	 * window with it — whatever the person was using. An Agent drives while
	 * the person is elsewhere, so the window is shown (`reveal`) only while
	 * its parent is focused, or when the parent next is, and from then on it
	 * stays: what goes and comes with the Agent is what it draws (`shown`),
	 * never the window. Hiding it between gestures would make each next
	 * gesture a raise, or leave the cursor out of sight exactly while the
	 * person watches from another app.
	 */
	private view: Electron.BrowserWindow | undefined;
	/** The overlay's page has loaded (or gone): what it draws can be seen. */
	private viewReady: Promise<void> = Promise.resolve();
	private parentMoved: (() => void) | undefined;
	private tab: CursorTab | undefined;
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
	private placed:
		| { window: Electron.BaseWindow; rect: Electron.Rectangle }
		| undefined;
	private readonly unsubscribe = new Map<CursorTab, () => void>();
	/** The gestures heard, drawn in turn (`watch`). */
	private gestures: Promise<void> = Promise.resolve();
	private readonly driving: (tab: CursorTab) => boolean;

	constructor(options: {
		/** An Agent drives this tab now, switched on, nobody else holding it. */
		readonly driving: (tab: CursorTab) => boolean;
	}) {
		this.driving = options.driving;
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

	/** The tab in front, laid at `rect` in `window`, or none on screen. */
	place(
		tab: CursorTab | undefined,
		placed:
			| { window: Electron.BaseWindow; rect: Electron.Rectangle }
			| undefined,
	): void {
		if (tab !== this.tab) this.reset();
		this.tab = tab;
		this.placed = placed;
		this.sync();
	}

	/** Who holds the browser changed: shown or gone at once. */
	sync(): void {
		const shown =
			this.tab !== undefined &&
			this.placed !== undefined &&
			!this.personHere &&
			this.state.cursor !== undefined &&
			this.driving(this.tab);
		if (!shown) {
			// The window stays (`view`): only what it draws goes.
			this.stopFollowing();
			if (this.state.shown) void this.render({ ...this.state, shown: false });
			return;
		}
		const { window } = this.placed!;
		const view = this.ensureView(window);
		this.position();
		this.reveal(view, window);
		if (!this.state.shown) void this.render({ ...this.state, shown: true });
	}

	/**
	 * Put the overlay's window on screen — only while its parent has the
	 * focus, since showing it brings DevHub over the app the person is in
	 * (`view`). Otherwise the parent's next `focus` does it (`ensureView`).
	 */
	private reveal(
		view: Electron.BrowserWindow,
		parent: Electron.BaseWindow,
	): void {
		if (view.isDestroyed() || view.isVisible()) return;
		if (!parent.isFocused()) return;
		view.showInactive();
	}

	dispose(): void {
		for (const off of this.unsubscribe.values()) off();
		this.unsubscribe.clear();
		this.stopFollowing();
		this.parentMoved?.();
		if (this.view !== undefined && !this.view.isDestroyed())
			this.view.destroy();
		this.view = undefined;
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
	 * when nobody can see it glide (not shown, its window not on screen).
	 */
	private async moveTo(point: { x: number; y: number }): Promise<void> {
		const arrival = this.render({ ...this.state, cursor: point });
		// Its first appearance is where it first acts.
		this.sync();
		this.startFollowing();
		await arrival;
		// The overlay's window is made at the first act and its page is still
		// loading: that act goes once the cursor is drawn, as every later one.
		const view = this.view;
		if (
			this.state.shown &&
			view !== undefined &&
			!view.isDestroyed() &&
			view.isVisible() &&
			view.webContents.isLoading()
		)
			await this.viewReady;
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

	/** Over the tab's rectangle, in the screen's coordinates. */
	private position(): void {
		const view = this.view;
		const placed = this.placed;
		if (view === undefined || view.isDestroyed() || placed === undefined)
			return;
		const content = placed.window.getContentBounds();
		view.setBounds({
			x: content.x + placed.rect.x,
			y: content.y + placed.rect.y,
			width: placed.rect.width,
			height: placed.rect.height,
		});
	}

	private ensureView(parent: Electron.BaseWindow): Electron.BrowserWindow {
		if (this.view !== undefined && !this.view.isDestroyed()) return this.view;
		const view = new electron.BrowserWindow({
			parent,
			show: false,
			frame: false,
			transparent: true,
			backgroundColor: "#00000000",
			hasShadow: false,
			focusable: false,
			resizable: false,
			movable: false,
			skipTaskbar: true,
			webPreferences: {
				sandbox: true,
				contextIsolation: true,
				nodeIntegration: false,
				spellcheck: false,
			},
		});
		// Never takes input: every press and move goes to the page under it.
		view.setIgnoreMouseEvents(true);
		void view.webContents.loadURL(
			`data:text/html;charset=utf-8,${encodeURIComponent(OVERLAY_HTML)}`,
		);
		this.viewReady = new Promise<void>((ready) => {
			view.webContents.once("did-finish-load", () => ready());
			view.webContents.once("did-fail-load", (_event, code, description) => {
				console.warn(
					`[devhub] browser: the Agent's cursor's page did not load: ${description} (${String(code)})`,
				);
				ready();
			});
			view.once("closed", () => ready());
		});
		view.webContents.on("did-finish-load", () => void this.render(this.state));
		const follow = () => this.position();
		// The person came to DevHub: the overlay may be shown now without
		// raising anything (`view`), if there is something to draw.
		const focused = () => {
			if (this.state.shown) this.reveal(view, parent);
		};
		parent.on("move", follow);
		parent.on("resize", follow);
		parent.on("focus", focused);
		this.parentMoved = () => {
			parent.off("move", follow);
			parent.off("resize", follow);
			parent.off("focus", focused);
		};
		this.view = view;
		return view;
	}

	/**
	 * Draw `state`, the cursor gliding from where it was drawn; answers when
	 * it has arrived — at once when nobody can see it go (not shown, or its
	 * window not on screen: `reveal`).
	 */
	private render(state: CursorState): Promise<void> {
		const before = this.state;
		this.state = state;
		const view = this.view;
		const contents = view?.webContents;
		if (
			view === undefined ||
			view.isDestroyed() ||
			contents === undefined ||
			contents.isDestroyed() ||
			contents.isLoading()
		)
			return Promise.resolve();
		const glide =
			before.shown && state.shown ? glideMs(before.cursor, state.cursor) : 0;
		const drawn = contents
			.executeJavaScript(
				`window.draw && window.draw(${JSON.stringify(state)}, ${String(glide)})`,
			)
			.then(
				() => undefined,
				(error: unknown) => {
					// The overlay's page went (the window closing with DevHub's).
					if (!contents.isDestroyed())
						console.warn("[devhub] browser: the Agent's cursor:", error);
				},
			);
		return state.shown && view.isVisible() ? drawn : Promise.resolve();
	}
}

function centre(box: PaneRect): { x: number; y: number } {
	return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/**
 * The overlay's page: nothing of a site's, nothing it can reach. Its colours
 * hold on a light page and a dark one alike — a dark arrow ringed in white,
 * the box in the accent's blue — so it does not follow DevHub's theme.
 * The glide is a change of place (`glideMs`, the duration `draw` is
 * given, on `--ease-standard`), the ripple and the frame arrive and go
 * (docs/motion.md); with reduced motion each is a jump, and the ripple a
 * still ring that goes.
 *
 * `draw(state, glide)` answers when the cursor is drawn where `state` puts
 * it: when its glide ends, at once for a jump, or when it is hidden. A move
 * while it glides takes it on from where it is, over what is left of the
 * glide at least. Bounded by the glide itself, so a frame Chromium never
 * draws (a window it does not paint) holds no command.
 */
const OVERLAY_HTML = `<!doctype html><meta charset=utf-8><style>
html,body{margin:0;height:100%;overflow:hidden;background:transparent;font:600 11px/1.3 system-ui,-apple-system,sans-serif}
#c{position:fixed;left:0;top:0;width:22px;height:22px;transform:translate(-100px,-100px);will-change:transform;pointer-events:none}
#c svg{filter:drop-shadow(0 1px 2px rgb(0 0 0/35%))}
#t{position:absolute;left:16px;top:16px;display:none;padding:1px 5px;border-radius:6px;background:#1f6feb;color:#fff;font-size:10px}
#t.on{display:block;animation:blink 700ms steps(2) infinite}
@keyframes blink{50%{opacity:.55}}
.r{position:fixed;width:28px;height:28px;margin:-14px 0 0 -14px;border-radius:50%;border:2px solid #1f6feb;pointer-events:none;animation:ripple 420ms cubic-bezier(0.16,1,0.3,1) forwards}
@keyframes ripple{from{transform:scale(.3);opacity:.9}to{transform:scale(1.4);opacity:0}}
#b{position:fixed;display:none;border-radius:6px;box-shadow:0 0 0 2px rgb(31 111 235/70%),0 0 0 6px rgb(31 111 235/18%);transition:opacity 140ms cubic-bezier(0.55,0,0.75,0.2);pointer-events:none}
#b span{position:absolute;left:-2px;bottom:calc(100% + 6px);white-space:nowrap;max-width:320px;overflow:hidden;text-overflow:ellipsis;padding:2px 6px;border-radius:6px;background:#1f2937;color:#fff}
#b.below span{bottom:auto;top:calc(100% + 6px)}
#l{position:fixed;inset:0;box-shadow:inset 0 0 0 2px rgb(31 111 235/55%);opacity:0;pointer-events:none}
#l.on{animation:look 700ms cubic-bezier(0.16,1,0.3,1)}
@keyframes look{0%{opacity:0}25%{opacity:1}100%{opacity:0}}
@media (prefers-reduced-motion:reduce){.r{animation:none;opacity:.6}#t.on{animation:none}#l.on{animation:none;opacity:.7}}
</style><div id=l></div><div id=b><span></span></div><div id=c><svg width=22 height=22 viewBox="0 0 22 22"><path d="M3 2l14 8.2-6.3 1.4L7.4 18z" fill="#1d4ed8" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg><div id=t>typing</div></div>
<script>
let presses=-1,looks=-1,until=0,bound=0,waiting=[];const motion=matchMedia("(prefers-reduced-motion: reduce)");
const arrived=()=>{clearTimeout(bound);until=0;const w=waiting;waiting=[];for(const r of w)r();};
document.getElementById("c").addEventListener("transitionend",(e)=>{if(e.propertyName==="transform"&&performance.now()>=until-20)arrived();});
window.draw=(s,glide)=>{const c=document.getElementById("c"),b=document.getElementById("b"),t=document.getElementById("t"),l=document.getElementById("l");
const reduce=motion.matches;
document.body.style.visibility=s.shown?"visible":"hidden";
if(s.cursor){const to="translate("+(s.cursor.x-3)+"px,"+(s.cursor.y-2)+"px)";
if(to!==c.style.transform){const left=Math.max(0,until-performance.now());const ms=!s.shown||reduce?0:Math.max(glide,left);
c.style.transition=ms>0?"transform "+ms+"ms cubic-bezier(0.2,0,0,1)":"none";c.style.transform=to;
if(ms>0){until=performance.now()+ms;clearTimeout(bound);bound=setTimeout(arrived,ms+50);}else arrived();}}
if(!s.shown)arrived();
t.className=s.typing?"on":"";
if(s.box){b.style.display="block";b.style.left=(s.box.x-3)+"px";b.style.top=(s.box.y-3)+"px";b.style.width=(s.box.width+6)+"px";b.style.height=(s.box.height+6)+"px";b.className=s.box.y<28?"below":"";b.firstChild.textContent=s.box.label;b.firstChild.style.display=s.box.label?"block":"none";}else b.style.display="none";
if(presses>=0&&s.presses>presses&&s.cursor){const r=document.createElement("div");r.className="r";r.style.left=s.cursor.x+"px";r.style.top=s.cursor.y+"px";document.body.appendChild(r);setTimeout(()=>r.remove(),reduce?300:450);}
presses=s.presses;
if(looks>=0&&s.looks>looks){l.className="";void l.offsetWidth;l.className="on";if(reduce)setTimeout(()=>l.className="",500);}
looks=s.looks;
return until===0?undefined:new Promise((r)=>waiting.push(r));};
</script>`;
