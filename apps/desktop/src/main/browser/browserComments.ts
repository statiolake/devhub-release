/**
 * The person's comments on elements of a page in DevHub's browser
 * (`docs/browser.md`, "Comments on a page"): pick an element, say what is
 * wrong with it, send the lot to the Workspace's Agent as one message.
 *
 * - **Picking** is Chromium's own element picker (`Overlay.setInspectMode`):
 *   the hover highlight is drawn by the compositor, a click is told to
 *   DevHub (`Overlay.inspectNodeRequested`) and never reaches the page.
 *   Nothing is put in the page's document or its JavaScript.
 * - **Naming and finding** an element run in an isolated world of DevHub's
 *   own (`DEVHUB_WORLD`, `elementIdentity.ts`): the page shares its DOM with
 *   that world and nothing else, and Agents are kept out of it (`worlds.ts`).
 * - **Pins** are drawn over the page by a window of DevHub's
 *   (`commentPins.ts`), where each element is now: measured again every
 *   `TICK_MS` while the Workspace has comments on the page in front. One the
 *   page no longer has is **detached**: still listed, still sent, said so.
 * - **For an extension** (`browser.pickElement`, `pickFor`): the same
 *   picker, one pick, and the element's `PickedElement` answered to the
 *   extension instead of a comment added: nothing listed, no pin, no
 *   picture. Ended any other way (Esc, Done, the drawer's own picking, the
 *   tab in front changing), it answers nothing.
 * - **Kept**: in memory, and the full session's in `browser.json`
 *   (`comments.ts`, at most `MAX_COMMENTS` a Workspace); a Workspace closed
 *   drops its own. Sent comments leave the list; when a delivery fails they
 *   come back to it, said.
 */

import { containerWords } from "../../model/browserContainer.js";
import { randomUUID } from "node:crypto";
import {
	mkdirSync,
	readdirSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { BrowserCommentsWire } from "../../ipc/contract.js";
import { toPane } from "./agentCursor.js";
import {
	addRefusal,
	commentsMessage,
	commentWords,
	onPage,
	type BrowserComment,
	type PickedElement,
} from "./comments.js";
import type { DrawnPin } from "../../ipc/contract.js";
import {
	DEVHUB_WORLD,
	IDENTIFY_SOURCE,
	LOCATE_SOURCE,
	type ElementIdentity,
	type Located,
} from "./elementIdentity.js";
import type { BrowserTab } from "./types.js";
import { FULL_SESSION, type WorkspaceBrowserImpl } from "./workspaceBrowser.js";

/** How often the commented elements of the page in front are measured again. */
export const TICK_MS = 300;
/** The largest picture of an element, in CSS pixels; a larger element is scaled down. */
const PICTURE_MAX = { width: 1200, height: 900 };
/** The pictures one message carries at most, in bytes (an Agent's message has a limit). */
const PICTURES_TOTAL = 20 * 1024 * 1024;
/** A sent picture is kept this long for an Agent that reads it by its path (a terminal's). */
const SENT_KEPT_MS = 24 * 60 * 60 * 1000;

/** Chromium's highlight of the element under the pointer while picking: amber, as the pins. */
const HIGHLIGHT = {
	showInfo: true,
	showStyles: false,
	showExtensionLines: false,
	contentColor: { r: 217, g: 119, b: 6, a: 0.16 },
	paddingColor: { r: 217, g: 119, b: 6, a: 0.08 },
	borderColor: { r: 217, g: 119, b: 6, a: 0.9 },
	marginColor: { r: 217, g: 119, b: 6, a: 0.05 },
};

export interface CommentsPorts {
	/** Where the elements' pictures are written. */
	readonly folder: string;
	/** A Workspace's browser, made if it is not yet. */
	browser(workspaceId: string): WorkspaceBrowserImpl;
	/** A Workspace's browser, only if it is made. */
	existing(workspaceId: string): WorkspaceBrowserImpl | undefined;
	/** Tell the Workspace's page host what it draws. */
	publish(workspaceId: string): void;
	/** Show the Workspace's page host on ブラウザ, the keys in its chrome. */
	showChrome(workspaceId: string): void;
	/** The Agent comments go to: the one last selected in the Workspace, else its only one. */
	target(
		workspaceId: string,
	): { readonly agentId: string; readonly name: string } | undefined;
	/**
	 * Queue the message for the Agent, its pictures with it (origin
	 * `browser-comments`); `done` is told once whether it was delivered.
	 * Throws when it cannot be queued at all.
	 */
	deliver(
		agentId: string,
		text: string,
		pictures: readonly string[],
		done: (delivered: boolean) => void,
	): void;
	/** Every Workspace's comments changed: keep what is kept. */
	save(all: ReadonlyMap<string, readonly BrowserComment[]>): void;
}

/** An extension waiting on one pick (`pickFor`): answered once, however picking ends. */
interface ExtensionPick {
	/** The extension's name, said in the drawer while picking. */
	readonly title: string;
	readonly resolve: (picked: PickedElement | undefined) => void;
	readonly reject: (error: Error) => void;
}

interface Picking {
	readonly tab: BrowserTab;
	readonly stop: () => void;
	/** Picking for an extension's one element, not for the drawer's comments. */
	readonly forExtension?: ExtensionPick;
	/**
	 * Chromium's picker is on: only then does the drawer say it is picking,
	 * since a press before then is the page's own.
	 */
	armed: boolean;
}

export class BrowserComments {
	private readonly ports: CommentsPorts;
	private readonly lists = new Map<string, BrowserComment[]>();
	private readonly picking = new Map<string, Picking>();
	private readonly detached = new Map<string, Set<string>>();
	private readonly notes = new Map<
		string,
		{ readonly tone: "done" | "error"; readonly text: string }
	>();
	/** DevHub's world in each tab's current document, by the tab. */
	private readonly worlds = new WeakMap<BrowserTab, number>();
	private readonly busy = new Set<string>();
	private timer: ReturnType<typeof setInterval> | undefined;

	constructor(
		ports: CommentsPorts,
		kept: Readonly<Record<string, readonly BrowserComment[]>> = {},
	) {
		this.ports = ports;
		for (const [workspaceId, list] of Object.entries(kept))
			this.lists.set(workspaceId, [...list]);
		this.sweep();
		this.ensureTimer();
	}

	/** A Workspace's comments, in the list's order. */
	list(workspaceId: string): readonly BrowserComment[] {
		return this.lists.get(workspaceId) ?? [];
	}

	isPicking(workspaceId: string): boolean {
		return this.picking.has(workspaceId);
	}

	/** What the drawer draws, or nothing when there is nothing to say. */
	wire(workspaceId: string): BrowserCommentsWire | undefined {
		const list = this.list(workspaceId);
		const note = this.notes.get(workspaceId);
		const armed = this.picking.get(workspaceId);
		const picking = armed?.armed === true;
		if (list.length === 0 && !picking && note === undefined) return undefined;
		const front = this.ports.existing(workspaceId)?.activeTab();
		const url =
			front === undefined || front.contents.isDestroyed()
				? ""
				: front.contents.getURL();
		const detached = this.detached.get(workspaceId);
		const target = this.ports.target(workspaceId);
		const forExtension = picking ? armed?.forExtension : undefined;
		return {
			picking,
			...(forExtension === undefined ? {} : { for: forExtension.title }),
			items: list.map((one, index) => ({
				id: one.id,
				n: index + 1,
				url: one.url,
				title: one.title,
				tag: one.tag,
				text: one.text,
				selector: one.selector,
				comment: one.comment,
				where: !onPage(one, url)
					? "elsewhere"
					: detached?.has(one.id) === true
						? "detached"
						: "here",
			})),
			...(target === undefined ? {} : { to: target.name }),
			...(note === undefined ? {} : { note }),
		};
	}

	// ------------------------------------------------------------- picking

	/**
	 * Pick mode on: the tab in front's elements are highlighted under the
	 * pointer, and a click adds a comment on one — again and again, until
	 * Esc, the button, or the tab in front changing. Refused, said, where
	 * there is no web page to pick in.
	 */
	async startPicking(workspaceId: string): Promise<void> {
		await this.begin(workspaceId, undefined);
	}

	/**
	 * One element picked for the extension named `title`
	 * (`browser.pickElement`): the drawer's picker on the tab in front, the
	 * drawer saying for whom, and the first click answered as the element's
	 * `PickedElement` — not added to the drawer, no picture taken. Answers
	 * `undefined` when picking ends otherwise (Esc, Done, the drawer's own
	 * picking, another extension's, the tab in front changing). Refused, with
	 * the reason, where there is no web page in front, and in a secret
	 * container's tab, nothing of which leaves DevHub.
	 */
	pickFor(
		workspaceId: string,
		title: string,
	): Promise<PickedElement | undefined> {
		return new Promise((resolve, reject) => {
			this.begin(workspaceId, { title, resolve, reject }).catch(reject);
		});
	}

	private async begin(
		workspaceId: string,
		forExtension: ExtensionPick | undefined,
	): Promise<void> {
		const browser = this.ports.browser(workspaceId);
		const tab = browser.pageShown();
		const url =
			tab === undefined || tab.contents.isDestroyed()
				? ""
				: tab.contents.getURL();
		if (tab === undefined || !/^https?:\/\//iu.test(url))
			throw new Error(
				"There is no web page in front to comment on: open one in this workspace's browser first.",
			);
		// Its first page still loading: no debugger may attach yet
		// (`WorkspaceBrowserImpl.handedOut`).
		if (!browser.handedOut(tab))
			throw new Error(
				"前面のページはまだ読み込み中です。ページが出てから要素を選んでください。",
			);
		if (forExtension === undefined) {
			const refused = addRefusal(this.list(workspaceId).length);
			if (refused !== undefined) throw new Error(refused);
		} else if (tab.container !== FULL_SESSION) {
			throw new Error(
				`前面のページは ${containerWords(tab)} にあるため、${forExtension.title} には何も渡しません。要素を選ぶには、コンテナの外で開いてください。`,
			);
		}
		this.stopPicking(workspaceId);
		if (forExtension === undefined) this.notes.delete(workspaceId);
		const stopListening = tab.mux.listen((method, params, sessionId) => {
			if (sessionId !== undefined) return;
			if (this.picking.get(workspaceId)?.tab !== tab) return;
			if (method === "Overlay.inspectNodeRequested") {
				const id = params["backendNodeId"];
				if (typeof id !== "number") return;
				if (forExtension === undefined) void this.picked(workspaceId, tab, id);
				else void this.pickedFor(workspaceId, tab, id, forExtension);
			} else if (method === "Overlay.inspectModeCanceled") {
				this.stopPicking(workspaceId);
			}
		});
		const picking: Picking = {
			tab,
			stop: () => {
				stopListening();
				void disarm(tab);
			},
			...(forExtension === undefined ? {} : { forExtension }),
			armed: false,
		};
		this.picking.set(workspaceId, picking);
		try {
			await tab.mux.devhub("DOM.enable");
			await tab.mux.devhub("Overlay.enable");
			await this.arm(tab);
		} catch (error: unknown) {
			// Off without answering an extension: the refusal below is its answer.
			this.end(workspaceId);
			throw new Error(
				`Could not start picking an element on this page: ${message(error)}`,
			);
		}
		// Stopped, or picking again, while it was armed: that one says.
		if (this.picking.get(workspaceId) !== picking) return;
		picking.armed = true;
		this.ports.showChrome(workspaceId);
		this.published(workspaceId);
	}

	/**
	 * Pick mode off; an extension waiting on a pick is answered `undefined`.
	 * Answers whether it was on.
	 */
	stopPicking(workspaceId: string): boolean {
		const picking = this.end(workspaceId);
		picking?.forExtension?.resolve(undefined);
		return picking !== undefined;
	}

	/** Pick mode off, answering no one: what was picking, if anything. */
	private end(workspaceId: string): Picking | undefined {
		const picking = this.picking.get(workspaceId);
		if (picking === undefined) return undefined;
		this.picking.delete(workspaceId);
		picking.stop();
		this.published(workspaceId);
		return picking;
	}

	private async arm(tab: BrowserTab): Promise<void> {
		await tab.mux.devhub("Overlay.setInspectMode", {
			mode: "searchForNode",
			highlightConfig: HIGHLIGHT,
		});
	}

	/** The person clicked an element while picking: a comment on it, its words to come. */
	private async picked(
		workspaceId: string,
		tab: BrowserTab,
		backendNodeId: number,
	): Promise<void> {
		try {
			// Not highlighted in its own picture.
			await tab.mux
				.devhub("Overlay.setInspectMode", { mode: "none" })
				.catch(() => undefined);
			const refused = addRefusal(this.list(workspaceId).length);
			if (refused !== undefined) throw new Error(refused);
			const identity = await this.identify(tab, backendNodeId);
			const id = randomUUID();
			const screenshot = await this.picture(tab, identity, id).catch(
				() => undefined,
			);
			const comment: BrowserComment = {
				id,
				url: tab.contents.getURL(),
				title: tab.contents.getTitle(),
				selector: identity.selector,
				xpath: identity.xpath,
				tag: identity.tag,
				text: identity.text,
				box: identity.box,
				comment: "",
				...(screenshot === undefined ? {} : { screenshot }),
				...(tab.container === FULL_SESSION ? {} : { secret: true }),
				at: Date.now(),
			};
			// Armed again before the comment shows: once it is listed, the
			// next click is a pick, not lost in between.
			await this.rearm(workspaceId, tab, this.list(workspaceId).length + 1);
			this.lists.set(workspaceId, [...this.list(workspaceId), comment]);
			this.notes.delete(workspaceId);
			this.saved();
			this.ensureTimer();
			// Its words are written in the drawer: the keys go there.
			this.ports.showChrome(workspaceId);
		} catch (error: unknown) {
			this.notes.set(workspaceId, {
				tone: "error",
				text: `Could not comment on that element: ${message(error)}`,
			});
			await this.rearm(workspaceId, tab, this.list(workspaceId).length);
		} finally {
			this.published(workspaceId);
		}
	}

	/**
	 * The person clicked an element while picking for an extension: picking
	 * ends at once (a second click is the page's), and the element, named in
	 * DevHub's world, is the extension's answer. One that cannot be named is
	 * the extension's refusal, with the reason.
	 */
	private async pickedFor(
		workspaceId: string,
		tab: BrowserTab,
		backendNodeId: number,
		forExtension: ExtensionPick,
	): Promise<void> {
		if (this.picking.get(workspaceId)?.forExtension !== forExtension) return;
		this.end(workspaceId);
		try {
			const identity = await this.identify(tab, backendNodeId);
			forExtension.resolve({
				url: tab.contents.getURL(),
				title: tab.contents.getTitle(),
				selector: identity.selector,
				xpath: identity.xpath,
				tag: identity.tag,
				text: identity.text,
				box: identity.box,
			});
		} catch (error: unknown) {
			forExtension.reject(
				new Error(`Could not name that element: ${message(error)}`),
			);
		}
	}

	/** Picking on after a pick, unless it was stopped or the list is full. */
	private async rearm(
		workspaceId: string,
		tab: BrowserTab,
		count: number,
	): Promise<void> {
		if (this.picking.get(workspaceId)?.tab !== tab) return;
		if (addRefusal(count) !== undefined) {
			this.stopPicking(workspaceId);
			return;
		}
		await this.arm(tab).catch(() => this.stopPicking(workspaceId));
		// Stopped while it was armed again: off, as the person said.
		if (this.picking.get(workspaceId)?.tab !== tab) await disarm(tab);
	}

	/** DevHub's world in the tab's document, made once per document. */
	private async world(tab: BrowserTab, fresh = false): Promise<number> {
		const known = this.worlds.get(tab);
		if (known !== undefined && !fresh) return known;
		const { frameTree } = (await tab.mux.devhub("Page.getFrameTree")) as {
			frameTree: { frame: { id: string } };
		};
		const { executionContextId } = (await tab.mux.devhub(
			"Page.createIsolatedWorld",
			{ frameId: frameTree.frame.id, worldName: DEVHUB_WORLD },
		)) as { executionContextId: number };
		this.worlds.set(tab, executionContextId);
		return executionContextId;
	}

	/** Run `run` in DevHub's world, made again once when the document it was in has gone. */
	private async inWorld<T>(
		tab: BrowserTab,
		run: (context: number) => Promise<T>,
	): Promise<T> {
		try {
			return await run(await this.world(tab));
		} catch {
			return run(await this.world(tab, true));
		}
	}

	private async identify(
		tab: BrowserTab,
		backendNodeId: number,
	): Promise<ElementIdentity> {
		return this.inWorld(tab, async (executionContextId) => {
			const { object } = (await tab.mux.devhub("DOM.resolveNode", {
				backendNodeId,
				executionContextId,
			})) as { object: { objectId?: string } };
			if (object.objectId === undefined)
				throw new Error("the element could not be reached");
			try {
				const answer = (await tab.mux.devhub("Runtime.callFunctionOn", {
					objectId: object.objectId,
					functionDeclaration: IDENTIFY_SOURCE,
					returnByValue: true,
				})) as {
					result: { value?: ElementIdentity };
					exceptionDetails?: { text?: string };
				};
				if (answer.exceptionDetails !== undefined || !answer.result.value)
					throw new Error(
						answer.exceptionDetails?.text ?? "the element could not be named",
					);
				return answer.result.value;
			} finally {
				void tab.mux
					.devhub("Runtime.releaseObject", { objectId: object.objectId })
					.catch(() => undefined);
			}
		});
	}

	/** The element as it looks, cut out of the page with a margin: a JPEG of DevHub's. */
	private async picture(
		tab: BrowserTab,
		identity: ElementIdentity,
		id: string,
	): Promise<string | undefined> {
		const pad = 8;
		const { box, scroll } = identity;
		const x = Math.max(0, box.x - pad);
		const y = Math.max(0, box.y - pad);
		const width = Math.min(box.x + box.width + pad, 10_000) - x;
		const height = Math.min(box.y + box.height + pad, 10_000) - y;
		if (width < 1 || height < 1) return undefined;
		const scale = Math.min(
			1,
			PICTURE_MAX.width / width,
			PICTURE_MAX.height / height,
		);
		const { data } = (await tab.mux.devhub("Page.captureScreenshot", {
			format: "jpeg",
			quality: 85,
			clip: { x: x + scroll.x, y: y + scroll.y, width, height, scale },
		})) as { data: string };
		mkdirSync(this.ports.folder, { recursive: true });
		const path = join(this.ports.folder, `${id}.jpg`);
		writeFileSync(path, Buffer.from(data, "base64"));
		return path;
	}

	// ------------------------------------------------------------- the list

	/** The person's words on one comment. */
	edit(workspaceId: string, id: string, text: string): void {
		const list = this.list(workspaceId);
		if (!list.some((one) => one.id === id)) return;
		this.lists.set(
			workspaceId,
			list.map((one) =>
				one.id === id ? { ...one, comment: commentWords(text) } : one,
			),
		);
		this.saved();
		this.published(workspaceId);
	}

	/** One comment taken off the list, its picture with it. */
	remove(workspaceId: string, id: string): void {
		const list = this.list(workspaceId);
		const gone = list.find((one) => one.id === id);
		if (gone === undefined) return;
		this.lists.set(
			workspaceId,
			list.filter((one) => one !== gone),
		);
		removePicture(gone);
		this.notes.delete(workspaceId);
		this.saved();
		this.published(workspaceId);
	}

	/**
	 * Send every comment of the Workspace to its Agent, as one message with
	 * the elements' pictures: they leave the list now, and come back to it,
	 * said, if the delivery fails. Answers whom it went to.
	 */
	send(
		workspaceId: string,
		texts: readonly { readonly id: string; readonly text: string }[],
	): string {
		for (const { id, text } of texts) {
			if (typeof id === "string" && typeof text === "string")
				this.edit(workspaceId, id, text);
		}
		const list = this.list(workspaceId);
		if (list.length === 0) throw new Error("There are no comments to send.");
		const target = this.ports.target(workspaceId);
		if (target === undefined)
			throw new Error(
				"This workspace has no Agent to send the comments to: start or open one first.",
			);
		let total = 0;
		const sent = list.map((one): BrowserComment => {
			if (one.screenshot === undefined) return one;
			let size = 0;
			try {
				size = statSync(one.screenshot).size;
			} catch {
				size = Number.POSITIVE_INFINITY;
			}
			if (total + size > PICTURES_TOTAL) {
				const { screenshot: _dropped, ...rest } = one;
				return rest;
			}
			total += size;
			return one;
		});
		const text = commentsMessage(
			sent,
			this.detached.get(workspaceId) ?? new Set(),
		);
		const pictures = sent.flatMap((one) =>
			one.screenshot === undefined ? [] : [one.screenshot],
		);
		this.ports.deliver(target.agentId, text, pictures, (delivered) => {
			if (delivered) {
				this.notes.set(workspaceId, {
					tone: "done",
					text: `${countWords(list.length)} delivered to ${target.name}.`,
				});
			} else {
				// Never lost: back on the list, before anything added since.
				this.lists.set(workspaceId, [...list, ...this.list(workspaceId)]);
				this.saved();
				this.ensureTimer();
				this.notes.set(workspaceId, {
					tone: "error",
					text: `${countWords(list.length)} could not be delivered to ${target.name} (it ended, or the message was cancelled): they are back in the list.`,
				});
			}
			this.published(workspaceId);
		});
		this.stopPicking(workspaceId);
		this.sweep();
		this.lists.set(workspaceId, []);
		this.detached.delete(workspaceId);
		this.notes.set(workspaceId, {
			tone: "done",
			text: `${countWords(list.length)} sent to ${target.name}: it reads them at its next prompt.`,
		});
		this.saved();
		this.published(workspaceId);
		return target.name;
	}

	/** Esc over the page or the drawer: pick mode off, if it was on. */
	escape(workspaceId: string): boolean {
		return this.stopPicking(workspaceId);
	}

	/**
	 * The browser changed (a tab, a navigation): pick mode ends when the tab
	 * it picks in is no longer in front, or no longer shows a page.
	 */
	changed(workspaceId: string): void {
		const picking = this.picking.get(workspaceId);
		if (picking === undefined) return;
		const front = this.ports.existing(workspaceId)?.pageShown();
		if (front !== picking.tab || picking.tab.contents.isDestroyed())
			this.stopPicking(workspaceId);
	}

	/** A Workspace closed: its comments and their pictures go with it. */
	forget(workspaceId: string): void {
		this.stopPicking(workspaceId);
		for (const one of this.list(workspaceId)) removePicture(one);
		const had = this.lists.delete(workspaceId);
		this.detached.delete(workspaceId);
		this.notes.delete(workspaceId);
		if (had) this.saved();
	}

	dispose(): void {
		for (const workspaceId of [...this.picking.keys()])
			this.stopPicking(workspaceId);
		if (this.timer !== undefined) clearInterval(this.timer);
		this.timer = undefined;
	}

	private saved(): void {
		this.ports.save(this.lists);
	}

	/**
	 * Something of a Workspace's comments changed: what is drawn over its
	 * page is worked out again from the list as it is now (`commentPins.ts`),
	 * and the drawer is told.
	 */
	private published(workspaceId: string): void {
		this.ports.existing(workspaceId)?.pins.list(this.list(workspaceId));
		this.ports.publish(workspaceId);
	}

	// ------------------------------------------------------------- the pins

	private ensureTimer(): void {
		if (this.timer !== undefined) return;
		if (![...this.lists.values()].some((list) => list.length > 0)) return;
		this.timer = setInterval(() => this.tick(), TICK_MS);
		this.timer.unref?.();
	}

	/** Measure again where each commented element of the page in front is. */
	tick(): void {
		let any = false;
		for (const [workspaceId, list] of this.lists) {
			if (list.length === 0) continue;
			any = true;
			if (this.busy.has(workspaceId)) continue;
			const browser = this.ports.existing(workspaceId);
			if (browser === undefined) continue;
			this.busy.add(workspaceId);
			void this.locate(workspaceId, browser).finally(() =>
				this.busy.delete(workspaceId),
			);
		}
		if (!any && this.timer !== undefined) {
			clearInterval(this.timer);
			this.timer = undefined;
		}
	}

	/** One measurement of a Workspace's page in front: its pins drawn, its detached ones said. */
	async locate(
		workspaceId: string,
		browser: WorkspaceBrowserImpl,
	): Promise<void> {
		const list = this.list(workspaceId);
		// The pins are of the list as it is (a browser made after the list
		// was read from disk is told here).
		browser.pins.list(list);
		const tab = browser.pageShown();
		if (tab === undefined || tab.contents.isDestroyed()) return;
		const url = tab.contents.getURL();
		const here = list
			.map((one) => ({ one }))
			.filter(({ one }) => onPage(one, url));
		if (here.length === 0) return;
		// Not while the document is still coming: every element would read as gone.
		if (tab.contents.isLoading()) return;
		let found: readonly Located[];
		try {
			found = await this.inWorld(tab, async (executionContextId) => {
				const answer = (await tab.mux.devhub("Runtime.callFunctionOn", {
					executionContextId,
					functionDeclaration: LOCATE_SOURCE,
					arguments: [
						{ value: here.map(({ one }) => [one.selector, one.xpath]) },
					],
					returnByValue: true,
				})) as { result: { value?: Located[] } };
				return answer.result.value ?? [];
			});
		} catch {
			return;
		}
		if (tab !== browser.pageShown() || tab.contents.getURL() !== url) return;
		const zoom = tab.zoom ?? 1;
		const rects = new Map<string, DrawnPin["rect"]>();
		const gone = new Set(
			[...(this.detached.get(workspaceId) ?? [])].filter(
				(id) => !here.some(({ one }) => one.id === id),
			),
		);
		here.forEach(({ one }, index) => {
			const box = found[index];
			if (box === null || box === undefined) {
				gone.add(one.id);
				return;
			}
			rects.set(
				one.id,
				toPane(
					[
						box.x,
						box.y,
						box.x + box.width,
						box.y,
						box.x + box.width,
						box.y + box.height,
						box.x,
						box.y + box.height,
					],
					zoom,
				),
			);
		});
		browser.pins.measure(tab, url, rects);
		const before = this.detached.get(workspaceId) ?? new Set<string>();
		if (before.size !== gone.size || [...gone].some((id) => !before.has(id))) {
			this.detached.set(workspaceId, gone);
			this.published(workspaceId);
		}
	}

	/** Pictures of comments that are no longer anywhere, past their day for a reader by path. */
	private sweep(): void {
		let names: string[];
		try {
			names = readdirSync(this.ports.folder);
		} catch {
			return;
		}
		const held = new Set(
			[...this.lists.values()].flatMap((list) =>
				list.flatMap((one) =>
					one.screenshot === undefined ? [] : [one.screenshot],
				),
			),
		);
		for (const name of names) {
			const path = join(this.ports.folder, name);
			if (held.has(path)) continue;
			try {
				if (Date.now() - statSync(path).mtimeMs > SENT_KEPT_MS)
					rmSync(path, { force: true });
			} catch {
				// Gone already.
			}
		}
	}
}

/**
 * Chromium's picker off. `Overlay.disable` as well: with the mode `none`
 * alone the page heard no click any more (measured on this Electron).
 */
async function disarm(tab: BrowserTab): Promise<void> {
	if (tab.contents.isDestroyed()) return;
	await tab.mux
		.devhub("Overlay.setInspectMode", { mode: "none" })
		.catch(() => undefined);
	await tab.mux.devhub("Overlay.disable").catch(() => undefined);
}

function removePicture(comment: BrowserComment): void {
	if (comment.screenshot !== undefined)
		rmSync(comment.screenshot, { force: true });
}

function countWords(count: number): string {
	return count === 1 ? "1 comment" : `${String(count)} comments`;
}

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
