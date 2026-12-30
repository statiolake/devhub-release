/**
 * How GitHub stands, as the pages and the command line read it
 * (`docs/orchestrator.md`, "The GitHub card"). It moves with each request,
 * which nothing else DevHub shows does, so it is told by itself.
 */

import type { GitHubStanding } from "../../model/githubHealth.js";
import { gitHubBudgets } from "./githubHttp.js";
import { ORCHESTRATOR_BOARD_CALLS } from "../../ipc/orchestratorBoard.js";
import type { GitHubItemSource } from "../orchestrator/githubItems.js";
import { changed } from "../pageStates.js";

export class GitHubStatus {
	readonly #items: Pick<GitHubItemSource, "state">;
	#due: ReturnType<typeof setTimeout> | undefined;

	constructor(items: Pick<GitHubItemSource, "state">) {
		this.#items = items;
	}

	/** Raw times: what they are worth is judged where they are shown. */
	standing(): GitHubStanding {
		return { ...this.#items.state(), apis: gitHubBudgets() };
	}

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

	stop(): void {
		clearTimeout(this.#due);
		this.#due = undefined;
	}
}
