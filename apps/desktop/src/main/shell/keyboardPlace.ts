/**
 * Where the window's keyboard is: in the Sidebar because the person asked for
 * it there, or on what the selection has on screen. And the moves that take it
 * along: every chord that goes somewhere, Back and Forward.
 */

import type { HostedPage } from "../ptyHost/client.js";
import type { BrowserTabRef } from "../../ipc/browser.js";
import { LIGHTBOX_CALLS } from "../../ipc/lightbox.js";
import {
	type FindAct,
	type FindHere,
	type KeyboardCheckWire,
	WINDOW_CALLS,
} from "../../ipc/window.js";
import type { AppModel } from "../../model/appModel.js";
import type { CommandId } from "../../model/commands.js";
import { type Binding, toPressFirst } from "../../model/keybindings.js";
import { parseKeys } from "../../model/vimKeys.js";
import type { UserIntent } from "../../model/intents.js";
import type { NavigationDirection } from "../../model/navigationHistory.js";
import type { BrowserHost } from "../browser/browserHost.js";
import { historyOwner, swipeDirection } from "./historyKeys.js";
import {
	type DocumentRegion,
	keyPlaceOf,
	type KeySurface,
} from "./keySurface.js";
import type { Notices } from "./notices.js";
import type { PagePublication } from "./pagePublication.js";
import type { ChordEffects } from "./keyboard.js";
import { pageIntent } from "../../ipc/appShell.js";
import { shellWindow } from "./shellWindow.js";
import type { Operations } from "./operations.js";
import type { Pushes } from "./pushes.js";

const PLACE_AGAIN_LABEL = "もう一度";

const FIND_COMMANDS = [
	["open", "find_in_page"],
	["next", "find_in_page_next"],
	["previous", "find_in_page_previous"],
] as const satisfies readonly (readonly [FindAct, CommandId])[];

const KEYBOARD_MISSED = "keyboard_missed";

export interface KeyboardPlacePorts {
	readonly model: () => AppModel;
	readonly pages: () => PagePublication;
	readonly browsers: () => BrowserHost;
	readonly notices: Notices;
	readonly dispatch: Operations["dispatchOwn"];
	readonly tell: Pushes["tell"];
}

type LightboxPage = Pick<HostedPage, "id" | "isDestroyed" | "send">;

export class KeyboardPlace {
	readonly #ports: KeyboardPlacePorts;

	constructor(ports: KeyboardPlacePorts) {
		this.#ports = ports;
	}

	readonly commandActs = {
		"select-context": ({ context, reason }) => {
			this.arrive(
				pageIntent({ kind: "select_context", context, reason }, "intent"),
			);
		},
		"toggle-place": ({ place }) => {
			this.arrive({ kind: "toggle_place", place });
		},
		focus_sidebar: () => {
			this.placeInSidebar();
		},
		"navigate-history": ({ direction }) => {
			this.navigateHistory(direction);
		},
	} satisfies Partial<ChordEffects>;

	/**
	 * Whether the person asked for the Sidebar, rather than for what is on screen:
	 * the one fact about the keyboard that is not a function of the model.
	 * Selecting a Workspace while standing in the Sidebar does not mean "and now
	 * leave", so it is set by the one command that means it and cleared by those
	 * that mean the opposite.
	 */
	inSidebar = false;

	/** As the document says it (`WINDOW_CALLS.findHere`). */
	findHere: FindHere = { kind: "none" };

	/**
	 * A find command on the page with the keyboard. Answers whether it took the
	 * key: one with nothing to do is the page's own.
	 */
	findInPage(act: FindAct): boolean {
		if (shellWindow().modals.isAsking()) return false;
		const here = this.findHere;
		if (here.kind === "own") {
			if (here.own[act].length === 0) return false;
		} else if (here.kind === "none" || (act !== "open" && here.kind !== "open"))
			return false;
		this.#ports.tell(WINDOW_CALLS.onFindInPage, act);
		return true;
	}

	/** As the document says it (`WINDOW_CALLS.questionHere`). */
	questionHere = false;

	/** Answers whether there is a question. */
	focusQuestion(): boolean {
		if (!this.questionHere) return false;
		this.#ports.tell(WINDOW_CALLS.onFocusQuestion, undefined);
		return true;
	}

	surface(region: DocumentRegion): KeySurface {
		const bar =
			this.findHere.kind === "closed" || this.findHere.kind === "open";
		return {
			kind: "document",
			region,
			...(bar ? { preview: true as const } : {}),
		};
	}

	/**
	 * `bindings` as they are read out to the person where they are, over whatever
	 * is open (the `:` line, the key help): the key to press here first, a page's
	 * own keys for the finding before the table's.
	 */
	readOut(bindings: readonly Binding[]): readonly Binding[] {
		const here = this.findHere;
		const own =
			here.kind !== "own"
				? []
				: FIND_COMMANDS.flatMap(([act, command]) =>
						here.own[act].map(
							(keys): Binding => ({
								keys: parseKeys(keys),
								place: "editor",
								command,
								args: [],
								source: { kind: "default" },
							}),
						),
					);
		return toPressFirst(
			[...own, ...bindings],
			keyPlaceOf(this.surface(shellWindow().regionUnder())),
		);
	}

	readonly #lightboxPages = new Map<number, LightboxPage>();

	/**
	 * Declined while a question has the keyboard: walking away from the place it
	 * asks about would be answering it by leaving. A lightbox open closes instead,
	 * over a question too.
	 */
	navigateHistory(direction: NavigationDirection): void {
		if (this.closeLightboxInstead()) return;
		if (shellWindow().modals.isAsking()) return;
		this.arrive({ kind: "navigate_history", direction });
	}

	/**
	 * Back or Forward asked with no key of the table, over or from `region`.
	 * `tab`: a browser pane's, else the one in front of the Workspace on screen.
	 */
	history(
		direction: NavigationDirection,
		region: DocumentRegion,
		tab?: BrowserTabRef,
	): void {
		const owner = historyOwner(region);
		if (owner === "window") this.navigateHistory(direction);
		if (owner !== "page") return;
		const workspaceId =
			tab?.workspaceId ?? this.#ports.model().selectedWorkspaceId();
		if (workspaceId !== undefined)
			this.#ports.browsers().history(workspaceId, direction, tab?.pageId);
	}

	/** Asked first, so the thousandth keystroke in one place dispatches nothing. */
	noteInteraction(): void {
		if (!this.#ports.model().interactionIsNew()) return;
		this.#ports.dispatch({ kind: "note_interaction" });
	}

	/**
	 * The trackpad's `swipe` on macOS does not say which region it was over; where
	 * the keyboard is is the closest main has.
	 *
	 * The mouse's side buttons are answered where the pointer is: over the
	 * document (`WINDOW_CALLS.walkHistory`); over a browser tab's page, by its
	 * browser. Electron's `app-command` for them is left alone, so one press is
	 * never two moves.
	 */
	installGestures(): void {
		const shell = shellWindow();
		shell.window.on("swipe", (_event, swiped) => {
			const direction = swipeDirection(swiped);
			if (direction !== undefined)
				this.history(direction, shell.focusedRegion());
		});
	}

	/**
	 * The person put the keyboard in the content area, by a click there: the next
	 * move in the tree takes it along.
	 */
	leftForContent(): void {
		const left = this.inSidebar;
		this.inSidebar = false;
		if (left) this.#ports.pages().publishLayoutState();
	}

	/**
	 * A move made from the keyboard: make it, and take the keyboard there, even
	 * when the move changed nothing (`docs/window-and-pages.md`, "A move made from
	 * the keyboard lands the keyboard in what it chose").
	 */
	arrive(intent: UserIntent): void {
		this.inSidebar = false;
		this.#ports.dispatch(intent);
		this.placeOnSurface();
	}

	/**
	 * A placement the document said landed, checked once the focus settled
	 * (`shell/window/keyboard.ts`): a miss stands as a notice until a check holds.
	 */
	checked(check: KeyboardCheckWire): void {
		if (check.kind === "held") {
			this.#ports.notices.resolve(KEYBOARD_MISSED);
			return;
		}
		const said = `placement ${String(check.sequence)} on ${check.region} landed, but ${String(check.afterMs)} ms later the focus is on ${check.active} (document focused: ${String(check.documentFocused)}; the region's input: ${check.home ?? "none"})`;
		console.error(`[devhub] keyboard: ${said}.`);
		this.#ports.notices.report({
			key: KEYBOARD_MISSED,
			summary: "キーがペーンに届いていません。",
			detail: `「${PLACE_AGAIN_LABEL}」で、選んでいるペーンにキーを置き直します。`,
			technical: said,
			actions: [
				{
					label: PLACE_AGAIN_LABEL,
					run: () => {
						this.placeOnSurface();
					},
				},
			],
		});
	}

	/**
	 * Two halves, and both are needed: main moves the keyboard into the Sidebar's
	 * region, and the Sidebar puts it on the row that is selected, because no one
	 * else knows which row that is.
	 */
	placeInSidebar(): void {
		this.inSidebar = true;
		this.#ports.pages().publishLayoutState();
		shellWindow().focusSurface();
		this.#ports.tell(WINDOW_CALLS.onFocusSidebar, undefined);
	}

	/**
	 * Put the keyboard on whatever the selection has on screen. Every caller that
	 * means "the keyboard should go back to the surface now" asks here and none
	 * decides for itself: two answers to that one question would put the keys in
	 * the wrong pane.
	 */
	placeOnSurface(): void {
		this.leftForContent();
		shellWindow().focusSurface();
	}

	/**
	 * Close the lightbox open on a page, if one is, in place of a Back or a
	 * Forward (`shell/conversation/lightboxLayer.ts` says why). Whether there was
	 * one.
	 */
	closeLightboxInstead(): boolean {
		let closed = false;
		for (const [id, contents] of this.#lightboxPages) {
			if (contents.isDestroyed()) {
				this.#lightboxPages.delete(id);
				continue;
			}
			contents.send(LIGHTBOX_CALLS.onCloseLightbox.channel);
			// Not waited for: a page started again has none, and never says so.
			this.#lightboxPages.delete(id);
			closed = true;
		}
		return closed;
	}

	lightboxOpen(page: LightboxPage, open: boolean): void {
		if (open) this.#lightboxPages.set(page.id, page);
		else this.#lightboxPages.delete(page.id);
	}
}
