/**
 * Noticing a checkout instead of asking about one: git writes `HEAD`, and the
 * filesystem says so. Read on a clock, it would be a `git` forked for every
 * Workspace, again and again, to learn that nothing moved.
 *
 * A slow safety poll stays behind the watcher, so an event that never arrives
 * costs that poll's interval of staleness, not a branch name that is wrong
 * forever. A watcher that could not be armed says so rather than quietly
 * becoming a poll nobody knows they are running.
 *
 * What is watched is the git directory and its `refs/`, not the working tree.
 * `HEAD` and `packed-refs` are direct children of the git directory, `refs/`
 * holds the loose ones, and none of them move when somebody merely edits a
 * file, where a working tree being built would fire thousands of times for a
 * branch that never changed.
 */

import { clamp } from "../../model/clamp.js";
import type { WorkspaceId } from "../../model/ids.js";
import { activityCounters, COUNTER } from "../diagnostics/counters.js";
import type { FolderWatch } from "../runtime/followedFolder.js";
import type { Runtime } from "../runtime/runtime.js";
import { failureText } from "../../model/failure.js";

/**
 * How long after the last filesystem event the branch is read. A single
 * checkout is a handful of writes in a few milliseconds, and reading once at
 * the end of them is one `git` instead of five.
 */
export const HEAD_DEBOUNCE_MS = 250;

/**
 * The longest a burst of events may hold the read off: a `git fetch` on a large
 * repository writes for seconds. A checkout is on screen within a second by
 * this.
 */
export const HEAD_DEBOUNCE_CEILING_MS = 1000;

export interface WatchedRepository {
	readonly key: WorkspaceId;
	/** The root of the checkout, not its `.git`. */
	readonly worktree: string;
	readonly runtime: Runtime;
}

/**
 * Why one checkout is not being watched: what the notice about it is told with
 * (`repositoryStatus.ts`).
 */
export interface WatchFailure
	extends Pick<WatchedRepository, "key" | "worktree"> {
	readonly reason: string;
}

interface Armed extends Pick<WatchedRepository, "worktree"> {
	readonly watcher: FolderWatch;
}

export class HeadWatcher {
	readonly #armed = new Map<WorkspaceId, Armed>();
	readonly #failures = new Map<WorkspaceId, WatchFailure>();
	readonly #onChange: () => void;
	readonly #onFailures: () => void;
	#timer: ReturnType<typeof setTimeout> | undefined;
	#burstStartedAt: number | undefined;
	#stopped = false;

	/** `onFailures`: `failures` is no longer what it was, outside of an `arm`. */
	constructor(onChange: () => void, onFailures: () => void) {
		this.#onChange = onChange;
		this.#onFailures = onFailures;
	}

	/**
	 * Watch exactly these checkouts. One already armed under the same key and
	 * worktree is left alone: re-arming it would take a window in which a checkout
	 * goes unseen.
	 */
	async arm(repositories: readonly WatchedRepository[]): Promise<void> {
		if (this.#stopped) return;
		const wanted = new Map(
			repositories.map((repository) => [repository.key, repository]),
		);
		for (const [key, armed] of [...this.#armed]) {
			if (wanted.get(key)?.worktree === armed.worktree) continue;
			this.#close(key);
		}
		for (const [key, repository] of wanted) {
			if (this.#armed.has(key)) continue;
			this.#failures.delete(key);
			try {
				this.#armed.set(key, {
					worktree: repository.worktree,
					watcher: await repository.runtime.watchGitDirectory(
						repository.worktree,
						() => this.#touched(),
						(failure) => {
							this.#troubled(repository, failure);
							this.#onFailures();
						},
					),
				});
				activityCounters.record(COUNTER.repositoryHeadWatch);
			} catch (error: unknown) {
				// Said by whoever asks (`failures`).
				this.#troubled(repository, error);
			}
		}
	}

	/** `undefined`: it is followed. */
	#troubled({ key, worktree }: WatchedRepository, failure: unknown): void {
		if (failure === undefined) {
			this.#failures.delete(key);
			return;
		}
		activityCounters.record(COUNTER.repositoryHeadWatchFailed);
		this.#failures.set(key, { key, worktree, reason: failureText(failure) });
	}

	failures(): readonly WatchFailure[] {
		return [...this.#failures.values()];
	}

	get armedCount(): number {
		return this.#armed.size;
	}

	stop(): void {
		this.#stopped = true;
		for (const key of [...this.#armed.keys()]) this.#close(key);
		if (this.#timer) {
			clearTimeout(this.#timer);
			this.#timer = undefined;
		}
		this.#burstStartedAt = undefined;
	}

	#close(key: WorkspaceId): void {
		const armed = this.#armed.get(key);
		if (!armed) return;
		armed.watcher.close();
		this.#armed.delete(key);
	}

	#touched(): void {
		if (this.#stopped) return;
		const now = Date.now();
		this.#burstStartedAt ??= now;
		const wait = clamp(
			this.#burstStartedAt + HEAD_DEBOUNCE_CEILING_MS - now,
			0,
			HEAD_DEBOUNCE_MS,
		);
		if (this.#timer) clearTimeout(this.#timer);
		this.#timer = setTimeout(() => {
			this.#timer = undefined;
			this.#burstStartedAt = undefined;
			this.#onChange();
		}, wait);
	}
}
