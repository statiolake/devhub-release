/**
 * Every DevHub modal: the set that is open, and the answers waited on.
 *
 * Main owns the set, because the pages and main itself open modals, and each
 * answer has to find its way back to whichever asked. The window's document
 * draws it (`shell/picker`), over every region of the window by its own
 * stacking order (`--z-sheet`), and dims the window behind a question with a
 * scrim of its own; a popover (`isPopover`) has none.
 *
 * The keyboard is the modals' (`isAsking`, `keyboardChild`) while one that the
 * person opened by their own act is up, from the moment it is. One that came
 * up by itself takes nothing they were doing: it is drawn, and the keyboard is
 * its once they have pressed no key for a while (`model/quiet.ts`). The window
 * places the keyboard as that changes (`ModalsHost.modalsChanged`).
 */

import { closeHeading } from "../../model/closing.js";
import { randomUUID } from "node:crypto";
import type { ModalRequest, OpenModal } from "../../ipc/modals.js";
import { confirmationHeading } from "../../model/closeInspection.js";
import {
	type QuickPickRequestWire,
	quickPickAsks,
} from "../../ipc/quickPick.js";
import { PICKER_CALLS } from "../../ipc/picker.js";
import { VOICE_CONSENT_HEADING } from "../../model/voiceInput.js";
import { IMPORT_HEADING } from "../../model/cookieSites.js";
import { Quiet } from "../../model/quiet.js";
import type { PersonsAct } from "../questions/personsAct.js";
import { snippet } from "./agentNotifications.js";
import { askPhone } from "./phoneAsks.js";
import type { AwayWords } from "./systemNotifications.js";
import { changed } from "../pageStates.js";

export interface ModalsHost {
	/**
	 * The set that is open has changed, or which of it has the keyboard: the
	 * window places the keyboard again, since whether a modal has it is part
	 * of where it goes.
	 */
	modalsChanged(): void;
	/**
	 * Whether what has the keys keeps them under a modal. A browser's page
	 * does not: it is a still while anything is drawn over the window. Nor
	 * does anything while the keyboard is on its way to another place.
	 */
	keysStay(): boolean;
	/** Whether the window is the one the person is in. */
	inFront(): boolean;
	/**
	 * What was just put up is the person's own act's: it is in front of them,
	 * whichever of DevHub's windows they did it in (`ShellWindow.comeForward`).
	 * `away`: what it asks, for a person who is in another app by now.
	 */
	comeForward(away: AwayWords | undefined): void;
}

type SheetRequest = Exclude<ModalRequest, { readonly kind: "quick-pick" }>;
type SheetKind = SheetRequest["kind"];

/** The Agent or the Workspace a sheet is about: gone, the sheet goes too. */
type Subject = { readonly agent: string } | { readonly workspace: string };

/** What main knows of a kind of sheet: every kind says all of it. */
interface SheetRule<Request> {
	/**
	 * How it comes up. A list or a field is only what a press `opens`, there
	 * and then: it brings the window forward and has the keyboard at once. Any
	 * other asks something, maybe after a wait or by nobody's act, so whoever
	 * puts it up says which act of the person's it is of (`PersonsAct`), and
	 * one that is not theirs any more comes up by itself: it waits in the
	 * window, and for the keyboard (`Drawn`). A question (`quick-pick`) says it
	 * too (`ask`).
	 *
	 * One that asks is given with what it asks: its heading, which tells the
	 * person of it where they are in another app by then. `itself`: it is not
	 * told so.
	 */
	readonly comesUp: "itself" | "opens" | ((request: Request) => string);
	/**
	 * What makes two of the kind two places on screen: one opened later takes
	 * the place of the same one opened before. `one`: there is one of the kind.
	 */
	readonly apart: "one" | ((request: Request) => string);
	/** What it is about; `window`: neither an Agent nor a Workspace. */
	readonly about: "window" | ((request: Request) => Subject);
	/** It is waited on for the row chosen on it (`choose`), or answers by calls of its own. */
	readonly answers: "choice" | "calls";
}

const SHEETS = {
	"workspace-picker": {
		comesUp: "opens",
		apart: "one",
		about: "window",
		answers: "calls",
	},
	"agent-picker": {
		comesUp: "opens",
		apart: ({ workspaceId }) => workspaceId,
		about: ({ workspaceId }) => ({ workspace: workspaceId }),
		answers: "calls",
	},
	"issue-assignment": {
		comesUp: "opens",
		apart: "one",
		about: "window",
		answers: "calls",
	},
	"agent-rename": {
		comesUp: "opens",
		apart: ({ agentId }) => agentId,
		about: ({ agentId }) => ({ agent: agentId }),
		answers: "calls",
	},
	"agent-actions": {
		comesUp: "opens",
		apart: "one",
		about: ({ agentId }) => ({ agent: agentId }),
		answers: "calls",
	},
	"tab-picker": {
		comesUp: "opens",
		apart: "one",
		about: "window",
		answers: "calls",
	},
	"chord-help": {
		comesUp: "opens",
		apart: "one",
		about: "window",
		answers: "choice",
	},
	"recently-closed": {
		comesUp: "opens",
		apart: "one",
		about: "window",
		answers: "choice",
	},
	"notification-history": {
		comesUp: "opens",
		apart: "one",
		about: "window",
		answers: "choice",
	},
	"theme-preview": {
		comesUp: "opens",
		apart: "one",
		about: "window",
		answers: "choice",
	},
	"worktree-close": {
		comesUp: ({ label }) => closeHeading(label),
		apart: "one",
		about: ({ workspaceId }) => ({ workspace: workspaceId }),
		answers: "calls",
	},
	"close-confirmation": {
		comesUp: ({ purpose }) => confirmationHeading(purpose),
		apart: "one",
		about: ({ purpose }) =>
			purpose.kind === "workspace_close"
				? { workspace: purpose.inspection.workspaceId }
				: { agent: purpose.agentId },
		answers: "calls",
	},
	"voice-consent": {
		comesUp: () => VOICE_CONSENT_HEADING,
		apart: "one",
		about: "window",
		answers: "choice",
	},
	"cookie-import": {
		comesUp: () => IMPORT_HEADING,
		apart: "one",
		about: "window",
		answers: "calls",
	},
	"injection-review": {
		// An automatic action's message too, which no press asked for.
		comesUp: "itself",
		// One sheet per intent, not per agent. Two messages queued for one agent
		// are two different sentences to agree to, and answering the second by
		// throwing the first away would send whichever survived without anybody
		// having read it.
		apart: ({ injectionId }) => injectionId,
		about: ({ agentId }) => ({ agent: agentId }),
		answers: "calls",
	},
	"trust-review": {
		// Any Agent waiting to start in a folder not trusted yet.
		comesUp: "itself",
		apart: "one",
		about: "window",
		answers: "calls",
	},
} as const satisfies {
	readonly [K in SheetKind]: SheetRule<
		Extract<ModalRequest, { readonly kind: K }>
	>;
};

/** The sheets whose rule has `value` as its `field`. */
type SheetsWith<Field extends keyof SheetRule<never>, Value> = Extract<
	ModalRequest,
	{
		readonly kind: {
			[K in SheetKind]: (typeof SHEETS)[K][Field] extends Value ? K : never;
		}[SheetKind];
	}
>;
/** The sheets a press opens there and then. */
type Opened = SheetsWith<"comesUp", "opens">;
/** The sheets that answer with a choice. */
type Chosen = SheetsWith<"answers", "choice">;

/** The rule of a sheet's own kind, which takes that sheet. */
function ruleOf(request: SheetRequest): SheetRule<SheetRequest> {
	return SHEETS[request.kind] as SheetRule<SheetRequest>;
}

/** What a sheet of the person's own act asks; undefined for one that asks nothing. */
function asks(request: ModalRequest): string | undefined {
	if (request.kind === "quick-pick") return quickPickAsks(request);
	const { comesUp } = ruleOf(request);
	return typeof comesUp === "function" ? comesUp(request) : undefined;
}

/**
 * A sheet that answers with a choice, waiting for the person's. `undefined`:
 * it went without the person (main took it down, `withdraw`), which is no
 * answer of theirs.
 */
type Settle = (response: number | string | undefined) => void;

/**
 * What makes two modals one place on screen: the later takes the earlier's.
 * About the same subject it is the same sheet, which stays as it stands
 * (`asksTheSame`, `again`).
 *
 * A question (`quick-pick`) is never the same as another: each has its own
 * asker waiting, and one that took another's place would answer it for the
 * person, who never saw it go. They queue instead (`shown`).
 */
function identity(request: ModalRequest, id: string): string {
	if (request.kind === "quick-pick") return `${request.kind}:${id}`;
	const { apart } = ruleOf(request);
	return apart === "one" ? request.kind : `${request.kind}:${apart(request)}`;
}

function subjectOf(request: ModalRequest): Subject | undefined {
	if (request.kind === "quick-pick") return undefined;
	const { about } = ruleOf(request);
	return about === "window" ? undefined : about(request);
}

/** Whether the two ask the same thing of the same subject. */
function asksTheSame(one: ModalRequest, other: ModalRequest): boolean {
	const act = (request: ModalRequest) =>
		request.kind === "close-confirmation" ? request.purpose.kind : request.kind;
	const subject = subjectOf(one);
	return (
		subject !== undefined &&
		act(one) === act(other) &&
		JSON.stringify(subject) === JSON.stringify(subjectOf(other))
	);
}

/** Whether it asks something of the whole window, and is no list or field a press opened. */
function isQuestion({ kind }: ModalRequest): boolean {
	return kind === "quick-pick" || SHEETS[kind].comesUp !== "opens";
}

/**
 * How a modal on screen stands with the keyboard. Drawn by the person's own
 * act it is `its` at once. Come up by itself, it is not until `quiet` passed,
 * and until then the keys
 *
 * - `stay` with what had them, or
 * - are `dropped`: nothing keeps them under the modal
 *   (`ModalsHost.keysStay`), or was the question answered just now, whose
 *   Return may still be held down.
 */
interface Drawn {
	keys: "its" | "stay" | "dropped";
	readonly quiet: Quiet | undefined;
}

interface Standing {
	readonly id: string;
	request: ModalRequest;
	/** The person's act it was put up of (`PersonsAct`). */
	act: PersonsAct | undefined;
	/** How many times it answered where it stands (`OpenModal.again`). */
	again: number;
	/** Undefined until it is on screen (`shown`). */
	drawn: Drawn | undefined;
}

/** On screen, with the keyboard: its own, or dropped for it. */
function hasKeys({ drawn }: Standing): boolean {
	return drawn !== undefined && drawn.keys !== "stay";
}

export class Modals {
	private readonly open: Standing[] = [];
	private readonly pending = new Map<string, Settle>();
	/** How many keys went down, whatever they were for (`keyPressed`). */
	private keys = 0;
	/** An input method's composition is under way in the document. */
	private composing = false;

	constructor(private readonly host: ModalsHost) {}

	/** The document started over: nothing is being composed in the one that came. */
	documentLoaded(): void {
		this.compositionChanged(false);
	}

	/**
	 * Put a modal on screen; the id is what closes it again. One that asks
	 * what an open one asks already is that one, brought up to date, with the
	 * focus and what was typed as they are. `act`: the
	 * person's act it is of (`SheetRule.comesUp`); none: it comes up by itself.
	 */
	openModal(request: Opened): string;
	openModal(request: ModalRequest, act: PersonsAct | undefined): string;
	openModal(request: ModalRequest, act?: PersonsAct): string {
		// Asked by a phone's own act: drawn there, and closed there.
		if (askPhone(request)) return randomUUID();
		return this.put(
			request,
			act,
			act?.theirs() ??
				(request.kind !== "quick-pick" && ruleOf(request).comesUp === "opens"),
		);
	}

	/**
	 * `own`: the person's own act put it up, so the window comes forward and
	 * the keyboard is its. Not of one that has to wait its turn (`shown`):
	 * on screen later, it comes up by itself.
	 */
	private put(
		request: ModalRequest,
		act: PersonsAct | undefined,
		own = act?.theirs() ?? false,
	): string {
		const id = randomUUID();
		const same = identity(request, id);
		const stands = this.open.find((one) => asksTheSame(one.request, request));
		if (stands !== undefined) {
			stands.request = request;
			this.answerInPlace(stands, act, own);
			return stands.id;
		}
		// Replaced by the same sheet opened again: not the person's answer.
		for (const modal of [...this.open])
			if (identity(modal.request, modal.id) === same) this.withdraw(modal.id);
		this.open.push({ id, request, act, again: 0, drawn: undefined });
		this.changed(own ? id : undefined);
		if (own) this.comeForward(request);
		return id;
	}

	private comeForward(request: ModalRequest): void {
		const asked = asks(request);
		this.host.comeForward(
			asked === undefined
				? undefined
				: { body: `答えを待っています: ${snippet(asked)}` },
		);
	}

	/** Asked again (`Questions.put`): the question that stands, put before the person. */
	again(id: string, act: PersonsAct | undefined): void {
		const modal = this.open.find((one) => one.id === id);
		if (modal !== undefined)
			this.answerInPlace(modal, act, act?.theirs() ?? false);
	}

	/**
	 * It moves once where it stands. `own`, asked by the person's own act: the
	 * window comes forward with it, and the keyboard is its. One that waits
	 * its turn behind another keeps its turn.
	 */
	private answerInPlace(
		modal: Standing,
		act: PersonsAct | undefined,
		own: boolean,
	): void {
		modal.act = act;
		modal.again += 1;
		if (own && modal.drawn !== undefined) {
			modal.drawn.quiet?.stop();
			modal.drawn = { keys: "its", quiet: undefined };
		}
		this.changed();
		if (own) this.comeForward(modal.request);
	}

	/**
	 * Whether a question has the keyboard, which a key of DevHub's was just
	 * pressed over: it answers where it stands. A list or a field the person
	 * opened is none, and the key that opens another goes on.
	 */
	standsBefore(): boolean {
		const question = this.open.findLast(
			(modal) => hasKeys(modal) && isQuestion(modal.request),
		);
		if (question === undefined) return false;
		question.again += 1;
		changed(PICKER_CALLS.onModals);
		// Pressed in the Settings window, the question is behind it.
		this.host.comeForward(undefined);
		return true;
	}

	/** Sheets about an Agent or a Workspace that is not there any more go with it. */
	subjectsAre(there: {
		readonly agent: (id: string) => boolean;
		readonly workspace: (id: string) => boolean;
	}): void {
		for (const { id, request } of [...this.open]) {
			const subject = subjectOf(request);
			if (subject === undefined) continue;
			if (
				!("agent" in subject
					? there.agent(subject.agent)
					: there.workspace(subject.workspace))
			)
				this.withdraw(id);
		}
	}

	/**
	 * The person took one modal off screen (the document's `closeModal`).
	 *
	 * `response` is the choice a sheet that waits for one was answered with. A
	 * modal that asked nothing carries nothing, and one the person closed
	 * without a response is told -1, which is "nothing was chosen".
	 */
	closeModal(id: string, response?: number | string): void {
		this.open.find((modal) => modal.id === id)?.act?.answered();
		this.take(id, response ?? -1);
	}

	/**
	 * Main takes one modal off screen: its subject is gone, its question was
	 * answered somewhere else, or the same sheet is opened again. The person
	 * chose nothing and refused nothing, and whoever waits is told so
	 * (`undefined`), never -1.
	 */
	withdraw(id: string): void {
		this.take(id, undefined);
	}

	private take(id: string, response: number | string | undefined): void {
		const index = this.open.findIndex((modal) => modal.id === id);
		if (index === -1) return;
		const [modal] = this.open.splice(index, 1);
		modal?.drawn?.quiet?.stop();
		const settle = this.pending.get(id);
		if (settle && modal) {
			this.pending.delete(id);
			settle(response);
		}
		this.changed(undefined, modal !== undefined && hasKeys(modal));
	}

	/**
	 * Put up a sheet that answers with a choice, and wait for it.
	 *
	 * The sheet closes with the index it chose as its response; closed any
	 * other way — Escape, or replaced by the same sheet opened again — it
	 * answers -1 (these sheets ask nothing whose refusal is told to anyone).
	 */
	choose(request: Chosen & Opened): Promise<number>;
	choose(request: Exclude<Chosen, Opened>, act: PersonsAct): Promise<number>;
	async choose(request: ModalRequest, act?: PersonsAct): Promise<number> {
		const id = act
			? this.openModal(request, act)
			: this.openModal(request as Opened);
		return new Promise<number>((resolve) => {
			this.pending.set(id, (response) => {
				resolve(typeof response === "number" ? response : -1);
			});
		});
	}

	/**
	 * Draw a question in the quick pick (`QuestionWindow`, for `Questions`,
	 * the one asker). `answer`: the row's index for a select, the text for an
	 * input, -1 when the person closed it (Escape, a click outside), and
	 * `undefined` when main took it down (`withdraw`, with the `id`): not the
	 * person's, who chose nothing and refused nothing. One asked while
	 * another stands waits behind it (`shown`), and takes nobody's place.
	 * `act`: the person's act it is asked of; none: it comes up by itself (an
	 * Agent's, an extension's, a server's).
	 */
	ask(
		request: QuickPickRequestWire,
		act: PersonsAct | undefined,
	): {
		readonly id: string;
		readonly answer: Promise<number | string | undefined>;
	} {
		const id = this.put({ kind: "quick-pick", ...request }, act);
		const answer = new Promise<number | string | undefined>((resolve) => {
			this.pending.set(id, resolve);
		});
		return { id, answer };
	}

	/**
	 * Put up a sheet main redraws while it stands, and be told when it goes,
	 * however it goes. `onClosed` is called once, after the sheet is off. What
	 * the person answers on it is its own call's to say.
	 */
	openWatched(
		request: ModalRequest,
		act: PersonsAct | undefined,
		onClosed: () => void,
	): string {
		const id = this.openModal(request, act);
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
		const modal = this.open.find((one) => one.id === id);
		if (modal === undefined)
			throw new Error(`there is no open modal ${id} to update`);
		modal.request = request;
		this.changed();
	}

	//#endregion

	//#region presentation

	/** Whether the keyboard is the modals'. */
	isAsking(): boolean {
		return this.open.some(hasKeys);
	}

	/** Whether the keys go nowhere for now (`Drawn`). */
	dropsKeys(): boolean {
		return (
			this.isAsking() && !this.open.some(({ drawn }) => drawn?.keys === "its")
		);
	}

	/**
	 * What is on screen now stands with the keyboard as it came: `own`, the
	 * one the person's act just put up; `after`, on the answer of one that had
	 * the keyboard.
	 */
	private changed(own?: string, after = false): void {
		for (const modal of this.onScreen()) {
			if (modal.drawn !== undefined) continue;
			if (modal.id === own) {
				modal.drawn = { keys: "its", quiet: undefined };
				continue;
			}
			const nowhere =
				this.dropsKeys() ||
				(!this.isAsking() && (after || !this.host.keysStay()));
			modal.drawn = {
				keys: nowhere ? "dropped" : "stay",
				quiet: new Quiet(() => {
					// Not before the person yet: they come back to it typing what
					// they came for (`cameInFront`).
					if (this.host.inFront()) this.settle();
				}),
			};
			if (this.composing) modal.drawn.quiet?.stop();
		}
		changed(PICKER_CALLS.onModals);
		this.host.modalsChanged();
	}

	/** The keyboard is what waited for it. */
	private settle(): void {
		const waiting = this.waiting();
		if (waiting.length === 0) return;
		for (const { drawn } of waiting) {
			drawn.quiet?.stop();
			drawn.keys = "its";
		}
		this.changed();
	}

	private waiting(): readonly { readonly drawn: Drawn }[] {
		return this.open.flatMap(({ drawn }) =>
			drawn === undefined || drawn.keys === "its" ? [] : [{ drawn }],
		);
	}

	private waitAgain(): void {
		if (this.composing) return;
		for (const { drawn } of this.waiting()) drawn.quiet?.key();
	}

	/** A key went down, wherever it goes and whatever it is for. */
	keyPressed(): void {
		this.keys += 1;
		this.waitAgain();
	}

	/**
	 * An input method's composition began or ended in the document. Its keys
	 * may be far apart (a candidate looked for), and taking the focus from it
	 * would end it: nothing takes the keyboard before it is over. One in a
	 * browser's page or an extension's frame is not heard of here; its keys
	 * are (`keyPressed`).
	 */
	compositionChanged(composing: boolean): void {
		this.composing = composing;
		if (composing) for (const { drawn } of this.waiting()) drawn.quiet?.stop();
		else this.waitAgain();
	}

	/** The window came to the front: what waits is before the person from now. */
	cameInFront(): void {
		this.waitAgain();
	}

	/** The person put the keyboard in what is drawn here (a press on it). */
	pressed(): void {
		this.settle();
	}

	/**
	 * The person's act, now: whether what comes of it later is still theirs.
	 * It is while they have pressed no key since; one who went on to
	 * something else has it come up by itself.
	 */
	act(): PersonsAct {
		let { keys } = this;
		return {
			theirs: () => this.keys === keys,
			answered: () => {
				({ keys } = this);
			},
		};
	}

	/**
	 * What the document draws: every modal that is open, but one question
	 * (`quick-pick`) at a time, the oldest. The ones asked while it stands
	 * are open and wait their turn, in the order they were asked: each is
	 * drawn when those before it are answered, so none is answered by
	 * another's arrival.
	 */
	shown(): readonly OpenModal[] {
		return this.onScreen().map(({ id, request, drawn, again }) => ({
			id,
			request,
			...(again === 0 ? {} : { again }),
			...(drawn === undefined || drawn.keys === "its"
				? {}
				: { waits: drawn.keys }),
		}));
	}

	private onScreen(): readonly Standing[] {
		let asked = false;
		return this.open.filter((modal) => {
			if (modal.request.kind !== "quick-pick") return true;
			if (asked) return false;
			asked = true;
			return true;
		});
	}

	/**
	 * The modals that are open, for a test to assert against.
	 *
	 * Exposed so a test can state the invariant — one modal per question — and
	 * not the calls that happen to produce it today.
	 */
	openModals(): readonly Pick<OpenModal, "id" | "request">[] {
		return this.open;
	}
}
