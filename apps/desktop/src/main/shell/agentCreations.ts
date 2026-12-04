/**
 * One agent created at a time, whoever asks (a fork, `agent new`, a resume,
 * a reopen), each saying what the session it makes is for.
 *
 * A creator finds its agent as the one that appeared since it began, and a
 * profile resolves asynchronously: with two creations in flight each could
 * take the other's agent (a fork read as a task's worker, bound to it). And
 * the agent's launch reads what it is for (`DEVHUB_CONTEXT`) before the
 * agent is in the model — its launch is what puts it there — so that is
 * found here, by the creation running now, never by looking for the agent
 * among the model's (the sim's F5: the router, every fork and members
 * started together were launched with none).
 */

import type { SessionContext } from "../orchestrator/sessionContext.js";

export class AgentCreations {
	#chain: Promise<unknown> = Promise.resolve();
	#running:
		| {
				readonly before: ReadonlySet<string>;
				readonly context: SessionContext | undefined;
		  }
		| undefined;

	/** `agents`: every agent there now, launching ones included. */
	constructor(private readonly agents: () => ReadonlySet<string>) {}

	/**
	 * Run `create` once every creation before it is done; `context`: what
	 * the agent it makes is for.
	 */
	run<T>(create: () => Promise<T>, context?: SessionContext): Promise<T> {
		const run = this.#chain.then(async () => {
			this.#running = { before: this.agents(), context };
			try {
				return await create();
			} finally {
				this.#running = undefined;
			}
		});
		this.#chain = run.catch(() => undefined);
		return run;
	}

	/**
	 * The creation running now, when `agentId` is the agent it makes (not
	 * there when it began); undefined otherwise.
	 */
	of(
		agentId: string,
	): { readonly context: SessionContext | undefined } | undefined {
		const running = this.#running;
		return running !== undefined && !running.before.has(agentId)
			? running
			: undefined;
	}
}
