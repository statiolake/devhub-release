/**
 * What "Try Again" on an app notice does, when it is more than starting the
 * App Shell page's projection over.
 *
 * An app notice's slot is its identity (`appFailureIdentity`: the
 * failure's code, nothing more), and the slot shows only its latest notice.
 * A request that failed into one (opening a workspace) knows how to be
 * asked again. The retry is held by the publication it failed into: the
 * identity and that publication's token, which the notice carries back with
 * its button. A later failure into the slot is a later publication, with a
 * button of its own; it does not take an earlier request's retry. The one
 * exception is a retry that fails again: it is offered under the latest
 * publication of its identity once its group has settled (below), even when
 * that is another failure's, because that notice's button is the only one
 * the slot still shows.
 *
 * Two requests that met the same publication (a failure each, published
 * once between them) are both its retries: its Try Again asks both again,
 * one after the other. They stay one group: those that fail again are
 * offered again together, under the latest publication of their identity,
 * once the last of them has settled, so the button the slot shows asks
 * every one of them. A run that never settles holds the group's buttons
 * for good, which says the truth: it is still being asked.
 *
 * A retry is offered only by a request that saw its own failure published
 * into the slot while it ran, so a refusal that was drawn somewhere else (an
 * Agent's pane) does not hang a retry on an unrelated notice of the same
 * code. (A retry that failed again, drawn, is the exception above: it was
 * drawn into this slot, and only the latest notice there is left to ask it
 * from.)
 *
 * A group being asked holds the button of the notice it was pressed on,
 * and of each notice one of its runs failed into, till the group settles:
 * pressed, that button does nothing (the request is being asked already,
 * and asking it twice is two opens), even when another group has offered
 * retries under that notice meanwhile; they wait for the press after. Two
 * groups can hold one notice; it is free once both have settled. A group
 * holds no other notice's: a press on another publication of the same code
 * runs that one's retries, or, with none, is the projection's.
 */

/** How many publications' retries are kept; the oldest go first. */
const KEPT = 32;

/** What a press of Try Again came to; see `NoticeRetries.retry`. */
export type RetryPress = "started" | "running" | "none";

/** A request that failed into a publication, and how to read its failures. */
interface Request {
	readonly ask: () => Promise<unknown>;
	readonly identityOf: (error: unknown) => string | undefined;
}

/** A publication's retries being asked: every key whose button they hold. */
interface Group {
	readonly keys: Set<string>;
}

function keyOf(identity: string, at: number): string {
	return `${identity}\0${String(at)}`;
}

export class NoticeRetries {
	/**
	 * `failedAgain`: a retry's own failure, which nobody is waiting on — to
	 * be drawn, unless it was drawn already.
	 */
	constructor(private readonly failedAgain: (error: unknown) => void) {}

	#clock = 0;
	readonly #publishedAt = new Map<string, number>();
	/** Each publication's retries, by `identity\0token`. */
	readonly #retries = new Map<string, Request[]>();
	/** The groups being asked, by each `identity\0token` they hold. */
	readonly #running = new Map<string, Set<Group>>();

	/**
	 * A failure was published into `identity`. Returns the publication's
	 * token, which the notice carries back with its Try Again, so a press on
	 * one publication is never taken for a press on another.
	 */
	published(identity: string): string {
		this.#clock += 1;
		this.#publishedAt.set(identity, this.#clock);
		return String(this.#clock);
	}

	/**
	 * Run `request`; when it fails into a notice published while it ran, that
	 * notice's Try Again runs it again (through here, so a second failure
	 * offers a third try). The failure is passed on either way.
	 */
	async attempt<T>(
		request: () => Promise<T>,
		identityOf: (error: unknown) => string | undefined,
	): Promise<T> {
		const started = this.#clock;
		try {
			return await request();
		} catch (error: unknown) {
			const drawn = this.#drawnSince(error, identityOf, started);
			if (drawn !== undefined)
				this.#offer(drawn.identity, drawn.at, [{ ask: request, identityOf }]);
			throw error;
		}
	}

	/**
	 * Try Again on `identity`, as published under `token`: `started` when
	 * that publication had retries, which are now running; `running` when
	 * they are running already, and the press is nothing; `none` when it is
	 * the projection's to start over.
	 */
	retry(identity: string | undefined, token: string | undefined): RetryPress {
		if (identity === undefined || token === undefined) return "none";
		const key = `${identity}\0${token}`;
		// Being asked already: retries offered under it meanwhile wait for
		// the press after, rather than run beside it.
		if (this.#running.has(key)) return "running";
		const runs = this.#retries.get(key);
		// A publication of the same code with no retry, pressed while
		// another's runs, is not held by it: nothing of its own to ask, so
		// the projection's.
		if (runs === undefined) return "none";
		this.#retries.delete(key);
		const group: Group = { keys: new Set() };
		this.#hold(group, key);
		void this.#oneAfterAnother(group, runs).catch((error: unknown) => {
			console.warn("[notices] a Try Again went wrong:", error);
		});
		return "started";
	}

	/**
	 * A publication's retries, each started once the one before has
	 * settled: two opens asked in the same tick would each read the
	 * selection the other is about to move. Each run's failure is its own:
	 * the next run starts all the same. Those drawn again are offered again
	 * together once the last has settled.
	 */
	async #oneAfterAnother(
		group: Group,
		runs: readonly Request[],
	): Promise<void> {
		const again = new Map<string, Request[]>();
		for (const request of runs) {
			const started = this.#clock;
			try {
				await request.ask();
			} catch (error: unknown) {
				try {
					const drawn = this.#drawnSince(error, request.identityOf, started);
					if (drawn !== undefined) {
						again.set(drawn.identity, [
							...(again.get(drawn.identity) ?? []),
							request,
						]);
						// Its notice is the group's till the group settles.
						this.#hold(group, keyOf(drawn.identity, drawn.at));
					}
				} catch (wrong: unknown) {
					console.warn("[notices] a Try Again's failure went unread:", wrong);
				}
				try {
					this.failedAgain(error);
				} catch (wrong: unknown) {
					console.warn("[notices] a Try Again's failure went unsaid:", wrong);
				}
			}
		}
		for (const key of group.keys) {
			const holders = this.#running.get(key);
			holders?.delete(group);
			if (holders?.size === 0) this.#running.delete(key);
		}
		for (const [identity, requests] of again)
			this.#offer(identity, this.#publishedAt.get(identity) ?? 0, requests);
	}

	/** `group` holds `key`'s button till it settles. */
	#hold(group: Group, key: string): void {
		group.keys.add(key);
		const holders = this.#running.get(key) ?? new Set<Group>();
		holders.add(group);
		this.#running.set(key, holders);
	}

	/** Where `error` was published, if it was since `started`. */
	#drawnSince(
		error: unknown,
		identityOf: (error: unknown) => string | undefined,
		started: number,
	): { identity: string; at: number } | undefined {
		const identity = identityOf(error);
		if (identity === undefined) return undefined;
		const at = this.#publishedAt.get(identity) ?? 0;
		return at > started ? { identity, at } : undefined;
	}

	/** `requests` are the retries of `identity`'s publication `at`. */
	#offer(identity: string, at: number, requests: readonly Request[]): void {
		const key = keyOf(identity, at);
		this.#retries.set(key, [...(this.#retries.get(key) ?? []), ...requests]);
		for (const old of this.#retries.keys()) {
			if (this.#retries.size <= KEPT) break;
			this.#retries.delete(old);
		}
	}
}
