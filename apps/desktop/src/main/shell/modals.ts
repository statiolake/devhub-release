/**
 * Every DevHub modal: the set that is open, and the answers waited on. Main
 * owns the set, because the pages and main itself open modals, and each answer
 * has to find its way back to whichever asked; the window's document draws it
 * (`shell/picker`).
 *
 * Which has the keyboard, and when, is `docs/window-and-pages.md`, "The
 * keyboard": one of the person's own act at once, one that came up by itself
 * once they have pressed no key for a while.
 */

import { sameJson } from "../../model/jsonValue.js";
import type { AgentId, WorkspaceId } from "../../model/ids.js";
import type { QuestionWindow, WindowAnswer } from "../questions/questions.js";
import { closeHeading } from "../../model/closing.js";
import { randomUUID } from "node:crypto";
import {
	modalPlace,
	type ModalRequest,
	type OpenModal,
} from "../../ipc/modals.js";
import { confirmationHeading } from "../../model/closeInspection.js";
import {
	type PickAnswer,
	type QuickPickRequestWire,
	quickPickAsks,
} from "../../ipc/quickPick.js";
import { PICKER_CALLS } from "../../ipc/picker.js";
import { VOICE_CONSENT_HEADING } from "../../model/voiceInput.js";
import { IMPORT_HEADING } from "../../model/secretRef.js";
import { Quiet } from "../../model/quiet.js";
import type { PersonsAct } from "../questions/personsAct.js";
import { snippet } from "./agentNotifications.js";
import { askPhone } from "./phoneAsks.js";
import { changed } from "../pageStates.js";
import type { ShellWindow } from "./shellWindow.js";
import type { Mutable } from "../../model/mutable.js";

export interface ModalsHost {
	/** The set that is open has changed, or which of it has the keyboard. */
	modalsChanged(): void;
	/**
	 * Whether what has the keys keeps them under a modal. A browser's page
	 * does not: it is a still while anything is drawn over the window. Nor
	 * does anything while the keyboard is on its way to another place.
	 */
	keysStay(): boolean;
	/** Whether the window is the one the person is in. */
	inFront(): boolean;
	readonly comeForward: ShellWindow["comeForward"];
}

type SheetRequest = Exclude<ModalRequest, { readonly kind: "quick-pick" }>;
type SheetKind = SheetRequest["kind"];

/** What a sheet is about: gone, the sheet goes too. */
type SheetSubject =
	| { readonly kind: "agent"; readonly agentId: AgentId }
	| { readonly kind: "workspace"; readonly workspaceId: WorkspaceId };

interface SheetRule<Request> {
	/**
	 * How it comes up. A list or a field is only what a press `opens`, there and
	 * then. Any other asks something, maybe after a wait or by nobody's act, so
	 * whoever puts it up says which act of the person's it is of (`PersonsAct`),
	 * and gives what it asks: its heading, which tells the person of it where they
	 * are in another app by then. `itself`: it is not told so.
	 */
	readonly comesUp: "itself" | "opens" | ((request: Request) => string);
	/** `window`: neither an Agent nor a Workspace. */
	readonly about: "window" | ((request: Request) => SheetSubject);
	/**
	 * `choice`: it is waited on for the row chosen on it (`choose`); `calls`: it
	 * answers by calls of its own.
	 */
	readonly answers: "choice" | "calls";
}

const SHEETS = {
	"workspace-picker": {
		comesUp: "opens",
		about: "window",
		answers: "calls",
	},
	"agent-picker": {
		comesUp: "opens",
		about: ({ workspaceId }) => ({ kind: "workspace", workspaceId }),
		answers: "calls",
	},
	"issue-assignment": {
		comesUp: "opens",
		about: "window",
		answers: "calls",
	},
	"agent-rename": {
		comesUp: "opens",
		about: ({ agentId }) => ({ kind: "agent", agentId }),
		answers: "calls",
	},
	"agent-actions": {
		comesUp: "opens",
		about: ({ agentId }) => ({ kind: "agent", agentId }),
		answers: "calls",
	},
	"tab-picker": {
		comesUp: "opens",
		about: "window",
		answers: "calls",
	},
	"chord-help": {
		comesUp: "opens",
		about: "window",
		answers: "choice",
	},
	"recently-closed": {
		comesUp: "opens",
		about: "window",
		answers: "choice",
	},
	"notification-history": {
		comesUp: "opens",
		about: "window",
		answers: "choice",
	},
	"theme-preview": {
		comesUp: "opens",
		about: "window",
		answers: "choice",
	},
	"worktree-close": {
		comesUp: ({ label }) => closeHeading(label),
		about: ({ workspaceId }) => ({ kind: "workspace", workspaceId }),
		answers: "calls",
	},
	"close-confirmation": {
		comesUp: ({ purpose }) => confirmationHeading(purpose),
		about: ({ purpose }) =>
			purpose.kind === "workspace_close"
				? {
						kind: "workspace",
						workspaceId: purpose.inspection.workspaceId,
					}
				: { kind: "agent", agentId: purpose.agentId },
		answers: "calls",
	},
	"voice-consent": {
		comesUp: () => VOICE_CONSENT_HEADING,
		about: "window",
		answers: "choice",
	},
	"cookie-import": {
		comesUp: () => IMPORT_HEADING,
		about: "window",
		answers: "calls",
	},
	"injection-review": {
		// An automatic action's message too, which no press asked for.
		comesUp: "itself",
		about: ({ agentId }) => ({ kind: "agent", agentId }),
		answers: "calls",
	},
	"trust-review": {
		// Any Agent waiting to start in a folder not trusted yet.
		comesUp: "itself",
		about: "window",
		answers: "calls",
	},
} as const satisfies {
	readonly [K in SheetKind]: SheetRule<
		Extract<ModalRequest, { readonly kind: K }>
	>;
};

/** The sheets whose rule has `Value` as its `Field`. */
type SheetsWith<Field extends keyof SheetRule<never>, Value> = Extract<
	ModalRequest,
	{
		readonly kind: {
			[K in SheetKind]: (typeof SHEETS)[K][Field] extends Value ? K : never;
		}[SheetKind];
	}
>;
type Opened = SheetsWith<"comesUp", "opens">;
type Chosen = SheetsWith<"answers", "choice">;

function ruleOf(request: SheetRequest): SheetRule<SheetRequest> {
	return SHEETS[request.kind] as SheetRule<SheetRequest>;
}

/** Undefined for one that asks nothing. */
function asks(request: ModalRequest): string | undefined {
	if (request.kind === "quick-pick") return quickPickAsks(request);
	const { comesUp } = ruleOf(request);
	return typeof comesUp === "function" ? comesUp(request) : undefined;
}

/**
 * `undefined`: it went without the person (`withdraw`), which is no answer of
 * theirs.
 */
type Settle = (answer: WindowAnswer) => void;

function subjectOf(request: ModalRequest): SheetSubject | undefined {
	if (request.kind === "quick-pick") return undefined;
	const { about } = ruleOf(request);
	return about === "window" ? undefined : about(request);
}

function asksTheSame(one: ModalRequest, other: ModalRequest): boolean {
	const act = (request: ModalRequest) =>
		request.kind === "close-confirmation" ? request.purpose.kind : request.kind;
	const subject = subjectOf(one);
	return (
		subject !== undefined &&
		act(one) === act(other) &&
		sameJson(subject, subjectOf(other))
	);
}

function isQuestion({ kind }: ModalRequest): boolean {
	return kind === "quick-pick" || SHEETS[kind].comesUp !== "opens";
}

/**
 * How a modal on screen stands with the keyboard. Come up by itself, it is not
 * `its` until `quiet` passed, and until then the keys
 * - `stay` with what had them, or
 * - are `dropped`: nothing keeps them under the modal (`ModalsHost.keysStay`),
 *   or was the question answered just now, whose Return may still be held down.
 */
interface Drawn {
	keys: "its" | "stay" | "dropped";
	readonly quiet: Quiet | undefined;
}

const drawnByTheirAct = (): Drawn => ({ keys: "its", quiet: undefined });

interface Standing
	extends Pick<OpenModal, "id">,
		Mutable<Required<Pick<OpenModal, "request" | "again">>> {
	/** The person's act it was put up of. */
	act: PersonsAct | undefined;
	/** Undefined until it is on screen (`shown`). */
	drawn: Drawn | undefined;
}

/** Undefined: nothing of it waits. */
function waitsFor(drawn: Drawn | undefined): OpenModal["waits"] {
	return drawn === undefined || drawn.keys === "its" ? undefined : drawn.keys;
}

/** Whether the keys are its own, or are dropped while it is up. */
function hasKeys({ drawn }: Standing): boolean {
	return drawn !== undefined && drawn.keys !== "stay";
}

export class Modals {
	private readonly open: Standing[] = [];
	private readonly pending = new Map<string, Settle>();
	/** How many keys went down, whatever they were for. */
	private keys = 0;
	private composing = false;

	constructor(private readonly host: ModalsHost) {}

	/** The document started over: nothing is being composed in the one that came. */
	documentLoaded(): void {
		this.compositionChanged(false);
	}

	/**
	 * Put a modal on screen; the id is what closes it again. One that asks what an
	 * open one asks already is that one, brought up to date, with the focus and
	 * what was typed as they are. No `act`: it comes up by itself.
	 */
	openModal(request: Opened): string;
	openModal(request: ModalRequest, act: PersonsAct | undefined): string;
	openModal(request: ModalRequest, act?: PersonsAct): string {
		// Asked by a phone's own act: drawn there, and closed there.
		if (askPhone(request)) return randomUUID();
		return this.put(request, act, act?.theirs() ?? !isQuestion(request));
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
		const place = modalPlace({ id, request });
		const stands = this.open.find((one) => asksTheSame(one.request, request));
		if (stands !== undefined) {
			stands.request = request;
			this.answerInPlace(stands, act, own);
			return stands.id;
		}
		// Replaced by the same sheet opened again: not the person's answer.
		for (const modal of [...this.open])
			if (modalPlace(modal) === place) this.withdraw(modal.id);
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

	private modal(id: string) {
		return this.open.find((one) => one.id === id);
	}

	again(id: string, act: PersonsAct | undefined): void {
		const modal = this.modal(id);
		if (modal !== undefined)
			this.answerInPlace(modal, act, act?.theirs() ?? false);
	}

	/**
	 * `own`: asked by the person's own act. One that waits its turn behind another
	 * keeps its turn.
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
			modal.drawn = drawnByTheirAct();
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

	subjectsAre(there: {
		readonly agent: (id: AgentId) => boolean;
		readonly workspace: (id: WorkspaceId) => boolean;
	}): void {
		for (const { id, request } of [...this.open]) {
			const subject = subjectOf(request);
			if (subject === undefined) continue;
			if (
				!(subject.kind === "agent"
					? there.agent(subject.agentId)
					: there.workspace(subject.workspaceId))
			)
				this.withdraw(id);
		}
	}

	/**
	 * The person took one modal off screen. `answer`: what a sheet that waits for
	 * one was answered with.
	 */
	closeModal(id: string, answer: PickAnswer): void {
		this.modal(id)?.act?.answered();
		this.take(id, answer);
	}

	/**
	 * Main takes one modal off screen: its subject is gone, its question was
	 * answered somewhere else, or the same sheet is opened again. The person chose
	 * nothing and refused nothing, and whoever waits is told so.
	 */
	withdraw(id: string): void {
		this.take(id, { kind: "withdrawn" });
	}

	private take(id: string, answer: WindowAnswer): void {
		const index = this.open.findIndex((modal) => modal.id === id);
		if (index === -1) return;
		const [modal] = this.open.splice(index, 1);
		modal?.drawn?.quiet?.stop();
		const settle = this.pending.get(id);
		if (settle && modal) {
			this.pending.delete(id);
			settle(answer);
		}
		this.changed(undefined, modal !== undefined && hasKeys(modal));
	}

	/**
	 * Put up a sheet that answers with a choice, and wait for the index of it:
	 * none closed any other way, by Escape or by the same sheet opened again:
	 * these sheets ask nothing whose refusal is told to anyone.
	 */
	choose(request: Chosen & Opened): Promise<number | undefined>;
	choose(
		request: Exclude<Chosen, Opened>,
		act: PersonsAct,
	): Promise<number | undefined>;
	async choose(
		request: ModalRequest,
		act?: PersonsAct,
	): Promise<number | undefined> {
		const id = act
			? this.openModal(request, act)
			: this.openModal(request as Opened);
		return new Promise((resolve) => {
			this.pending.set(id, (answer) => {
				resolve(answer.kind === "row" ? answer.index : undefined);
			});
		});
	}

	/** `QuestionWindow.ask`, for `Questions`, the one asker. */
	ask(
		request: QuickPickRequestWire,
		act: PersonsAct | undefined,
	): ReturnType<QuestionWindow["ask"]> {
		const id = this.put({ kind: "quick-pick", ...request }, act);
		const answer = new Promise<WindowAnswer>((resolve) => {
			this.pending.set(id, resolve);
		});
		return { id, answer };
	}

	/**
	 * Put up a sheet main redraws while it stands. `onClosed` is called once,
	 * after the sheet is off, however it goes; what the person answers on it is
	 * its own call's to say.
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
	 * The page keeps the sheet mounted, so what the person did on it (a checkbox,
	 * the row under the arrows) stays. A sheet no longer open throws.
	 */
	updateModal(id: string, request: ModalRequest): void {
		const modal = this.modal(id);
		if (modal === undefined)
			throw new Error(`there is no open modal ${id} to update`);
		modal.request = request;
		this.changed();
	}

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
	 * What is on screen now stands with the keyboard as it came. `own`: the one
	 * the person's act just put up. `after`: it comes on the answer of one that
	 * had the keyboard.
	 */
	private changed(own?: string, after = false): void {
		for (const modal of this.onScreen()) {
			if (modal.drawn !== undefined) continue;
			if (modal.id === own) {
				modal.drawn = drawnByTheirAct();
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

	/** What waited for the keyboard has it. */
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
			drawn !== undefined && waitsFor(drawn) !== undefined ? [{ drawn }] : [],
		);
	}

	private waitAgain(): void {
		if (this.composing) return;
		for (const { drawn } of this.waiting()) drawn.quiet?.key();
	}

	/** Any key the person pressed, wherever it goes and whatever it is for. */
	keyPressed(): void {
		this.keys += 1;
		this.waitAgain();
	}

	/**
	 * An input method's composition began or ended in the document. Its keys may
	 * be far apart (a candidate looked for), and taking the focus from it would
	 * end it. One in a browser's page or an extension's frame is not heard of
	 * here; its keys are (`keyPressed`).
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

	/** A press on what is drawn here. */
	pressed(): void {
		this.settle();
	}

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
	 * (`quick-pick`) at a time, the oldest, so that none is answered by another's
	 * arrival.
	 */
	shown(): readonly OpenModal[] {
		return this.onScreen().map(({ id, request, drawn, again }) => {
			const waits = waitsFor(drawn);
			return {
				id,
				request,
				...(again === 0 ? {} : { again }),
				...(waits === undefined ? {} : { waits }),
			};
		});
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

	/** For a test. */
	openModals(): readonly Pick<OpenModal, "id" | "request">[] {
		return this.open;
	}
}
