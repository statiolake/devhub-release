/**
 * Who has an Agent's browser: the Agent, or the person (`docs/browser.md`,
 * "Take-over and hand-back").
 *
 * The rule is the person's explicit word. A page an Agent operates (its
 * turn acted on it, `model/appModel.ts` `touches`) takes none of the
 * person's input — a press, a scroll, a key there does nothing and hands
 * nothing over — so the Agent is never interrupted by a stray click. The
 * person takes over with the toolbar's 引き継ぐ or `Cmd+Q Cmd+T`; from then
 * until they hand back, the CLI refuses the Agent's verbs and the CDP
 * endpoint holds its commands. An Agent that needs the person
 * (`browser ask`) hands the browser over itself and waits for the
 * hand-back.
 *
 * Not granted is apart from both, and each Agent's own: an Agent with no
 * container grant (`model/grants.ts`: neither Full Session nor
 * プライベート, the default) may not act at all — a command in flight stops
 * at its next step, a held CDP command of its is refused, its `ask` is
 * answered. The grants are the person's, per Agent (`BrowserAgents`); this
 * reads them through each Agent's view (`AgentControl`). Nothing else
 * changes when an Agent loses them: the tabs, their pages and their
 * sessions stay exactly as they are, and the person and the other Agents
 * go on (`docs/browser.md`, "What an Agent may do").
 */

import { CANNOT_DO_LABEL, HAND_BACK_LABEL } from "../../model/noticeWords.js";
import type { AgentId, WorkspaceId } from "../../model/ids.js";
import type { BrowserHolder, BrowserHold } from "../../model/browserStates.js";
import { KeyedListeners } from "../../model/listeners.js";
import type { GivenAnswer, Questions } from "../questions/questions.js";
import { NotAllowed } from "./policy.js";

const UNTIL_HANDED_BACK =
	"'devhub --tell browser wait-for --handed-back' で、返されるまで待てる。";

/** What `pane answer` says of a question a browser pane draws. */
export const ANSWERED_IN_PANE =
	"この質問はブラウザのペーンに出ていて、答えられるのはそこだけなので、何も答えていません。マスターに、そのペーンで選んでもらってください。";

export interface BrowserAsk {
	readonly text: string;
	readonly since: number;
	/**
	 * The Agent that asked: the one waiting. An orchestrator's member asking
	 * is raised to the person as a `browser_handover` escalation on its task
	 * (`docs/orchestrator.md`, "Handing the browser to the person").
	 */
	readonly agentId: AgentId;
}

/** The state the pane draws, and `browser status` says. */
export interface BrowserControlState extends BrowserHold {
	/** An Agent waiting for the person, with what it asked. */
	readonly ask?: BrowserAsk;
	/** This Agent may not act (no container grant): an Agent's view only. */
	readonly off: boolean;
}

/** How the person ends an `ask`: they hand the browser back, or say why they cannot. */
export type HandoverWord = "handed-back" | "declined";

/** What a browser's control asks the person with (`BrowserHost`). */
export interface ControlHandoverPorts {
	readonly workspaceId: WorkspaceId;
	/** Every question DevHub puts to the person: an `ask` stands there. */
	readonly questions: Pick<
		Questions,
		"put" | "standing" | "answer" | "withdraw"
	>;
	agentName(agentId: AgentId): string;
}

/** The Agent may not act now, and why: said to it as is. */
export class NotTheAgentsTurn extends NotAllowed {}

/** What an Agent is told once its Workspace closed: its browser is gone. */
export const CLOSED_MESSAGE =
	"このワークスペースは閉じられ、そのブラウザもなくなりました。";

/**
 * A Workspace's browser's control: who has it, an ask, the last act, the
 * connections — shared by its Agents, each of which acts through its own
 * view (`forAgent`), which says whether that Agent may act at all.
 */
export class BrowserControl {
	private holder: BrowserHolder = "agent";
	/** The last `ask`: it waits while its question stands (`waiting`). */
	private asked: { readonly id: string; readonly agentId: AgentId } | undefined;
	/** The Workspace closed: no Agent acts again. */
	private ended = false;
	private lastActionValue: string | undefined;
	private connectionsValue = 0;
	private waiters: Array<() => void> = [];
	/** What the person said with their hand-backs, no Agent told of it yet. */
	private words: string[] = [];
	/** Who hears an Agent switched off, by Agent. */
	private readonly offListeners = new KeyedListeners<AgentId, () => void>();

	constructor(
		private readonly changed: () => void,
		private readonly ports: ControlHandoverPorts,
	) {}

	/** The `ask` waiting for the person, as its question says it. */
	private waiting(): (BrowserAsk & { readonly id: string }) | undefined {
		const { asked } = this;
		const question =
			asked === undefined
				? undefined
				: this.ports.questions.standing().find((one) => one.id === asked.id);
		return asked === undefined || question === undefined
			? undefined
			: { ...asked, text: question.question, since: question.since };
	}

	/** The browser's state; `off` only once the Workspace closed (an Agent's view says its own). */
	state(): BrowserControlState {
		const ask = this.waiting();
		return {
			holder: this.holder,
			...(ask === undefined ? {} : { ask }),
			off: this.ended,
			...(this.lastActionValue === undefined
				? {}
				: { lastAction: this.lastActionValue }),
			connections: this.connectionsValue,
		};
	}

	/**
	 * Agent `agentId`'s view: it may act while `refused` says nothing (its
	 * grants, read as it acts) and the Workspace is open.
	 */
	forAgent(agentId: AgentId, refused: () => string | undefined): AgentControl {
		return new AgentControl(this, agentId, () =>
			this.ended ? CLOSED_MESSAGE : refused(),
		);
	}

	/** Why no Agent may act now for the person's sake, or nothing. */
	personRefusal(agentId: AgentId): string | undefined {
		if (this.holder !== "person") return undefined;
		const ask = this.waiting();
		if (ask === undefined)
			return `マスターがブラウザを引き継いで使っている。${UNTIL_HANDED_BACK}`;
		return ask.agentId === agentId
			? `あなたの頼みで、マスターがブラウザを使っている。${UNTIL_HANDED_BACK}`
			: `ほかのエージェントの頼みで、マスターがブラウザを使っている。${UNTIL_HANDED_BACK}`;
	}

	/** Whether the person has the browser now. */
	personHolds(): boolean {
		return this.holder === "person";
	}

	/** Resolves when the holder changes or an Agent is switched off: `held`'s wait. */
	waitForChange(): Promise<void> {
		return new Promise<void>((resolve) => this.waiters.push(resolve));
	}

	/** @internal `AgentControl`'s: run one act, said as the last one. */
	async running<T>(label: string, action: () => Promise<T>): Promise<T> {
		if (this.lastActionValue !== label) {
			this.lastActionValue = label;
			this.changed();
		}
		return action();
	}

	/** `Cmd+Q Cmd+T` or the toolbar's 引き継ぐ, with the Agent holding the browser: the one take-over. */
	takeOver(): void {
		if (this.holder === "person") return;
		this.holder = "person";
		this.changed();
	}

	/**
	 * `Cmd+Q Cmd+T` or the button with the person holding it: the Agent has it
	 * again; an `ask` is answered, and held CDP commands go on in order.
	 * `words`: what the person says with it, which the next verb answered
	 * carries (`takeWords`) — the `ask`'s or the wait's own where one waits.
	 */
	handBack(words = ""): void {
		if (this.holder === "agent") return;
		this.holder = "agent";
		if (words.trim() !== "") this.words.push(words.trim());
		this.answer({ word: "handed-back" });
		this.release();
		this.changed();
	}

	/** What the person said with their hand-backs since this was last read. */
	takeWords(): string | undefined {
		const words = this.words;
		this.words = [];
		return words.length === 0 ? undefined : words.join("\n");
	}

	/** `Cmd+Q Cmd+T`: take over, or hand back. */
	toggle(): BrowserHolder {
		if (this.holder === "agent") this.takeOver();
		else this.handBack();
		return this.holder;
	}

	/** "Can't do it…": the ask is answered with the person's words, and the Agent has it again. */
	decline(words: string): void {
		if (this.waiting() === undefined) return;
		this.holder = "agent";
		this.answer({ word: "declined", text: words });
		this.release();
		this.changed();
	}

	/**
	 * Decline the ask Agent `agentId` made at `since`, and only that one —
	 * the person's 「できない」 on its `browser_handover` escalation, which
	 * must never answer a later ask. Answers whether it did.
	 */
	declineAsk(agentId: AgentId, since: number, words: string): boolean {
		const ask = this.waiting();
		if (ask?.agentId !== agentId || ask.since !== since) return false;
		this.decline(words);
		return true;
	}

	/**
	 * `browser ask`: the browser is the person's at once, and this answers
	 * when they hand back or decline. One ask at a time per browser: a second
	 * is refused rather than queued, since the first is on screen.
	 */
	ask(text: string, agentId: AgentId): Promise<GivenAnswer<HandoverWord>> {
		if (this.ended) throw new NotTheAgentsTurn(CLOSED_MESSAGE);
		if (this.waiting() !== undefined)
			throw new NotTheAgentsTurn(
				"このブラウザでのマスターへの頼みが、まだ答えを待っている。答えを受けてから次を頼む。",
			);
		const { id, answer } = this.ports.questions.put<HandoverWord>({
			who: { kind: "named", name: this.ports.agentName(agentId) },
			workspaceId: this.ports.workspaceId,
			about: { kind: "part", part: "ブラウザ" },
			what: text,
			title: "ブラウザの操作の依頼",
			question: text,
			rows: [
				{ word: "handed-back", label: HAND_BACK_LABEL },
				{ word: "declined", label: CANNOT_DO_LABEL, refuses: true },
			],
			cliRefusal: ANSWERED_IN_PANE,
			act: undefined,
			pane: { kind: "ask" },
		});
		this.asked = { id, agentId };
		this.holder = "person";
		this.changed();
		return answer;
	}

	/**
	 * The asking command went away (interrupted, killed, its connection
	 * closed) or its Agent did: its question goes too, and its wait is
	 * answered. Only `agentId`'s own ask. The person keeps the browser —
	 * they may be in the middle of something — and hands it back when done.
	 */
	withdrawAsk(agentId: AgentId): void {
		const ask = this.waiting();
		if (ask?.agentId !== agentId) return;
		this.ports.questions.withdraw(ask.id, "gone");
		this.changed();
	}

	/** The question whether the person has it goes unanswered: the Agent's again. */
	private withdraw(ask: { readonly id: string }): void {
		this.ports.questions.withdraw(ask.id, "withdrawn");
		this.holder = "agent";
	}

	/**
	 * The last pane of the browser was closed, and with it the person's way
	 * to answer: an `ask` waiting is taken down, and the Agents have the
	 * browser again.
	 */
	paneClosed(): void {
		const ask = this.waiting();
		if (ask === undefined) return;
		this.withdraw(ask);
		this.release();
		this.changed();
	}

	/**
	 * Agent `agentId` may not act any more (its grants went): its `ask` is
	 * answered and the browser is the Agents' again, as its ask had made it
	 * the person's; its held CDP commands are refused and its script stops.
	 * Another Agent's ask, the person's take-over and the pages are not
	 * touched.
	 */
	switchOff(agentId: AgentId): void {
		const ask = this.waiting();
		if (ask?.agentId === agentId) {
			this.withdraw(ask);
		}
		this.release();
		this.offListeners.tell(agentId);
		this.changed();
	}

	/**
	 * The Workspace closed: no Agent acts again, whatever waits on the
	 * person is answered, every script stops.
	 */
	end(): void {
		if (this.ended) return;
		this.ended = true;
		const ask = this.waiting();
		if (ask !== undefined) this.ports.questions.withdraw(ask.id, "withdrawn");
		this.holder = "agent";
		this.release();
		for (const agentId of this.offListeners.keys())
			this.offListeners.tell(agentId);
		this.changed();
	}

	/** Hear Agent `agentId` switched off: a script of its running stops at once. */
	onSwitchedOff(agentId: AgentId, listener: () => void): () => void {
		return this.offListeners.add(agentId, listener);
	}

	connectionOpened(): void {
		this.connectionsValue += 1;
		this.changed();
	}

	connectionClosed(): void {
		this.connectionsValue = Math.max(0, this.connectionsValue - 1);
		this.changed();
	}

	/** Resolves once the Agent has the browser again (`browser wait-for --handed-back`). */
	handedBack(): Promise<void> {
		if (this.holder === "agent") return Promise.resolve();
		return new Promise((resolve) => this.waiters.push(resolve));
	}

	/** The person's answer to the `ask` that waits, if one does. */
	private answer(answer: {
		readonly word: HandoverWord;
		readonly text?: string;
	}): void {
		const ask = this.waiting();
		if (ask !== undefined) this.ports.questions.answer(ask.id, answer);
	}

	private release(): void {
		const waiters = this.waiters;
		this.waiters = [];
		for (const waiter of waiters) waiter();
	}
}

/**
 * One Agent's view of its Workspace's browser's control: the roads in (the
 * CLI's driver, a script, the CDP endpoint) act through it, so each is
 * refused for that Agent's own reason — its grants — and held for the
 * person's, which is the browser's.
 */
export class AgentControl {
	constructor(
		private readonly control: BrowserControl,
		readonly agentId: AgentId,
		private readonly refused: () => string | undefined,
	) {}

	/** This Agent may not act at all now. */
	isOff(): boolean {
		return this.refused() !== undefined;
	}

	/** Why it may not act for want of a grant, or nothing. */
	offReason(): string | undefined {
		return this.refused();
	}

	/**
	 * Why it may not act now, or nothing when it may. Said to it as the
	 * CLI's refusal.
	 */
	refusal(): string | undefined {
		return this.refused() ?? this.control.personRefusal(this.agentId);
	}

	state(): BrowserControlState {
		return { ...this.control.state(), off: this.isOff() };
	}

	/**
	 * Run one act. Refused (`NotTheAgentsTurn`) while the person has the
	 * browser or this Agent may not act — the CLI's road.
	 */
	async act<T>(label: string, action: () => Promise<T>): Promise<T> {
		const refusal = this.refusal();
		if (refusal !== undefined) throw new NotTheAgentsTurn(refusal);
		return this.control.running(label, action);
	}

	/**
	 * Run one act, held while the person has the browser — the CDP and
	 * the script's roads. Rejects only when this Agent may not act.
	 */
	async held<T>(label: string, action: () => Promise<T>): Promise<T> {
		while (this.control.personHolds() && !this.isOff()) {
			await this.control.waitForChange();
		}
		const off = this.refused();
		if (off !== undefined) throw new NotTheAgentsTurn(off);
		return this.control.running(label, action);
	}

	/** `browser ask`, as this Agent: refused when it may not act. */
	ask(text: string): Promise<GivenAnswer<HandoverWord>> {
		const off = this.refused();
		if (off !== undefined) throw new NotTheAgentsTurn(off);
		return this.control.ask(text, this.agentId);
	}

	/** Hear this Agent switched off: a script running stops at once. */
	onSwitchedOff(listener: () => void): () => void {
		return this.control.onSwitchedOff(this.agentId, listener);
	}

	handedBack(): Promise<void> {
		return this.control.handedBack();
	}

	/** The person's words, for this Agent to be told: once. */
	takeWords(): string | undefined {
		return this.control.takeWords();
	}

	withdrawAsk(): void {
		this.control.withdrawAsk(this.agentId);
	}

	connectionOpened(): void {
		this.control.connectionOpened();
	}

	connectionClosed(): void {
		this.control.connectionClosed();
	}
}
