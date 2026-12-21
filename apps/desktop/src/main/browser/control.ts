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
 * container grant (`model/browserAccess.ts`: neither フルセッション nor
 * プライベート, the default) may not act at all — a command in flight stops
 * at its next step, a held CDP command of its is refused, its `ask` is
 * answered. The grants are the person's, per Agent (`BrowserHost`); this
 * reads them through each Agent's view (`AgentControl`). Nothing else
 * changes when an Agent loses them: the tabs, their pages and their
 * sessions stay exactly as they are, and the person and the other Agents
 * go on (`docs/browser.md`, "What an Agent may do").
 */

export type BrowserHolder = "agent" | "person";

export interface BrowserAsk {
	readonly text: string;
	readonly since: number;
	/**
	 * The Agent that asked: the one waiting. An orchestrator's member asking
	 * is raised to the person as a `browser_handover` escalation on its task
	 * (`docs/orchestrator.md`, "Handing the browser to the person").
	 */
	readonly agentId?: string;
}

/** The state the pane draws, and `browser status` says. */
export interface BrowserControlState {
	readonly holder: BrowserHolder;
	/** An Agent waiting for the person, with what it asked. */
	readonly ask?: BrowserAsk;
	/** This Agent may not act (no container grant): an Agent's view only. */
	readonly off: boolean;
	/** What the Agent did last, in its words: `clicked button "Sign in"`. */
	readonly lastAction?: string;
	/** CDP connections open for this Agent. */
	readonly connections: number;
}

/** How an `ask` ended. */
export type AskAnswer =
	| { readonly kind: "handed-back" }
	| { readonly kind: "declined"; readonly words: string }
	| { readonly kind: "switched-off" }
	/** The asking command went away, or its Agent did (`withdrawAsk`). */
	| { readonly kind: "withdrawn" };

/** The Agent may not act now, and why: said to it as is. */
export class NotTheAgentsTurn extends Error {}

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
	private askValue: BrowserAsk | undefined;
	private askAnswer: ((answer: AskAnswer) => void) | undefined;
	/** The Workspace closed: no Agent acts again. */
	private ended = false;
	private lastActionValue: string | undefined;
	private connectionsValue = 0;
	private waiters: Array<() => void> = [];
	private readonly changed: () => void;
	private readonly now: () => number;
	/** Who hears an Agent switched off, by Agent. */
	private readonly offListeners = new Map<string, Set<() => void>>();

	constructor(
		changed: () => void,
		options: { readonly now?: () => number } = {},
	) {
		this.changed = changed;
		this.now = options.now ?? Date.now;
	}

	/** The browser's state; `off` only once the Workspace closed (an Agent's view says its own). */
	state(): BrowserControlState {
		return {
			holder: this.holder,
			...(this.askValue === undefined ? {} : { ask: this.askValue }),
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
	forAgent(agentId: string, refused: () => string | undefined): AgentControl {
		return new AgentControl(this, agentId, () =>
			this.ended ? CLOSED_MESSAGE : refused(),
		);
	}

	/** Why no Agent may act now for the person's sake, or nothing. */
	personRefusal(): string | undefined {
		if (this.holder === "person")
			return this.askValue === undefined
				? "the person has the browser: they took over. 'devhub --tell browser wait --handed-back' waits until they hand it back."
				: "the person has the browser: you asked them. 'devhub --tell browser wait --handed-back' waits until they hand it back.";
		return undefined;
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
	 */
	handBack(): void {
		if (this.holder === "agent") return;
		this.holder = "agent";
		this.answer({ kind: "handed-back" });
		this.release();
		this.changed();
	}

	/** `Cmd+Q Cmd+T`: take over, or hand back. */
	toggle(): BrowserHolder {
		if (this.holder === "agent") this.takeOver();
		else this.handBack();
		return this.holder;
	}

	/** "Can't do it…": the ask is answered with the person's words, and the Agent has it again. */
	decline(words: string): void {
		if (this.askValue === undefined) return;
		this.holder = "agent";
		this.answer({ kind: "declined", words });
		this.release();
		this.changed();
	}

	/**
	 * Decline the ask Agent `agentId` made at `since`, and only that one —
	 * the person's 「できない」 on its `browser_handover` escalation, which
	 * must never answer a later ask. Answers whether it did.
	 */
	declineAsk(agentId: string, since: number, words: string): boolean {
		const ask = this.askValue;
		if (ask === undefined || ask.agentId !== agentId || ask.since !== since)
			return false;
		this.decline(words);
		return true;
	}

	/**
	 * `browser ask`: the browser is the person's at once, and this answers
	 * when they hand back or decline. One ask at a time per browser: a second
	 * is refused rather than queued, since the first is on screen.
	 */
	ask(text: string, agentId?: string): Promise<AskAnswer> {
		if (this.ended) throw new NotTheAgentsTurn(CLOSED_MESSAGE);
		if (this.askValue !== undefined)
			throw new NotTheAgentsTurn(
				"you are already waiting for the person in this browser.",
			);
		this.askValue = {
			text,
			since: this.now(),
			...(agentId === undefined ? {} : { agentId }),
		};
		this.holder = "person";
		this.changed();
		return new Promise((resolve) => {
			this.askAnswer = resolve;
		});
	}

	/**
	 * The asking command went away (interrupted, killed, its connection
	 * closed) or its Agent did: its question goes too, and its wait is
	 * answered. Only `agentId`'s own ask. The person keeps the browser —
	 * they may be in the middle of something — and hands it back when done.
	 */
	withdrawAsk(agentId: string): void {
		if (this.askValue === undefined || this.askValue.agentId !== agentId)
			return;
		this.answer({ kind: "withdrawn" });
		this.changed();
	}

	/**
	 * Agent `agentId` may not act any more (its grants went): its `ask` is
	 * answered and the browser is the Agents' again, as its ask had made it
	 * the person's; its held CDP commands are refused and its script stops.
	 * Another Agent's ask, the person's take-over and the pages are not
	 * touched.
	 */
	switchOff(agentId: string): void {
		if (this.askValue?.agentId === agentId) {
			this.answer({ kind: "switched-off" });
			this.holder = "agent";
		}
		this.release();
		for (const listener of [...(this.offListeners.get(agentId) ?? [])])
			listener();
		this.changed();
	}

	/**
	 * The Workspace closed: no Agent acts again, whatever waits on the
	 * person is answered, every script stops.
	 */
	end(): void {
		if (this.ended) return;
		this.ended = true;
		this.answer({ kind: "switched-off" });
		this.holder = "agent";
		this.release();
		for (const listeners of [...this.offListeners.values()])
			for (const listener of [...listeners]) listener();
		this.changed();
	}

	/** Hear Agent `agentId` switched off: a script of its running stops at once. */
	onSwitchedOff(agentId: string, listener: () => void): () => void {
		let listeners = this.offListeners.get(agentId);
		if (listeners === undefined) {
			listeners = new Set();
			this.offListeners.set(agentId, listeners);
		}
		listeners.add(listener);
		return () => {
			listeners.delete(listener);
			if (listeners.size === 0) this.offListeners.delete(agentId);
		};
	}

	connectionOpened(): void {
		this.connectionsValue += 1;
		this.changed();
	}

	connectionClosed(): void {
		this.connectionsValue = Math.max(0, this.connectionsValue - 1);
		this.changed();
	}

	/** Resolves once the Agent has the browser again (`browser wait --handed-back`). */
	handedBack(): Promise<void> {
		if (this.holder === "agent") return Promise.resolve();
		return new Promise((resolve) => this.waiters.push(resolve));
	}

	private answer(answer: AskAnswer): void {
		const resolve = this.askAnswer;
		this.askValue = undefined;
		this.askAnswer = undefined;
		resolve?.(answer);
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
		readonly agentId: string,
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
		return this.refused() ?? this.control.personRefusal();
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
	 * Run one command, held while the person has the browser — the CDP
	 * road. Rejects only when this Agent may not act.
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
	ask(text: string): Promise<AskAnswer> {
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
