/**
 * What GitHub says of an Issue or a pull request, kept once, by its key.
 *
 * Two askers read the same items for reasons of their own: the Workspaces'
 * branches (`branchReadings.ts`) and the Orchestrator's source
 * (`orchestrator/githubItems.ts`). Each sends its own requests, at its own
 * pace, and says here what it learned of an item; what either shows of one is
 * read from here. So one that learns a pull request was merged says it for
 * both. This module asks GitHub nothing.
 *
 * **Part by part, the newest asked wins.** An item's parts are read by
 * different requests, so each has a moment of its own: when it was *asked*,
 * for of two answers the one asked later is the newer, whichever came first.
 *
 * **How old an answer may be is the asker's to say** (`isDue`): REST is asked
 * whether an item moved, at no cost, and what only GraphQL says of it is
 * asked again once it moved or is older than the asker trusts.
 */

import { sameJson } from "../../model/jsonValue.js";
import {
	type GitHubItem,
	itemId,
	type ItemBoards,
	type ItemSummary,
	type PullSummary,
	type GitHubItemId,
} from "../../model/github.js";
import { Listeners } from "../../model/listeners.js";
import { HOUR_MS } from "../../model/clock.js";

/** The parts of what GitHub says of an item, by the requests that read them. */
interface ItemParts {
	readonly summary: ItemSummary;
	readonly pull: PullSummary;
	readonly boards: ItemBoards;
}

type PartName = keyof ItemParts;

/** What of an item is asked of GraphQL, each part when it is due (`isDue`). */
export type AskedPart = "pull" | "boards";

/** What GitHub said of something, and when that was asked (ms since the epoch). */
export interface DatedPart<T> {
	readonly said: T;
	readonly at: number;
}

/** What is known of an item now. A part nobody has read yet is absent. */
export type ItemKnown = {
	readonly [Name in PartName]?: DatedPart<ItemParts[Name]>;
};

/** What one answer said of one item. */
export type ItemLearned = {
	readonly item: GitHubItem;
	/** When GitHub was asked. */
	readonly at: number;
	/**
	 * What identifies the state REST showed the item in just before
	 * (`isDue`). Absent: whoever asked did not ask REST.
	 */
	readonly stamp?: string;
} & { readonly [Name in PartName]?: ItemParts[Name] };

/** What one of those who ask GitHub about items is handed. */
export interface ItemAsker {
	/** What is known of `item`, whoever learned it. */
	now(item: GitHubItem): ItemKnown;
	/**
	 * Whether `part` is to be asked about: never was, REST shows the item in
	 * another state than the one it was read in (`stamp`), or it is older than
	 * is trusted.
	 */
	isDue(
		item: GitHubItem,
		part: AskedPart,
		how: {
			readonly stamp: string;
			readonly trustedMs: number;
			readonly now: number;
		},
	): boolean;
	/** One answer's worth of what was learned: the other askers hear of it once. */
	learn(learned: readonly ItemLearned[]): void;
}

const PARTS = ["summary", "pull", "boards"] as const;

/** One nobody reads or learns of for this long is let go: no asker is about it any more. */
const KEPT_IDLE_MS = HOUR_MS;

interface Kept {
	parts: ItemKnown;
	/** The state REST showed the item in when each part was last read beside it. */
	readonly stamps: Partial<Record<PartName, string>>;
	usedAt: number;
}

export class GitHubItemKeeper {
	readonly #items = new Map<GitHubItemId, Kept>();
	readonly #heard = new Listeners<(keys: ReadonlySet<GitHubItemId>) => void>();
	readonly #now: () => number;

	constructor(now: () => number = Date.now) {
		this.#now = now;
	}

	/**
	 * Somebody who asks GitHub about items. `heard` is called with the keys
	 * (`itemId`) of the items another asker has just learned something new of.
	 */
	asker(heard: (keys: ReadonlySet<GitHubItemId>) => void): ItemAsker {
		this.#heard.add(heard);
		return {
			now: (item) => this.#known(item)?.parts ?? {},
			isDue: (item, part, { stamp, trustedMs, now }) => {
				const kept = this.#known(item);
				const known = kept?.parts[part];
				return (
					known === undefined ||
					kept?.stamps[part] !== stamp ||
					now - known.at >= trustedMs
				);
			},
			learn: (learned) => {
				const changed = new Set<GitHubItemId>();
				for (const one of learned) {
					const key = itemId(one.item);
					if (this.#learn(key, one)) changed.add(key);
				}
				this.#letGo();
				if (changed.size === 0) return;
				this.#heard.each((other) => {
					if (other !== heard) other(changed);
				});
			},
		};
	}

	#known(item: GitHubItem): Kept | undefined {
		const kept = this.#items.get(itemId(item));
		if (kept !== undefined) kept.usedAt = this.#now();
		return kept;
	}

	/** Whether any of it is new. */
	#learn(key: GitHubItemId, learned: ItemLearned): boolean {
		const kept = this.#items.get(key) ?? {
			parts: {},
			stamps: {},
			usedAt: 0,
		};
		kept.usedAt = this.#now();
		this.#items.set(key, kept);
		let changed = false;
		for (const name of PARTS) {
			const said = learned[name];
			if (said === undefined) continue;
			// Also where a later answer is kept: it says at least as much of the
			// state REST showed before this one was asked.
			if (learned.stamp !== undefined) kept.stamps[name] = learned.stamp;
			const known = kept.parts[name];
			if (known !== undefined && known.at > learned.at) continue;
			if (name === "summary" && isUndone(kept.parts.summary, learned)) continue;
			changed ||= !sameJson(known?.said, said);
			kept.parts = { ...kept.parts, [name]: { said, at: learned.at } };
		}
		return changed;
	}

	#letGo(): void {
		const now = this.#now();
		for (const [key, kept] of this.#items)
			if (now - kept.usedAt >= KEPT_IDLE_MS) this.#items.delete(key);
	}
}

/**
 * Whether `learned` says a merged pull request is not: nothing undoes a merge,
 * and GitHub's lists run some seconds behind the pull request itself.
 */
function isUndone(
	known: DatedPart<ItemSummary> | undefined,
	learned: ItemLearned,
): boolean {
	return known?.said.state === "merged" && learned.summary?.state !== "merged";
}
