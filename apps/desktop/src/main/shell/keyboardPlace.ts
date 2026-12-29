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

/** The find commands, by what each asks of the page. */
const FIND_COMMANDS = [
	["open", "find_in_page"],
	["next", "find_in_page_next"],
	["previous", "find_in_page_previous"],
] as const satisfies readonly (readonly [FindAct, CommandId])[];

/** A keyboard placement that did not hold (`KeyboardPlace.checked`). */
const KEYBOARD_MISSED = "keyboard_missed";

export interface KeyboardPlacePorts {
	/** The model as it is when asked. */
	readonly model: () => AppModel;
	/** What the window is told of the arrangement, the keyboard's half with it. */
	readonly pages: () => PagePublication;
	readonly browsers: () => BrowserHost;
	readonly notices: Notices;
	/** An intent of DevHub's own, nobody waiting for it. */
	readonly dispatch: Operations["dispatchOwn"];
	readonly tell: Pushes["tell"];
}

/** A page with a lightbox on it, as it is told to put it away. */
type LightboxPage = Pick<HostedPage, "id" | "isDestroyed" | "send">;

/** Where the window's keyboard is, and a move that takes it along. */
export class KeyboardPlace {
	readonly #ports: KeyboardPlacePorts;

	constructor(ports: KeyboardPlacePorts) {
		this.#ports = ports;
	}

	/** The commands carried out here (`chords.ts`): rows of the keys' table. */
	readonly commandActs = {
		"select-context": ({ context, reason }) => {
			this.arrive(
				pageIntent({ type: "select_context", context, reason }, "intent"),
			);
		},
		"toggle-place": ({ place }) => {
			// A selection change like any other, to a place only the model
			// remembers — so it arrives exactly the way `select-context` does.
			this.arrive({ type: "toggle_place", place });
		},
		focus_sidebar: () => {
			this.placeInSidebar();
		},
		"navigate-history": ({ direction }) => {
			this.navigateHistory(direction);
		},
	} satisfies Partial<ChordEffects>;

	/**
	 * Whether the person asked for the Sidebar, rather than for what is on
	 * screen.
	 *
	 * The one fact about the keyboard that is not a function of the model.
	 * Everything else — the Editor, the Agent beside it, which half of a
	 * split — is read off the selection, and this is not: selecting a
	 * Workspace while standing in the Sidebar is a perfectly ordinary thing to
	 * do and does not mean "and now leave". So it is a fact of its own, set by
	 * the one command that means it and cleared by the two that mean the
	 * opposite, and `PagePublication` is where it joins the rest.
	 */
	inSidebar = false;

	/** What finding there is on the page with the keyboard, as the document says it. */
	findHere: FindHere = "none";

	/**
	 * A find command on the page with the keyboard (`shell/find/finds.ts`).
	 * Answers whether it took the key: one with nothing to find in here (an
	 * extension's page), a step with no bar open, or one asked while a
	 * question is up is the page's own.
	 */
	findInPage(act: FindAct): boolean {
		if (shellWindow().modals.isAsking()) return false;
		const here = this.findHere;
		if (typeof here === "object") {
			if (here.own[act].length === 0) return false;
		} else if (here === "none" || (act !== "open" && here !== "open"))
			return false;
		this.#ports.tell(WINDOW_CALLS.onFindInPage, act);
		return true;
	}

	/** Whether a question waits where the keyboard is, as the document says it. */
	questionHere = false;

	/** `focus_question`: the keys go to it. Answers whether there is one. */
	focusQuestion(): boolean {
		if (!this.questionHere) return false;
		this.#ports.tell(WINDOW_CALLS.onFocusQuestion, undefined);
		return true;
	}

	/** The surface a region of the document is for its keys, with what is in it now. */
	surface(region: DocumentRegion): KeySurface {
		const bar = this.findHere === "closed" || this.findHere === "open";
		return { region, ...(bar ? { preview: true as const } : {}) };
	}

	/**
	 * `bindings` as they are read out to the person where they are, over
	 * whatever is open (the `:` line, the key help): the key to press here
	 * first, a page's own keys for the finding before the table's.
	 */
	readOut(bindings: readonly Binding[]): readonly Binding[] {
		const here = this.findHere;
		const own =
			typeof here !== "object"
				? []
				: FIND_COMMANDS.flatMap(([act, command]) =>
						here.own[act].map(
							(keys): Binding => ({
								keys: parseKeys(keys),
								place: "editor",
								command,
								args: [],
								source: "default",
							}),
						),
					);
		return toPressFirst(
			[...own, ...bindings],
			keyPlaceOf(this.surface(shellWindow().regionUnder())),
		);
	}

	/** The pages with a lightbox open on them (`LIGHTBOX_CALLS.lightboxOpen`). */
	readonly #lightboxPages = new Map<number, LightboxPage>();

	/**
	 * Back or Forward through the places the window has shown, raised by main.
	 *
	 * A move like any chord's (`arrive`): the keyboard goes to what it lands
	 * on. Declined while a question has the keyboard, on the zoom's terms:
	 * walking away from the place it asks about would be answering it by
	 * leaving. A lightbox open closes instead, over a question too. With
	 * nowhere to go the model does nothing.
	 */
	navigateHistory(direction: NavigationDirection): void {
		if (this.closeLightboxInstead()) return;
		if (shellWindow().modals.isAsking()) return;
		this.arrive({ type: "navigate_history", direction });
	}

	/**
	 * Back or Forward asked with no key of the table, over or from `region`:
	 * whose history that walks is `historyOwner`'s to say. A browser pane's is
	 * its tab's own (`BrowserHost.history`): `tab`, else the one in front of
	 * the Workspace on screen.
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
			this.#ports.browsers().history(workspaceId, direction, tab?.tab);
	}

	/**
	 * The person did something in the place on screen, or went there on
	 * purpose: it enters Back and Forward's history. Asked first, so the
	 * thousandth keystroke in one place dispatches nothing.
	 */
	noteInteraction(): void {
		if (!this.#ports.model().interactionIsNew()) return;
		this.#ports.dispatch({ type: "note_interaction" });
	}

	/**
	 * The trackpad's `swipe` on macOS, which is the window's: it does not say
	 * which region it was over, and where the keyboard is is the closest thing
	 * to "the area the person is in" main has.
	 *
	 * The mouse's side buttons are answered where the pointer is: over the
	 * document, which names the region (`WINDOW_CALLS.walkHistory`); over a
	 * browser tab's page, by its browser (`workspaceBrowser.ts`). Electron's
	 * `app-command` for them is left alone, so one press is never two moves.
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
	 * The person put the keyboard in the content area, by a click there: it
	 * is not in the Sidebar any more, and the next move in the tree takes it
	 * along.
	 *
	 * Where the arrangement said "the Sidebar" it says something else now, so
	 * the window is told the new one before it is asked to act on it; where it
	 * did not, it is the one the last change of the projection said.
	 */
	leftForContent(): void {
		const left = this.inSidebar;
		this.inSidebar = false;
		if (left) this.#ports.pages().publishLayoutState();
	}

	/**
	 * A move made from the keyboard: make it, and take the keyboard there.
	 *
	 * The one rule for every chord that goes somewhere. The keyboard ends in
	 * what the move selected — the Sidebar is left too, because a chord typed
	 * there is not the Sidebar's own Return, which is the one keyboard
	 * selection that stays in the list.
	 *
	 * Placed once more after the move even when the move changed nothing.
	 * `Cmd+Q 0` on Scratch from the Sidebar selects what is already selected,
	 * and is still somebody asking to be in Scratch.
	 */
	arrive(intent: UserIntent): void {
		this.inSidebar = false;
		this.#ports.dispatch(intent);
		this.placeOnSurface();
	}

	/**
	 * A placement the document said landed, checked once the focus settled
	 * (`shell/window/keyboard.ts`): a miss is logged with what the document
	 * saw and stands as a notice until a check holds, its 「もう一度」
	 * placing it again.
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
	 * Put the keyboard in the Sidebar. Two halves, and both are needed: main
	 * moves it into the Sidebar's view, because no page can focus another
	 * page, and the Sidebar's page puts it on the row that is selected,
	 * because no one but that page knows which row that is.
	 */
	placeInSidebar(): void {
		this.inSidebar = true;
		this.#ports.pages().publishLayoutState();
		shellWindow().focusSurface();
		this.#ports.tell(WINDOW_CALLS.onFocusSidebar, undefined);
	}

	/**
	 * Put the keyboard on whatever the selection has on screen.
	 *
	 * The arrangement says which child of the window the keys belong to
	 * (`keyboardChild`), an Agent as much as an editor, and this asks it again.
	 * Every caller that means "the keyboard should go back to the surface now"
	 * asks here and none decides for itself: two answers to that one question
	 * would put the keys in the wrong pane.
	 */
	placeOnSurface(): void {
		this.leftForContent();
		shellWindow().focusSurface();
	}

	/**
	 * Close the lightbox open on a page, if one is, in place of a Back or a
	 * Forward: the person pressing Back over a picture opened large means
	 * the picture, not the popover or the page under it (「戻るとポップアップ
	 * も消えて分かりづらい」). Whether there was one.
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

	/** A page says whether it has a lightbox open. */
	lightboxOpen(page: LightboxPage, open: boolean): void {
		if (open) this.#lightboxPages.set(page.id, page);
		else this.#lightboxPages.delete(page.id);
	}
}
