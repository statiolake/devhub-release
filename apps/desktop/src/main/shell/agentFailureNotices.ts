/**
 * A failure about one Agent, as the toast that says it: the Agent's own
 * (`AgentWire.failure`), and a message DevHub queued for it that it could not
 * send (`AgentWire.injection.lastResult`).
 *
 * The fact is the Agent's (`AgentWire.failure`, which the next reading of
 * the Agent retires and nothing else); this is only how it is said, and which
 * buttons go with it. Level-triggered, like every keyed notice: one toast per
 * Agent and failure code while the snapshot says it, updated in place while
 * its words move, resolved when the snapshot stops saying it. The pane keeps
 * one line saying why it stopped (`AgentPane`): that is the state of that
 * place, not news.
 *
 * A machine waiting on its Tailscale sign-in is not said here: that is the
 * machine's notice (`tailscaleSignInNotice.ts`), one per machine whatever
 * Agents wait on it, and their starts go on once it is answered.
 */

import type { AgentWire, AgentFailureStateWire } from "../../ipc/appShell.js";
import { agentFailureSummary } from "../../model/agentFailureWords.js";
import { agentRestart, presentationsFor } from "../../model/domain.js";
import type { Notice, NoticeAction } from "./noticeBoard.js";

/**
 * Why a Claude Agent on its Agent SDK backend cannot continue in the
 * terminal: Claude Code's terminal runs on the subscription, which is out
 * while the Agent is on the API key (`docs/claude-billing.md`).
 */
export const ON_SDK_TERMINAL =
	"このエージェントが API キーで動いている間はできません: Claude Code のターミナルはサブスクリプションで動き、それはリセットまで上限に達しています。";

/** The failures of a conversation DevHub cannot follow: carried on in a terminal. */
const CONTINUED_IN_TERMINAL: ReadonlySet<AgentFailureStateWire["code"]> =
	new Set([
		"conversation_host_lost",
		"conversation_protocol_mismatch",
		"conversation_refused",
		"conversation_failed",
	]);

/** What the buttons do, in main. Each says its own failure by rejecting. */
export interface AgentFailureButtons {
	/** Go to the Agent: the place the notice is about. */
	readonly show: (agentId: string) => unknown;
	/** The conversation followed again (`AgentConversation.followAgain`). */
	readonly followAgain: (agentId: string) => Promise<unknown>;
	/** Sign in again and start again (`retry_agent_start`). */
	readonly startAgain: (agentId: string) => Promise<unknown>;
	/** Restart Session, the Sidebar's (`restart_agent`). */
	readonly restart: (agentId: string) => Promise<unknown>;
	/** A terminal Agent from the same profile, where the CLI signs in. */
	readonly openTerminal: (agent: AgentWire) => Promise<unknown>;
	/** The conversation carried on in a terminal, resuming its session. */
	readonly continueInTerminal: (agentId: string) => Promise<unknown>;
}

export interface AgentFailureNoticesOptions {
	readonly report: (notice: Notice) => number;
	readonly resolve: (key: string) => void;
	readonly buttons: AgentFailureButtons;
}

/** The key of one Agent's failure, by its code. */
export function agentFailureKey(
	agentId: string,
	failure: AgentFailureStateWire,
): string {
	return `agent-failure:${agentId}:${failure.code}`;
}

/** The toast for one Agent's failure, or nothing where another notice says it. */
export function agentFailureNotice(
	agent: AgentWire,
	failure: AgentFailureStateWire,
	buttons: AgentFailureButtons,
): (Notice & { readonly key: string }) | undefined {
	if (failure.code === "machine_sign_in" && failure.signIn?.state !== "failed")
		return undefined;
	const id = agent.id;
	const actions: NoticeAction[] = [];
	// The primary action first: Retry or Try again, never both
	// (`agentRestart` refuses a conversation that stopped, the only failure
	// following again is offered for).
	if (failure.code === "machine_sign_in" || failure.notStarted === true)
		actions.push({ label: "再試行", run: () => buttons.startAgain(id) });
	else if (failure.retryable === true)
		actions.push({ label: "再試行", run: () => buttons.followAgain(id) });
	else if (
		agent.presentation === "gui" &&
		agent.controlState.kind === "running" &&
		agentRestart(agent).kind === "available"
	)
		// A terminal Agent's failures are DevHub's with its tmux pane, not its
		// CLI's: starting the CLI again in the pane is no answer to them.
		actions.push({ label: "再試行", run: () => buttons.restart(id) });
	// The way out (design §6.1): the Agent's own CLI in a terminal — where
	// its profile can be one (an `acp` profile's command is the agent's
	// protocol server, which draws no screen to sign in on).
	switch (failure.code) {
		case "conversation_not_signed_in":
			if (presentationsFor(agent.profileKind).includes("tui"))
				actions.push({
					label: "ターミナルを開いてサインイン",
					run: () => buttons.openTerminal(agent),
				});
			break;
		default:
			if (
				CONTINUED_IN_TERMINAL.has(failure.code) &&
				agent.billingVia !== "api_switch"
			)
				actions.push({
					label: "ターミナルで続ける",
					run: () => buttons.continueInTerminal(id),
				});
			break;
	}
	const said = failure.detail?.trim();
	const why =
		failure.signIn?.state === "failed" ? failure.signIn.reason : undefined;
	// The way out it would have, and why it is not offered.
	const noWayOut =
		agent.billingVia !== "api_switch" ||
		!CONTINUED_IN_TERMINAL.has(failure.code)
			? undefined
			: `ターミナルで続ける: ${ON_SDK_TERMINAL}`;
	const detail = [said, why, noWayOut].filter(
		(part): part is string => part !== undefined && part.length > 0,
	);
	// Which Agent is a place to go to, the first button; the remedy is the
	// notice's own answer, the last.
	return {
		key: agentFailureKey(id, failure),
		summary: agentFailureSummary(failure.code),
		...(detail.length === 0 ? {} : { detail: detail.join("\n") }),
		actions: [
			{
				label: `${agent.displayName} を表示`,
				keeps: true,
				run: () => buttons.show(id),
			},
			...actions,
		],
	};
}

/** The key of the toast saying a message DevHub queued could not be sent. */
export function injectionFailureKey(agentId: string): string {
	return `inject:${agentId}`;
}

/**
 * The toast for a message DevHub queued for this Agent that it could not
 * send, while that is the last thing its queue has to say: it stays queued
 * and goes when the Agent is next ready, and the next ending (sent,
 * cancelled) or a new message queued retires it. What waits stays in the
 * pane's corner (`InjectionStatus`): that is the state of that place.
 */
export function injectionFailureNotice(
	agent: AgentWire,
): (Notice & { readonly key: string }) | undefined {
	const result = agent.injection.lastResult;
	if (result?.kind !== "failed") return undefined;
	return {
		key: injectionFailureKey(agent.id),
		summary: `${agent.displayName} へのメッセージを送信できませんでした。`,
		detail: "キューに残っています。エージェントの準備ができたら送信します。",
		technical: result.reason,
	};
}

/**
 * Keeps one toast per failure about an Agent, from the snapshot: `observe`
 * after every change of the projection.
 */
export class AgentFailureNotices {
	/** The toasts standing, by key: what each last said. */
	readonly #standing = new Map<string, string>();
	readonly #o: AgentFailureNoticesOptions;

	constructor(options: AgentFailureNoticesOptions) {
		this.#o = options;
	}

	observe(agents: Iterable<AgentWire>): void {
		const now = new Map<string, Notice>();
		for (const agent of agents) {
			const failure =
				agent.failure === undefined
					? undefined
					: agentFailureNotice(agent, agent.failure, this.#o.buttons);
			if (failure !== undefined) now.set(failure.key, failure);
			const injection = injectionFailureNotice(agent);
			if (injection !== undefined) now.set(injection.key, injection);
		}
		for (const key of [...this.#standing.keys()]) {
			if (now.has(key)) continue;
			this.#o.resolve(key);
			this.#standing.delete(key);
		}
		for (const [key, notice] of now) {
			// Said again only when its words or its buttons moved: a snapshot
			// that says the same is not news.
			const said = JSON.stringify([
				notice.summary,
				notice.detail,
				notice.actions?.map((action) => action.label),
			]);
			if (this.#standing.get(key) === said) continue;
			this.#o.report(notice);
			this.#standing.set(key, said);
		}
	}
}
