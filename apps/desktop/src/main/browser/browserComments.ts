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
 *   own (`devhubWorlds.ts`, `elementIdentity.ts`): the page shares its DOM with
 *   that world and nothing else, and Agents are kept out of it (`worlds.ts`).
 *   One in an iframe is named and found in the iframe (`elementFinder.ts`),
 *   and drawn over where the page has it. An iframe of another site, or a
 *   sandboxed one, is out of the debugger's reach: a press into one while
 *   picking is told to no one but that page, and the drawer says so
 *   (`pressed`).
 * - **Pins** are drawn over the page by a window of DevHub's
 *   (`commentPins.ts`), where each element is now: measured again every
 *   `TICK_MS` while the Workspace has comments on the page in front. One
 *   whose element has no place there now is still listed and still sent, and
 *   what became of it is said (`Unpinned`): the page no longer has it, it is
 *   not drawn, or its iframe went out of reach.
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

import { siteHost } from "../../model/browserAddress.js";
import type { BrowserAgentsPorts } from "./browserAgents.js";
import { type LayoutRect, wholeOf } from "../../model/geometry.js";
import { later } from "../../model/later.js";
import type { AgentId, WorkspaceId } from "../../model/ids.js";
import type { DrawnPin } from "../../model/pinMark.js";
import { isWebUrl } from "../../model/outsideLinks.js";
import type { PickedElement } from "../../../../../packages/extension-api/devhub.js";
import { type NamingFile, unnamedAside } from "../storage/namedFiles.js";
import { containerWords, keeps } from "../../model/browserContainer.js";
import { randomUUID } from "node:crypto";
import {
	mkdirSync,
	readdirSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import {
	CHOOSE_COMMENTS_TO,
	NO_COMMENTS_TO,
	type BrowserCommentsWire,
} from "../../ipc/pageHost.js";
import { failureText } from "../../model/failure.js";
import { toPane } from "./agentCursor.js";
import {
	isPictureName,
	pictureName,
	addRefusal,
	commentsMessage,
	leftOutWords,
	type PictureLeftOut,
	onPage,
	type BrowserComment,
	type Unpinned,
} from "./comments.js";
import { handOf } from "./devhubWorlds.js";
import {
	NOT_HIDDEN_IN_PICTURES,
	SECRET_IN_SIGHT,
	screenshotRefusal,
} from "./loginFill.js";
import { handedOut } from "../secrets/handedOut.js";
import type { RunPictures } from "./runPictures.js";
import {
	findElements,
	focusedUnreachable,
	nameElement,
	type FoundElement,
	type NamedElement,
	type UnreachableFrame,
} from "./elementFinder.js";
import { inDocument, shared, UNSEEN_FRAME, viewportOf } from "./pagePoint.js";
import { pageInFront, type BrowserTab, zoomOf } from "./types.js";
import type { WorkspaceBrowserImpl } from "./workspaceBrowser.js";
import { Refusal } from "../../model/refusal.js";
import { DAY_MS } from "../../model/clock.js";
import type { BrowserHostPorts } from "./browserHost.js";
import { countedWords } from "../../model/amounts.js";
import { picturesNotFitting } from "../../model/messagePictures.js";
import { sameMap } from "../../model/sameMap.js";

/** How often the commented elements of the page in front are measured again. */
export const TICK_MS = 300;
/** The largest picture of an element, in CSS pixels; a larger element is scaled down. */
const PICTURE_MAX = { width: 1200, height: 900 };
/** A sent picture is kept this long for an Agent that reads it by its path (a terminal's). */
const SENT_KEPT_MS = DAY_MS;

/** The pins' colour (`--over-page-pin`), in the numbers Chromium takes. */
export const PIN_COLOUR = { r: 217, g: 119, b: 6 };

/** Chromium's highlight of the element under the pointer while picking. */
const HIGHLIGHT = {
	showInfo: true,
	showStyles: false,
	showExtensionLines: false,
	contentColor: { ...PIN_COLOUR, a: 0.16 },
	paddingColor: { ...PIN_COLOUR, a: 0.08 },
	borderColor: { ...PIN_COLOUR, a: 0.9 },
	marginColor: { ...PIN_COLOUR, a: 0.05 },
};

/** The Agent a page's comments go to. */
export interface CommentTarget {
	readonly agentId: AgentId;
	readonly name: string;
}

export interface CommentsPorts
	extends Pick<BrowserAgentsPorts, "browser" | "existing" | "publish"> {
	/** Where the elements' pictures are written, of pages that are kept (`keeps`). */
	readonly folder: string;
	/** And of the others. */
	readonly runPictures: RunPictures;
	/** Show the Workspace's page host on ブラウザ, the keys in its chrome. */
	showChrome(workspaceId: WorkspaceId): void;
	/** The Agent comments go to: the one beside the Workspace's pages (`AppModel.agentBeside`). */
	readonly target: BrowserHostPorts["commentTarget"];
	/**
	 * Queue the message for the Agent, its pictures with it (origin
	 * `browser-comments`); `done` is told once whether it was delivered.
	 * Throws when it cannot be queued at all.
	 */
	readonly deliver: BrowserHostPorts["deliverComments"];
	/** Every Workspace's comments changed: keep what is kept. */
	save(all: ReadonlyMap<WorkspaceId, readonly BrowserComment[]>): void;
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
	/** How many elements Chromium's picker has told. */
	told: number;
	/** The last press picked nothing: why, for the drawer, until one picks. */
	missed?: string;
}

export class BrowserComments {
	private readonly ports: CommentsPorts;
	private readonly lists = new Map<WorkspaceId, BrowserComment[]>();
	private readonly picking = new Map<WorkspaceId, Picking>();
	/** What became of the comments with no pin on the page in front, by comment id. */
	private readonly unpinned = new Map<
		WorkspaceId,
		ReadonlyMap<string, Unpinned>
	>();
	private readonly notes = new Map<
		WorkspaceId,
		NonNullable<BrowserCommentsWire["note"]>
	>();
	/** The page each Workspace's comments last went from: what is said of them there goes with it. */
	private readonly sentFrom = new Map<WorkspaceId, BrowserTab | undefined>();
	private readonly busy = new Set<WorkspaceId>();
	/** Whom each drawer was last told its comments go to (`wire`). */
	private readonly saidTo = new Map<WorkspaceId, string | undefined>();
	private timer: ReturnType<typeof setInterval> | undefined;

	constructor(
		ports: CommentsPorts,
		kept: ReadonlyMap<WorkspaceId, readonly BrowserComment[]> = new Map(),
		/** How the file that names the pictures read. */
		private readonly named: NamingFile = "whole",
	) {
		this.ports = ports;
		for (const [workspaceId, list] of kept)
			this.lists.set(workspaceId, [...list]);
		if (named === "unread")
			unnamedAside(
				ports.folder,
				new Set([...this.pictures()].map((path) => basename(path))),
				isPictureName,
			);
		this.sweep();
		this.ensureTimer();
	}

	/** A Workspace's comments, in the list's order. */
	list(workspaceId: WorkspaceId): readonly BrowserComment[] {
		return this.lists.get(workspaceId) ?? [];
	}

	isPicking(workspaceId: WorkspaceId): boolean {
		return this.picking.has(workspaceId);
	}

	/** Whether picking is on in this very tab. */
	private picksIn(workspaceId: WorkspaceId, tab: BrowserTab): boolean {
		return this.picking.get(workspaceId)?.tab === tab;
	}

	/** What the drawer draws, or nothing when there is nothing to say. */
	wire(workspaceId: WorkspaceId): BrowserCommentsWire | undefined {
		const list = this.list(workspaceId);
		const armed = this.picking.get(workspaceId);
		const note =
			armed?.missed === undefined
				? this.notes.get(workspaceId)
				: ({ tone: "error", text: armed.missed } as const);
		const picking = armed?.armed === true;
		if (list.length === 0 && !picking && note === undefined) return undefined;
		const { url } = pageInFront(this.ports.existing(workspaceId)?.activeTab());
		const unpinned = this.unpinned.get(workspaceId);
		const target = this.ports.target(workspaceId);
		this.saidTo.set(workspaceId, target?.name);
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
				where: onPage(one, url)
					? (unpinned?.get(one.id) ?? "here")
					: "elsewhere",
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
	async startPicking(workspaceId: WorkspaceId): Promise<void> {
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
		workspaceId: WorkspaceId,
		title: string,
	): Promise<PickedElement | undefined> {
		return new Promise((resolve, reject) => {
			this.begin(workspaceId, { title, resolve, reject }).catch(reject);
		});
	}

	private async begin(
		workspaceId: WorkspaceId,
		forExtension: ExtensionPick | undefined,
	): Promise<void> {
		const browser = this.ports.browser(workspaceId);
		const tab = browser.pageShown();
		const { url } = pageInFront(tab);
		if (tab === undefined || !isWebUrl(url))
			throw new Refusal(
				"There is no web page in front to comment on: open one in this workspace's browser first.",
				"コメントを付けるページが前面にありません。先にこのワークスペースのブラウザでページを開いてください。",
			);
		// Its first page still loading: no debugger may attach yet
		// (`WorkspaceBrowserImpl.handedOut`).
		if (!browser.handedOut(tab))
			throw new Refusal(
				"前面のページはまだ読み込み中です。ページが出てから要素を選んでください。",
			);
		if (forExtension === undefined) {
			const refused = addRefusal(this.list(workspaceId).length);
			if (refused !== undefined) throw new Refusal(refused);
		} else if (!keeps(tab.container)) {
			throw new Refusal(
				`前面のページは ${containerWords(tab.container)} にあるため、${forExtension.title} には何も渡しません。要素を選ぶには、コンテナの外で開いてください。`,
			);
		}
		this.stopPicking(workspaceId);
		if (forExtension === undefined) this.notes.delete(workspaceId);
		const stopListening = tab.mux.listen((method, params, sessionId) => {
			if (sessionId !== undefined) return;
			if (!this.picksIn(workspaceId, tab)) return;
			if (method === "Overlay.inspectNodeRequested") {
				const id = params["backendNodeId"];
				if (typeof id !== "number") return;
				picking.told += 1;
				delete picking.missed;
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
			told: 0,
		};
		this.picking.set(workspaceId, picking);
		try {
			await tab.mux.devhub("DOM.enable");
			await tab.mux.devhub("Overlay.enable");
			await this.arm(tab);
		} catch (error: unknown) {
			// Off without answering an extension: the refusal below is its answer.
			this.end(workspaceId);
			throw new Refusal(
				`Could not start picking an element on this page: ${failureText(error)}`,
				"このページで要素を選び始められませんでした。ページを再読み込みしてから、もう一度試してください。",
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
	stopPicking(workspaceId: WorkspaceId): boolean {
		const picking = this.end(workspaceId);
		picking?.forExtension?.resolve(undefined);
		return picking !== undefined;
	}

	/** Pick mode off, answering no one: what was picking, if anything. */
	private end(workspaceId: WorkspaceId): Picking | undefined {
		const picking = this.picking.get(workspaceId);
		if (picking === undefined) return undefined;
		this.picking.delete(workspaceId);
		picking.stop();
		this.published(workspaceId);
		return picking;
	}

	/**
	 * The person pressed in a tab's page, in whichever process draws it there.
	 * While picking, that is an element picked, unless the press went into an
	 * iframe out of the debugger's reach: Chromium's picker is not in it, so
	 * the press was that page's and no pick is told. Said in the drawer, with
	 * what to do instead, once the pick has had its time to come. It is not
	 * held back (`pressing`, `workspaceBrowser.ts`, says why).
	 */
	async pressed(workspaceId: WorkspaceId, tab: BrowserTab): Promise<void> {
		const picking = this.picking.get(workspaceId);
		if (picking?.tab !== tab || !picking.armed) return;
		const { told } = picking;
		await later(TICK_MS);
		const over = () =>
			this.picking.get(workspaceId) !== picking ||
			picking.told !== told ||
			tab.contents.isDestroyed();
		if (over()) return;
		const frame = await focusedUnreachable(handOf(tab.mux));
		if (frame === undefined || over()) return;
		picking.missed = unreachableWords(frame);
		this.published(workspaceId);
	}

	private async arm(tab: BrowserTab): Promise<void> {
		await tab.mux.devhub("Overlay.setInspectMode", {
			mode: "searchForNode",
			highlightConfig: HIGHLIGHT,
		});
	}

	/** The person clicked an element while picking: a comment on it, its words to come. */
	private async picked(
		workspaceId: WorkspaceId,
		tab: BrowserTab,
		backendNodeId: number,
	): Promise<void> {
		try {
			// Not highlighted in its own picture.
			await tab.mux
				.devhub("Overlay.setInspectMode", { mode: "none" })
				.catch(() => undefined);
			const refused = addRefusal(this.list(workspaceId).length);
			if (refused !== undefined) throw new Refusal(refused);
			const element = await nameElement(handOf(tab.mux), backendNodeId);
			const id = randomUUID();
			const hidden = (await screenshotRefusal(tab)) !== undefined;
			const screenshot = hidden
				? undefined
				: await this.picture(tab, element, id).catch(() => undefined);
			const comment: BrowserComment = {
				id,
				...readFrom(tab, element),
				comment: "",
				...(screenshot === undefined ? {} : { screenshot }),
				...(hidden ? { unpictured: true } : {}),
				...(keeps(tab.container) ? {} : { secret: true }),
				at: Date.now(),
			};
			// Armed again before the comment shows: once it is listed, the
			// next click is a pick, not lost in between.
			await this.rearm(workspaceId, tab, this.list(workspaceId).length + 1);
			this.lists.set(workspaceId, [...this.list(workspaceId), comment]);
			this.notes.delete(workspaceId);
			if (hidden)
				this.notes.set(workspaceId, {
					tone: "done",
					text: `${SECRET_IN_SIGHT}、このコメントには画像を付けていません (${NOT_HIDDEN_IN_PICTURES})。`,
				});
			this.saved();
			this.ensureTimer();
			// Its words are written in the drawer: the keys go there.
			this.ports.showChrome(workspaceId);
		} catch (error: unknown) {
			this.notes.set(workspaceId, {
				tone: "error",
				text: `その要素にはコメントできませんでした: ${failureText(error)}`,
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
		workspaceId: WorkspaceId,
		tab: BrowserTab,
		backendNodeId: number,
		forExtension: ExtensionPick,
	): Promise<void> {
		if (this.picking.get(workspaceId)?.forExtension !== forExtension) return;
		this.end(workspaceId);
		try {
			const element = await nameElement(handOf(tab.mux), backendNodeId);
			forExtension.resolve(readFrom(tab, element));
		} catch (error: unknown) {
			forExtension.reject(
				new Refusal(
					`Could not name that element: ${failureText(error)}`,
					"選んだ要素を特定できませんでした。ページを再読み込みしてから、もう一度選んでください。",
				),
			);
		}
	}

	/** Picking on after a pick, unless it was stopped or the list is full. */
	private async rearm(
		workspaceId: WorkspaceId,
		tab: BrowserTab,
		count: number,
	): Promise<void> {
		if (!this.picksIn(workspaceId, tab)) return;
		if (addRefusal(count) !== undefined) {
			this.stopPicking(workspaceId);
			return;
		}
		await this.arm(tab).catch(() => this.stopPicking(workspaceId));
		// Stopped while it was armed again: off, as the person said.
		if (!this.picksIn(workspaceId, tab)) await disarm(tab);
	}

	/**
	 * The element as it looks, cut out of the page with a margin: a JPEG of
	 * DevHub's. What is in sight of it, past the edges of the iframe it is in
	 * and of the page's area being nothing of the element's.
	 */
	private async picture(
		tab: BrowserTab,
		{ shown }: NamedElement,
		id: string,
	): Promise<string | undefined> {
		const pad = 8;
		const viewport = await viewportOf(handOf(tab.mux));
		const seen =
			shown &&
			shared(
				{
					x: shown.x - pad,
					y: shown.y - pad,
					width: shown.width + 2 * pad,
					height: shown.height + 2 * pad,
				},
				wholeOf(viewport),
			);
		if (seen === undefined || seen.width < 1 || seen.height < 1)
			return undefined;
		const { width, height } = seen;
		const scale = Math.min(
			1,
			PICTURE_MAX.width / width,
			PICTURE_MAX.height / height,
		);
		const { data } = (await tab.mux.devhub("Page.captureScreenshot", {
			format: "jpeg",
			quality: 85,
			clip: { ...inDocument(viewport, seen), width, height, scale },
		})) as { data: string };
		// The page may have shown a secret meanwhile, or gone.
		const refused = await screenshotRefusal(tab);
		if (refused !== undefined || tab.contents.isDestroyed()) return undefined;
		const bytes = Buffer.from(data, "base64");
		if (!keeps(tab.container))
			return this.ports.runPictures.write(
				pictureName(id),
				bytes,
				tab.container,
			);
		mkdirSync(this.ports.folder, { recursive: true });
		const path = join(this.ports.folder, pictureName(id));
		writeFileSync(path, bytes);
		return path;
	}

	// ------------------------------------------------------------- the list

	/** The person's words on one comment. */
	edit(workspaceId: WorkspaceId, id: string, text: string): void {
		const list = this.list(workspaceId);
		if (!list.some((one) => one.id === id)) return;
		this.lists.set(
			workspaceId,
			list.map((one) => (one.id === id ? { ...one, comment: text } : one)),
		);
		this.saved();
		this.published(workspaceId);
	}

	/** One comment taken off the list, its picture with it. */
	remove(workspaceId: WorkspaceId, id: string): void {
		const list = this.list(workspaceId);
		const gone = list.find((one) => one.id === id);
		if (gone === undefined) return;
		this.lists.set(
			workspaceId,
			list.filter((one) => one !== gone),
		);
		this.removePicture(gone);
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
		workspaceId: WorkspaceId,
		texts: readonly Pick<BrowserComment, "id" | "text">[],
	): string {
		for (const { id, text } of texts) {
			if (typeof id === "string" && typeof text === "string")
				this.edit(workspaceId, id, text);
		}
		const list = this.list(workspaceId);
		if (list.length === 0)
			throw new Refusal(
				"There are no comments to send.",
				"送るコメントがありません。",
			);
		const target = this.ports.target(workspaceId);
		if (target === undefined)
			throw new Refusal(
				"This workspace has no Agent to send the comments to: start one with a conversation, or select the one meant.",
				`コメントの${NO_COMMENTS_TO}${CHOOSE_COMMENTS_TO}。`,
			);
		const leftOut = picturesLeftOut(list);
		const withoutPicture = leftOutWords(list, leftOut);
		const text = handedOut.masked(
			commentsMessage(list, this.unpinned.get(workspaceId), leftOut),
		);
		const pictures = picturesOf(list.filter(({ id }) => !leftOut.has(id)));
		for (const path of pictures)
			if (this.ports.runPictures.has(path))
				this.ports.runPictures.goesIn(path, SENT_KEPT_MS);
		this.ports.deliver(target.agentId, text, pictures, (delivered) => {
			if (delivered) {
				// Said over the page they went from, and nowhere else (`changed`).
				if (this.notes.get(workspaceId)?.tone !== "done") return;
				this.notes.set(workspaceId, {
					tone: "done",
					text: `${target.name} に${countWords(list.length)}を渡しました。${withoutPicture}`,
				});
			} else if (!this.lists.has(workspaceId)) {
				// The Workspace closed meanwhile (`forget`): these go as its others did.
				for (const one of list) this.removePicture(one);
				return;
			} else {
				// Never lost: back on the list, before anything added since.
				this.lists.set(workspaceId, [...list, ...this.list(workspaceId)]);
				this.saved();
				this.ensureTimer();
				this.notes.set(workspaceId, {
					tone: "error",
					text: `${target.name} に${countWords(list.length)}を渡せませんでした（終了したか、メッセージが取り消されました）。一覧に戻してあります。`,
				});
			}
			this.published(workspaceId);
		});
		this.sentFrom.set(
			workspaceId,
			this.ports.existing(workspaceId)?.activeTab(),
		);
		this.stopPicking(workspaceId);
		this.sweep();
		this.lists.set(workspaceId, []);
		this.unpinned.delete(workspaceId);
		this.notes.set(workspaceId, {
			tone: "done",
			text: `${target.name} に${countWords(list.length)}を送りました。次に入力を受け付けたときに読みます。${withoutPicture}`,
		});
		this.saved();
		this.published(workspaceId);
		return target.name;
	}

	/** Esc over the page or the drawer: pick mode off, if it was on. */
	escape(workspaceId: WorkspaceId): boolean {
		return this.stopPicking(workspaceId);
	}

	/**
	 * The browser changed (a tab, a navigation): pick mode ends when the tab
	 * it picks in is no longer in front, or no longer shows a page, and that
	 * the comments went is said over the page they went from alone.
	 */
	changed(workspaceId: WorkspaceId): void {
		if (
			this.notes.get(workspaceId)?.tone === "done" &&
			this.ports.existing(workspaceId)?.activeTab() !==
				this.sentFrom.get(workspaceId)
		)
			this.notes.delete(workspaceId);
		const picking = this.picking.get(workspaceId);
		if (picking === undefined) return;
		const front = this.ports.existing(workspaceId)?.pageShown();
		if (front !== picking.tab || picking.tab.contents.isDestroyed())
			this.stopPicking(workspaceId);
	}

	/**
	 * The Agents, their names or which one is selected may have moved: each
	 * drawer with comments to send says whom they go to now.
	 */
	targetsMoved(): void {
		for (const [workspaceId, list] of this.lists)
			if (
				list.length > 0 &&
				this.saidTo.get(workspaceId) !== this.ports.target(workspaceId)?.name
			)
				this.ports.publish(workspaceId);
	}

	private removePicture({ screenshot }: BrowserComment): void {
		if (screenshot === undefined) return;
		if (this.ports.runPictures.has(screenshot))
			this.ports.runPictures.remove(screenshot);
		else rmSync(screenshot, { force: true });
	}

	/** A Workspace closed: its comments and their pictures go with it. */
	forget(workspaceId: WorkspaceId): void {
		this.stopPicking(workspaceId);
		for (const one of this.list(workspaceId)) this.removePicture(one);
		const had = this.lists.delete(workspaceId);
		this.unpinned.delete(workspaceId);
		this.notes.delete(workspaceId);
		this.sentFrom.delete(workspaceId);
		this.saidTo.delete(workspaceId);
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
	private published(workspaceId: WorkspaceId): void {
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

	/** One measurement of a Workspace's page in front: its pins drawn, and what became of those with none said. */
	async locate(
		workspaceId: WorkspaceId,
		browser: WorkspaceBrowserImpl,
	): Promise<void> {
		const list = this.list(workspaceId);
		// The pins are of the list as it is (a browser made after the list
		// was read from disk is told here).
		browser.pins.list(list);
		const tab = browser.pageShown();
		if (tab === undefined || tab.contents.isDestroyed()) return;
		const url = tab.contents.getURL();
		const here = list.filter((one) => onPage(one, url));
		if (here.length === 0) return;
		// Not while the document is still coming: every element would read as gone.
		if (tab.contents.isLoading()) return;
		let found: readonly FoundElement[];
		try {
			found = await findElements(handOf(tab.mux), here);
		} catch {
			// A document of the page went while it was looked in: the next
			// measurement finds what is there then.
			return;
		}
		if (tab !== browser.pageShown() || tab.contents.getURL() !== url) return;
		const zoom = zoomOf(tab);
		const rects = new Map<string, DrawnPin["rect"]>();
		const before =
			this.unpinned.get(workspaceId) ?? new Map<string, Unpinned>();
		// Another page's comments stay as they were last found.
		const unpinned = new Map(
			[...before].filter(([id]) => !here.some((one) => one.id === id)),
		);
		here.forEach(({ id }, index) => {
			const one = found[index]!;
			if (one.kind !== "drawn") unpinned.set(id, one.kind);
			// Scrolled out of its iframe's sight, it has no pin until it is
			// back, as one scrolled out of the page's.
			else if (one.at.shown !== undefined)
				rects.set(id, toPane(corners(one.at.shown), zoom));
		});
		browser.pins.measure(tab, url, rects);
		if (!sameMap(before, unpinned)) {
			this.unpinned.set(workspaceId, unpinned);
			this.published(workspaceId);
		}
	}

	/** The pictures the comments there are have, by path. */
	private pictures(): ReadonlySet<string> {
		return new Set([...this.lists.values()].flatMap(picturesOf));
	}

	/**
	 * Pictures of comments that are no longer anywhere, past their day for a
	 * reader by path. A file DevHub did not name so is not its own to remove.
	 */
	private sweep(): void {
		if (this.named === "newer") return;
		let names: string[];
		try {
			names = readdirSync(this.ports.folder);
		} catch {
			return;
		}
		const held = this.pictures();
		for (const name of names) {
			if (!isPictureName(name)) continue;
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
 * What a comment, or an extension, is given of the page and its element. A
 * secret DevHub handed out is masked in it: it is kept on disk and leaves
 * DevHub.
 */
function readFrom(
	{ contents }: BrowserTab,
	{ shown: _shown, ...element }: NamedElement,
) {
	return {
		...element,
		url: handedOut.masked(contents.getURL()),
		title: handedOut.masked(contents.getTitle()),
		text: handedOut.masked(element.text),
	};
}

/** A box's corners, clockwise from the top left, as a quad has them. */
function corners({ x, y, width, height }: LayoutRect): readonly number[] {
	return [x, y, x + width, y, x + width, y + height, x, y + height];
}

/** An address longer than this is not written out in the drawer. */
const ADDRESS_MAX = 200;

/** Why a press into an iframe out of reach picked nothing, and what to do instead. */
function unreachableWords({ src }: UnreachableFrame): string {
	const web = isWebUrl(src);
	return [
		`${web ? `${siteHost(src)} の` : ""}枠（iframe）の中が押されました。`,
		`${UNSEEN_FRAME}ため、中の要素を選べません。クリックは枠の中のページに届いています。`,
		web
			? `中の要素を選ぶには、枠のページ${src.length > ADDRESS_MAX ? "" : ` (${src}) `}をタブで開いてください。`
			: "",
		"枠全体のことなら、すぐ外側の要素を選んで書いてください。",
	].join("");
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

/** The comments whose picture does not go in the message, by id, and why. */
function picturesLeftOut(
	comments: readonly BrowserComment[],
): ReadonlyMap<string, PictureLeftOut> {
	const leftOut = new Map<string, PictureLeftOut>();
	const read: { readonly id: string; readonly size: number }[] = [];
	for (const { id, screenshot } of comments) {
		if (screenshot === undefined) continue;
		try {
			read.push({ id, size: statSync(screenshot).size });
		} catch {
			leftOut.set(id, "unread");
		}
	}
	for (const at of picturesNotFitting(read.map(({ size }) => size)))
		leftOut.set(read[at]!.id, "over");
	return leftOut;
}

/** The pictures `comments` have, by path. */
function picturesOf(comments: readonly BrowserComment[]): string[] {
	return comments.flatMap(({ screenshot }) =>
		screenshot === undefined ? [] : [screenshot],
	);
}

function countWords(count: number): string {
	return countedWords("コメント", count);
}
