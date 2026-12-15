/**
 * Who has an Agent's browser: the Agent, or the person (`docs/browser.md`,
 * "Take-over and hand-back").
 *
 * The rule is the person's input first. There is no lock for the person to
 * break: a key or a press of theirs in the page while the Agent drives is a
 * take-over, as is `Cmd+Q Cmd+T` or the pane's button. From then until they hand
 * back, the CLI refuses the Agent's verbs and the CDP endpoint holds its
 * commands. An Agent that needs the person (`browser ask`) hands the browser
 * over itself and waits for the hand-back.
 *
 * Switched off is apart from both: Agents' access to DevHub's browser is
 * off (the default — each Workspace has its own switch, off when DevHub
 * starts and for a new Workspace, kept nowhere — and the person's switch in
 * the page host's tab row and the command line),
 * so no Agent may act at all — a command in flight stops at its next step,
 * a held CDP command is refused, an `ask` is answered. Nothing else changes:
 * the tabs, their pages and their sessions stay exactly as they are, and the
 * person goes on using them (`docs/browser.md`, "On and off").
 */

import { browserModeLabel } from "../../model/browserModes.js";

/** How long after an Agent's last action the pane still says it is driving. */
export const DRIVING_LINGER_MS = 2_000;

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
	/** Agents' access is switched off. */
	readonly off: boolean;
	/** An Agent action in flight, or answered under `DRIVING_LINGER_MS` ago. */
	readonly driving: boolean;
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

/** What an Agent is told while the browser is off for Agents. */
export const OFF_MESSAGE = `the person has this workspace's browser switched off for agents (its mode is ${browserModeLabel("off")}): it accepts nothing from an agent until they choose ${browserModeLabel("full")} or ${browserModeLabel("secret")} for this workspace (the choices at the right of the status bar while a browser pane has the keys, or 'Toggle Agent Browser Control' in the command palette, with this workspace current). Each workspace has its own mode, and each starts as the settings' [browser] mode says (${browserModeLabel("off")} unless set).`;

export class BrowserControl {
	private holder: BrowserHolder = "agent";
	private askValue: BrowserAsk | undefined;
	private askAnswer: ((answer: AskAnswer) => void) | undefined;
	private offValue = true;
	private inFlight = 0;
	private lastActionAt = 0;
	private lastActionValue: string | undefined;
	private connectionsValue = 0;
	private waiters: Array<() => void> = [];
	private lingerTimer: ReturnType<typeof setTimeout> | undefined;
	private readonly changed: () => void;
	private readonly now: () => number;
	private readonly offListeners = new Set<() => void>();

	constructor(
		changed: () => void,
		options: { readonly on?: boolean; readonly now?: () => number } = {},
	) {
		this.changed = changed;
		this.now = options.now ?? Date.now;
		this.offValue = options.on !== true;
	}

	state(): BrowserControlState {
		return {
			holder: this.holder,
			...(this.askValue === undefined ? {} : { ask: this.askValue }),
			off: this.offValue,
			driving: this.driving(),
			...(this.lastActionValue === undefined
				? {}
				: { lastAction: this.lastActionValue }),
			connections: this.connectionsValue,
		};
	}

	private driving(): boolean {
		if (this.offValue || this.holder === "person") return false;
		return (
			this.inFlight > 0 || this.now() - this.lastActionAt < DRIVING_LINGER_MS
		);
	}

	/**
	 * Why an Agent may not act now, or nothing when it may. Said to it as the
	 * CLI's refusal.
	 */
	refusal(): string | undefined {
		if (this.offValue) return OFF_MESSAGE;
		if (this.holder === "person")
			return this.askValue === undefined
				? "the person has the browser: they took over. 'devhub --tell browser wait --handed-back' waits until they hand it back."
				: "the person has the browser: you asked them. 'devhub --tell browser wait --handed-back' waits until they hand it back.";
		return undefined;
	}

	/**
	 * Run one Agent action. Refused (`NotTheAgentsTurn`) while the person has
	 * the browser or it is switched off for Agents — the CLI's road.
	 */
	async act<T>(label: string, action: () => Promise<T>): Promise<T> {
		const refusal = this.refusal();
		if (refusal !== undefined) throw new NotTheAgentsTurn(refusal);
		return this.running(label, action);
	}

	/**
	 * Run one Agent command, held until the Agent may act — the CDP road.
	 * Rejects only when switched off for Agents.
	 */
	async held<T>(label: string, action: () => Promise<T>): Promise<T> {
		while (this.holder === "person" && !this.offValue) {
			await new Promise<void>((resolve) => this.waiters.push(resolve));
		}
		if (this.offValue) throw new NotTheAgentsTurn(OFF_MESSAGE);
		return this.running(label, action);
	}

	private async running<T>(
		label: string,
		action: () => Promise<T>,
	): Promise<T> {
		this.inFlight += 1;
		this.lastActionValue = label;
		if (this.inFlight === 1) this.changed();
		try {
			return await action();
		} finally {
			this.inFlight -= 1;
			this.lastActionAt = this.now();
			this.scheduleLinger();
		}
	}

	private scheduleLinger(): void {
		if (this.lingerTimer !== undefined) clearTimeout(this.lingerTimer);
		this.lingerTimer = setTimeout(() => {
			this.lingerTimer = undefined;
			this.changed();
		}, DRIVING_LINGER_MS + 20);
		this.lingerTimer.unref?.();
	}

	/**
	 * The person pressed or typed in the page. A take-over when the Agent is
	 * driving; nothing otherwise. Answers whether it took over.
	 */
	personInput(): boolean {
		if (!this.driving()) return false;
		this.takeOver();
		return true;
	}

	/** `Cmd+Q Cmd+T` or the button, with the Agent holding the browser. */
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
		if (this.offValue) throw new NotTheAgentsTurn(OFF_MESSAGE);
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
	 * Switch Agents' access off: refused from now on, and whatever waits on
	 * the person (an `ask`, held CDP commands) is answered at once. The
	 * pages are not touched.
	 */
	switchOff(): void {
		if (this.offValue) return;
		this.offValue = true;
		this.answer({ kind: "switched-off" });
		this.holder = "agent";
		this.release();
		for (const listener of [...this.offListeners]) listener();
		this.changed();
	}

	/** Hear the browser switched off for Agents: a script running stops at once. */
	onSwitchedOff(listener: () => void): () => void {
		this.offListeners.add(listener);
		return () => this.offListeners.delete(listener);
	}

	switchOn(): void {
		if (!this.offValue) return;
		this.offValue = false;
		this.changed();
	}

	isOff(): boolean {
		return this.offValue;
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
