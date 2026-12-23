/**
 * How GitHub stands, as the pages and the command line read it: the polling of
 * the orchestrator's items (`GitHubItemSource`), and how every request DevHub
 * makes of GitHub's APIs left them, the Workspace watcher's too.
 *
 * It moves with each request, which nothing else DevHub shows does: so it is
 * told by itself, and what reads the items is told apart.
 */

import { gitHubBudgets } from "./githubHttp.js";
import {
	type GitHubStatusWire,
	ORCHESTRATOR_BOARD_CALLS,
} from "../../ipc/orchestratorBoard.js";
import type { GitHubItemSource } from "../orchestrator/githubItems.js";
import { changed } from "../pageStates.js";

export class GitHubStatus {
	readonly #items: Pick<GitHubItemSource, "state">;
	/** The telling a request's end asked for, pending. */
	#due: ReturnType<typeof setTimeout> | undefined;

	constructor(items: Pick<GitHubItemSource, "state">) {
		this.#items = items;
	}

	/**
	 * As it is now. Raw times: what is stale is judged when it is shown
	 * (`model/githubBudget.ts`), not when it was told.
	 */
	wire(): GitHubStatusWire {
		const {
			mode,
			running: _running,
			projects,
			nextAt,
			...items
		} = this.#items.state();
		return {
			...items,
			state: mode,
			...(nextAt === undefined || mode !== "active" ? {} : { nextAt }),
			apis: gitHubBudgets(),
			boards: projects,
		};
	}

	/** It may have moved. */
	publish(): void {
		changed(ORCHESTRATOR_BOARD_CALLS.onGitHubStatus);
	}

	/** A request ended: told within a second, once for all that end in it. */
	publishSoon(): void {
		this.#due ??= setTimeout(() => {
			this.#due = undefined;
			this.publish();
		}, 1000);
	}

	/** Nothing is told for a request that ended, any more. */
	stop(): void {
		clearTimeout(this.#due);
		this.#due = undefined;
	}
}
