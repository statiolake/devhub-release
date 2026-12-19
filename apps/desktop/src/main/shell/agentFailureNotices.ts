/**
 * A message DevHub queued for one Agent that it could not send
 * (`AgentWire.injection.lastResult`), as the toast that says it.
 *
 * The Agent's own failure (`AgentWire.failure`) is not said here: it is the
 * trouble of that Agent's page, its page notice (`model/agentFailureNotice.ts`,
 * `docs/page-notices.md`).
 *
 * Level-triggered, like every keyed notice: one toast per Agent while the
 * snapshot says it, updated in place while its words move, resolved when the
 * snapshot stops saying it.
 */

import type { AgentWire } from "../../ipc/appShell.js";
import type { Notice } from "./noticeBoard.js";

export interface AgentFailureNoticesOptions {
	readonly report: (notice: Notice) => number;
	readonly resolve: (key: string) => void;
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
 * Keeps one toast per message an Agent could not be sent, from the
 * snapshot: `observe` after every change of the projection.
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
