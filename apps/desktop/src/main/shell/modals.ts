/**
 * Every DevHub modal: the set that is open, and the answers waited on.
 *
 * Main owns the set, because the pages and main itself open modals, and each
 * answer has to find its way back to whichever asked. The window's document
 * draws it (`shell/picker`), over every region of the window by its own
 * stacking order (`--z-sheet`), and dims the window behind a question with a
 * scrim of its own; a popover (`isPopover`) has none.
 *
 * While anything is open the keyboard is the modals' (`keyboardChild`), and
 * the window places it there as the set changes (`ModalsHost.modalsChanged`).
 */

import { randomUUID } from "node:crypto";
import {
	CHANNELS,
	type ModalRequest,
	type OpenModal,
	type QuickPickRequestWire,
} from "../../ipc/contract.js";

export interface ModalsHost {
	/** The window's one document, which draws the modals. */
	contents(): Electron.WebContents | undefined;
	/**
	 * The set that is open has changed: the window places the keyboard
	 * again, since whether a modal stands is part of where it goes.
	 */
	modalsChanged(): void;
}

/** A sheet that answers with a choice, waiting for the person's. */
type Settle = (response: number | string) => void;

/**
 * What makes two modals the same question.
 *
 * Asking the same thing twice is not two questions: a second "close this
 * workspace?" is the same confirmation being re-raised
 * while the first is still up. Without this a double click leaves two sheets
 * stacked on one answer.
 */
function identity(request: ModalRequest): string {
	switch (request.kind) {
		case "agent-rename":
			return `${request.kind}:${request.agentId}`;
		// One sheet per intent, not per agent. Two messages queued for one agent
		// are two different sentences to agree to, and answering the second by
		// throwing the first away would send whichever survived without anybody
		// having read it.
		case "injection-review":
			return `${request.kind}:${request.injectionId}`;
		case "agent-picker":
			return `${request.kind}:${request.workspaceId}`;
		default:
			return request.kind;
	}
}

export class Modals {
	private readonly open: OpenModal[] = [];
	private readonly pending = new Map<string, Settle>();
	private published: string | undefined;

	constructor(private readonly host: ModalsHost) {}

	/** The document started over: it asks what is open (`getModals`). */
	documentLoaded(): void {
		this.published = undefined;
	}

	/** Put a modal on screen; the id is what closes it again. */
	openModal(request: ModalRequest): string {
		const id = randomUUID();
		const same = identity(request);
		this.closeWhere((modal) => identity(modal.request) === same);
		this.open.push({ id, request });
		this.changed();
		return id;
	}

	/**
	 * Take one modal off screen.
	 *
	 * `response` is the choice a sheet that waits for one was answered with. A
	 * modal that asked nothing carries nothing, and one closed without a
	 * response is told -1, which is "nothing was chosen".
	 */
	closeModal(id: string, response?: number | string): void {
		const index = this.open.findIndex((modal) => modal.id === id);
		if (index === -1) return;
		const [modal] = this.open.splice(index, 1);
		const settle = this.pending.get(id);
		if (settle && modal) {
			this.pending.delete(id);
			settle(response ?? -1);
		}
		this.changed();
	}

	/** Close every modal a predicate matches — used when its subject is gone. */
	closeWhere(matches: (modal: OpenModal) => boolean): void {
		for (const modal of [...this.open]) {
			if (matches(modal)) this.closeModal(modal.id);
		}
	}

	/**
	 * Put up a sheet that answers with a choice, and wait for it.
	 *
	 * The sheet closes with the index it chose as its response; closed any
	 * other way — Escape, or replaced by the same sheet opened again — it
	 * answers -1.
	 */
	async choose(
		request: Extract<
			ModalRequest,
			{
				kind:
					| "recently-closed"
					| "notification-history"
					| "theme-preview"
					| "voice-consent";
			}
		>,
	): Promise<number> {
		const id = this.openModal(request);
		return new Promise<number>((resolve) => {
			this.pending.set(id, (response) => {
				resolve(typeof response === "number" ? response : -1);
			});
		});
	}

	/**
	 * Put up the command line and wait for the line to run: its text, or
	 * `undefined` when it was closed without running (`<C-c>`, replaced).
	 */
	async line(
		request: Extract<ModalRequest, { kind: "command-line" }>,
	): Promise<string | undefined> {
		const id = this.openModal(request);
		return new Promise<string | undefined>((resolve) => {
			this.pending.set(id, (response) => {
				resolve(typeof response === "string" ? response : undefined);
			});
		});
	}

	/**
	 * Put a page's question up in the quick pick and wait for the answer:
	 * the row's index for a select, the text for an input, -1 when the
	 * person cancelled (Escape, or the sheet replaced by another).
	 */
	async ask(request: QuickPickRequestWire): Promise<number | string> {
		const id = this.openModal({ kind: "quick-pick", ...request });
		return new Promise<number | string>((resolve) => {
			this.pending.set(id, resolve);
		});
	}

	/**
	 * Put up a sheet main redraws while it stands, and be told when it goes,
	 * however it goes. `onClosed` is called once, after the sheet is off.
	 */
	openWatched(request: ModalRequest, onClosed: () => void): string {
		const id = this.openModal(request);
		this.pending.set(id, () => {
			onClosed();
		});
		return id;
	}

	/**
	 * Redraw a standing sheet with a new request, the same sheet: the page
	 * keeps it mounted, so what the person did on it (a checkbox, the row
	 * under the arrows) stays. A sheet no longer open throws.
	 */
	updateModal(id: string, request: ModalRequest): void {
		const index = this.open.findIndex((modal) => modal.id === id);
		if (index === -1) throw new Error(`there is no open modal ${id} to update`);
		this.open[index] = { id, request };
		this.changed();
	}

	//#endregion

	//#region presentation

	/** Whether anything is being asked: then the keyboard is the modals'. */
	isAsking(): boolean {
		return this.open.length > 0;
	}

	private changed(): void {
		this.publish();
		this.host.modalsChanged();
	}

	private publish(): void {
		const contents = this.host.contents();
		if (contents === undefined || contents.isDestroyed()) return;
		const wire = JSON.stringify(this.open);
		if (wire === this.published) return;
		this.published = wire;
		contents.send(CHANNELS.modalsChanged, this.open);
	}

	/**
	 * The modals that are open, for a test to assert against.
	 *
	 * Exposed so a test can state the invariant — one modal per question — and
	 * not the calls that happen to produce it today.
	 */
	openModals(): readonly OpenModal[] {
		return this.open;
	}
}
