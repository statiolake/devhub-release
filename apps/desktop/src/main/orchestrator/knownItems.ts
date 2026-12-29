/**
 * What is known of GitHub's items, whichever way each was read: the last
 * complete search, the linked items read by URL, the ones read again because
 * REST saw them move, the cards read on demand, and the pull requests'
 * details — with when each was read, for the newest word on an item is told
 * by it. It answers which items there are and what each is now (`items`), and
 * what of them is not read. When GitHub is asked, and what of, is
 * `githubItems.ts`'s: it hands in what it read (`took…`).
 *
 * What an item is by GitHub's word is kept once for all who read it
 * (`main/shell/githubItemKeeper.ts`): what is taken in here is told there,
 * and what others learned there since stands over it (`itemAhead.ts`) in
 * what `items` gives. Which items there are, and what is to be asked again,
 * follow this source's own readings alone.
 */

import { isWebUrl } from "../../model/outsideLinks.js";
import { projectKey, sameProject } from "../../model/projectRef.js";
import {
	type GitHubItem,
	gitHubItemKey,
	isItemOpen,
	type ItemBoard,
	type KnownItem,
	linkKey,
	isOpenAndMine,
} from "../../model/github.js";
import type { ItemAsker, ItemLearned } from "../shell/githubItemKeeper.js";
import { type GitHubReading, type PullReading } from "./githubReading.js";
import type { RestSignals } from "./githubFreshness.js";
import { itemAhead } from "./itemAhead.js";

/**
 * What a search did not give, where GitHub counted more than it gave (a
 * search gives 1,000 at the most). Not in such an answer is not gone: only a
 * reading of the item itself says that.
 */
interface NotGiven {
	/** How many. */
	readonly count: number;
	/** The ones known before the search that it did not give, as last read. */
	readonly kept: readonly KnownItem[];
}

export interface KnownItemsPorts {
	/** What GitHub says of each item, whoever read it. */
	readonly items: Pick<ItemAsker, "now" | "learn">;
	/** The registered Projects now, the ones that name one. */
	readonly boards: () => readonly string[];
	/** The item URLs managed agents and tasks are linked to now. */
	readonly linked: () => readonly string[];
	/** Whether a complete pass has been read since `forget`. */
	readonly passed: () => boolean;
	/** What REST says of an item beyond its reading (`RestSignals`). */
	readonly signals: (item: GitHubItem) => RestSignals;
}

export class KnownItems {
	/** Who the token is, as GitHub answered the passes; the poller says when it changes. */
	viewer: string | undefined;
	/** Who the token is, as the last on-demand read was answered. */
	#onDemandViewer: string | undefined;
	/** The last complete search: the population's candidates (`found`). */
	#complete: readonly KnownItem[] | undefined;
	/**
	 * The registered Projects `#complete` was read under (`projectsKey`):
	 * its items' Projects are filtered by them, so it holds for those alone.
	 */
	#completeFor: string | undefined;
	/** What that search did not give; undefined when it gave all it counted. */
	#notGiven: NotGiven | undefined;
	/** Linked items read by URL, by their URL key. */
	#linkedItems = new Map<string, KnownItem>();
	/**
	 * Items read again because REST saw them move (`refresh`), by URL key:
	 * the latest word on them until a pass reads them again.
	 */
	#refreshed = new Map<string, KnownItem>();
	/**
	 * Cards read on demand (`readNow`), by URL key: the latest word on them
	 * until a pass reads them again (by URL, or found by the search).
	 */
	#onDemand = new Map<string, KnownItem>();
	#titles = new Map<string, string>();
	#pulls = new Map<string, PullReading>();
	/** When each linked item (URL key) was last read, by URL. */
	#linkedReadAt = new Map<string, number>();
	/** When each pull request's details (node id) were last read. */
	#pullReadAt = new Map<string, number>();
	/**
	 * When each item (URL key) was last read, by any path (a search page,
	 * by URL, on demand, a refresh): what its pull request's details are
	 * weighed against (`detailsOf`).
	 */
	#itemReadAt = new Map<string, number>();
	/** When GitHub was asked for each reading held: what the others' is weighed against. */
	readonly #askedAt = new WeakMap<KnownItem | PullReading, number>();

	constructor(private readonly ports: KnownItemsPorts) {}

	/** Nothing is known any more: who the token is stays the poller's to say. */
	forget(): void {
		this.#complete = undefined;
		this.#notGiven = undefined;
		this.#completeFor = undefined;
		this.#linkedItems = new Map();
		this.#titles = new Map();
		this.#pulls = new Map();
		this.#linkedReadAt = new Map();
		this.#pullReadAt = new Map();
		this.#itemReadAt = new Map();
		this.#onDemand = new Map();
		this.#refreshed = new Map();
	}

	// --- what was read, taken in --------------------------------------------------

	/**
	 * A pass's extras, asked at `askedAt` and read at `at`: the linked items are the latest word on
	 * them, and the ones not asked this time keep what was last read.
	 */
	tookExtras(
		reading: Pick<GitHubReading, "titles" | "linked" | "pulls">,
		at: number,
		askedAt: number,
	): void {
		for (const [ref, title] of reading.titles) this.#titles.set(ref, title);
		for (const [url, item] of reading.linked) {
			const key = linkKey(url);
			this.#onDemand.delete(key);
			this.#refreshed.delete(key);
			this.#linkedItems.set(key, item);
			this.#readByUrl(key, at);
		}
		this.#tell([...reading.linked.values()], reading.pulls, askedAt);
		this.#tookDetails(reading.pulls, at);
	}

	/** The item of `key` was read by its URL at `at`. */
	#readByUrl(key: string, at: number): void {
		this.#linkedReadAt.set(key, at);
		this.#itemReadAt.set(key, at);
	}

	/** A page of the search, asked at `askedAt`, gave `items` at `at`. */
	tookPage(items: readonly KnownItem[], at: number, askedAt: number): void {
		for (const item of items) {
			this.#itemReadAt.set(gitHubItemKey(item), at);
			this.#askedAt.set(item, askedAt);
		}
	}

	/**
	 * A search read to its end under the registered Projects `under`
	 * (`projectsKey`): what it gave, of `count` by GitHub's count.
	 */
	tookSearch(
		items: readonly KnownItem[],
		count: number | undefined,
		under: string | undefined,
	): void {
		this.#notGiven = this.#beyondOf(items, count);
		this.#complete = items;
		this.#completeFor = under;
		// The search is the latest word on everything it gave again.
		for (const item of items) {
			this.#onDemand.delete(gitHubItemKey(item));
			this.#refreshed.delete(gitHubItemKey(item));
		}
		// Told now and not page by page: a search is taken in whole.
		this.ports.items.learn(items.flatMap((item) => this.#learned(item)));
	}

	/** Items asked for again at `askedAt`, and read at `at`, because REST saw them move. */
	tookMoved(
		reading: Pick<GitHubReading, "linked" | "pulls">,
		at: number,
		askedAt: number,
	): void {
		for (const [url, item] of reading.linked) {
			const key = linkKey(url);
			this.#refreshed.set(key, item);
			this.#onDemand.delete(key);
			this.#readByUrl(key, at);
			if (this.#linkedItems.has(key)) this.#linkedItems.set(key, item);
		}
		this.#tell([...reading.linked.values()], reading.pulls, askedAt);
		this.#tookDetails(reading.pulls, at);
	}

	/**
	 * One card (`key`) asked for on demand at `askedAt` and read at `at`, answered to `viewer`: the item
	 * and its pull request's `details` are of the same moment.
	 */
	tookOnDemand(
		key: string,
		item: KnownItem,
		details: PullReading | undefined,
		viewer: string,
		at: number,
		askedAt: number,
	): void {
		this.#onDemandViewer = viewer;
		this.#onDemand.set(key, item);
		this.#readByUrl(key, at);
		const pulls = new Map(
			details === undefined ? [] : [[details.nodeId, details]],
		);
		this.#tell([item], pulls, askedAt);
		this.#tookDetails(pulls, at);
		if (this.#linkedItems.has(key)) this.#linkedItems.set(key, item);
	}

	#tookDetails(pulls: ReadonlyMap<string, PullReading>, at: number): void {
		for (const [id, details] of pulls) {
			this.#pulls.set(id, details);
			this.#pullReadAt.set(id, at);
		}
	}

	/** What one answer, asked for at `askedAt`, gave: noted, and told to whoever keeps it. */
	#tell(
		items: readonly KnownItem[],
		pulls: ReadonlyMap<string, PullReading>,
		askedAt: number,
	): void {
		for (const one of [...items, ...pulls.values()])
			this.#askedAt.set(one, askedAt);
		this.ports.items.learn([
			...items.flatMap((item) => this.#learned(item)),
			...[...pulls.values()].map(({ item, pull }): ItemLearned => {
				const { conversations, review, checks, head } = pull;
				return {
					item,
					at: askedAt,
					pull: {
						conversations,
						...(review === undefined ? {} : { review }),
						...(checks === undefined ? {} : { checks }),
						...(head === undefined ? {} : { head }),
					},
				};
			}),
		]);
	}

	/** `item`, as every reader of an item keeps it; its Projects when they are all known. */
	#learned(item: KnownItem): ItemLearned[] {
		const at = this.#askedAt.get(item);
		if (at === undefined) return [];
		const { nodeId, title, state, stateReason, boards, boardsUnread } = item;
		return [
			{
				item,
				at,
				summary: {
					nodeId,
					title,
					state,
					...(stateReason === undefined ? {} : { stateReason }),
				},
				...(boardsUnread === undefined ? { boards: { boards } } : {}),
			},
		];
	}

	/** A search read under other registered Projects than `key`'s let go: it is theirs. */
	letGoSearchOfOthers(key: string): void {
		if (this.#completeFor === undefined || this.#completeFor === key) return;
		this.#complete = undefined;
		this.#notGiven = undefined;
		this.#completeFor = undefined;
	}

	/** What nothing needs any more let go, after a request; `partial`: the pass under way so far. */
	letGo(partial: readonly KnownItem[]): void {
		// Details are let go once nothing needs them: neither a pull request
		// the passes watch (open) nor one a task links, whatever its state.
		const kept = new Set([
			...this.watchedPulls(),
			...[...this.taskPulls().values()].map((pull) => pull.nodeId),
		]);
		for (const id of [...this.#pulls.keys()])
			if (!kept.has(id)) this.#pulls.delete(id);
		for (const id of [...this.#pullReadAt.keys()])
			if (!kept.has(id)) this.#pullReadAt.delete(id);
		if (this.found() === undefined) return;
		// Linked items: one linked no more, or found by the search.
		const uncovered = this.uncovered();
		for (const key of [...this.#linkedItems.keys()])
			if (!uncovered.has(key)) this.#linkedItems.delete(key);
		const held = new Set([
			...this.linked().keys(),
			...this.#searchedKeys(),
			...(this.beyond()?.kept ?? []).map(gitHubItemKey),
			...partial.map(gitHubItemKey),
			...this.#onDemand.keys(),
			...this.#refreshed.keys(),
		]);
		for (const key of [...this.#itemReadAt.keys()])
			if (!held.has(key)) this.#itemReadAt.delete(key);
	}

	// --- what is known ------------------------------------------------------------

	/** The title GitHub gave registered Project `ref`. */
	title(ref: string): string | undefined {
		return this.#titles.get(ref);
	}

	/** When each linked item (URL key) was last read, by URL. */
	get linkedReadAt(): ReadonlyMap<string, number> {
		return this.#linkedReadAt;
	}

	/** When each pull request's details (node id) were last read. */
	get pullReadAt(): ReadonlyMap<string, number> {
		return this.#pullReadAt;
	}

	/**
	 * Whether a reading of linked item `key` by itself is held: by URL, or on
	 * demand. One read once and held no more is not read (`due`).
	 */
	hasRead(key: string): boolean {
		return this.#byItself(key) !== undefined;
	}

	/** The newest reading of `key` by itself, not of the search. */
	#byItself(key: string): KnownItem | undefined {
		return this.#reread(key) ?? this.#linkedItems.get(key);
	}

	/** What a read on demand, or a refresh, found of `key`: newer than the search's. */
	#reread(key: string): KnownItem | undefined {
		return this.#onDemand.get(key) ?? this.#refreshed.get(key);
	}

	/**
	 * The population as last read — the open items assigned to the viewer on
	 * a registered Project, with their lane on each and their pull request —
	 * and the items managed agents are linked to outside it (closed,
	 * unassigned, or on no registered Project: `projects` empty). Undefined
	 * until the first pass is in (`found`). With no Project registered the
	 * population is empty: the linked items alone.
	 */
	items(): readonly KnownItem[] | undefined {
		const viewer = this.viewer;
		const relevant = this.relevant();
		if (relevant === undefined || viewer === undefined)
			return relevant === undefined ? undefined : [];
		return relevant.map(({ item, boards }) => this.#now(item, boards));
	}

	/** Whether `items` gives one of these, by the keeper's keys (`linkKey`). */
	shows(keys: ReadonlySet<string>): boolean {
		return (this.relevant() ?? []).some(({ item }) =>
			keys.has(gitHubItemKey(item)),
		);
	}

	/** When GitHub last gave item `key` (`#itemReadAt`); undefined: not since launch. */
	readAt(key: string): number | undefined {
		return this.#itemReadAt.get(key);
	}

	/**
	 * The cards read on demand (`readNow`), as facts: what an operation
	 * needs, whether or not the first complete pass is in (`items` is
	 * undefined until then) and whatever the polling is doing.
	 */
	onDemandItems(): readonly KnownItem[] {
		const viewer = this.viewer ?? this.#onDemandViewer;
		if (viewer === undefined) return [];
		const refs = this.ports.boards();
		return [...this.#onDemand.values()].map((item) =>
			this.#now(item, registeredOf(item.boards, refs)),
		);
	}

	/** `item` as it is now, on the registered Projects alone; `read`: the ones this source found it on. */
	#now(item: KnownItem, read: readonly ItemBoard[]): KnownItem {
		const details = item.kind === "pull" ? this.detailsOf(item) : undefined;
		const askedAt = (one: KnownItem | PullReading) =>
			this.#askedAt.get(one) ?? 0;
		const ahead = itemAhead(
			{ read: item, askedAt: askedAt(item) },
			details === undefined
				? undefined
				: { read: details, askedAt: askedAt(details) },
			this.ports.items.now(item),
		);
		const boards = registeredOf(ahead.boards, this.ports.boards());
		return {
			...ahead,
			// Off every registered Project by another's word: whether it is in the
			// population is this source's to say, at its next reading.
			boards: read.length > 0 && boards.length === 0 ? read : boards,
			...this.ports.signals(item),
		};
	}

	/**
	 * The items `items` gives, as read, with their registered Projects: the
	 * searched ones on a registered Project, and the linked ones (searched,
	 * or read by URL). Undefined until the first pass is in (`found`).
	 */
	relevant():
		| readonly {
				readonly item: KnownItem;
				readonly boards: readonly ItemBoard[];
		  }[]
		| undefined {
		const refs = this.ports.boards();
		const found = this.found();
		if (this.viewer === undefined || found === undefined) return undefined;
		const linked = this.linked();
		const out = new Map<
			string,
			{
				item: KnownItem;
				boards: readonly ItemBoard[];
			}
		>();
		const add = (item: KnownItem, asked = false) => {
			if (out.has(item.nodeId)) return;
			const boards = registeredOf(item.boards, refs);
			if (boards.length === 0 && !asked && !linked.has(gitHubItemKey(item)))
				return;
			out.set(item.nodeId, { item, boards });
		};
		for (const item of found) add(this.#reread(gitHubItemKey(item)) ?? item);
		const searched = this.#searchedKeys();
		// One the search gave until it was closed is held by the reading that
		// saw it close (`#refreshed`), not yet by a pass's.
		for (const key of linked.keys()) {
			const item = searched.has(key) ? undefined : this.#byItself(key);
			if (item !== undefined) add(item);
		}
		for (const item of this.beyond()?.kept ?? [])
			add(this.#reread(gitHubItemKey(item)) ?? item);
		// A card an operation read on demand counts even before its link is
		// written (`task link`, a gate's task): it was asked for.
		for (const item of this.#onDemand.values()) add(item, true);
		return [...out.values()];
	}

	/**
	 * A pull request's details as cached, unless they are older than its
	 * item and say another state: then they are of the pull request as it
	 * was (open, before a merge), never laid over what was read since —
	 * absent, a miss read again at once (`due`). Read in the same answer
	 * (a tie), the details are the live node and stand.
	 */
	detailsOf(pull: KnownItem): PullReading | undefined {
		const details = this.#pulls.get(pull.nodeId);
		// Threads past the page read are not whole: a miss, paged through.
		if (details?.threadsAfter !== undefined) return undefined;
		if (
			details === undefined ||
			details.state === pull.state ||
			(isItemOpen(details.state) && isItemOpen(pull.state))
		)
			return details;
		const itemAt = this.#itemReadAt.get(gitHubItemKey(pull));
		const detailsAt = this.#pullReadAt.get(pull.nodeId);
		return itemAt !== undefined &&
			(detailsAt === undefined || itemAt > detailsAt)
			? undefined
			: details;
	}

	/** The registered Projects as one key: which set a search was read under. */
	projectsKey(): string {
		return JSON.stringify(this.ports.boards().map(projectKey).sort());
	}

	/** The items managed agents are linked to: URL key → URL. */
	linked(): Map<string, string> {
		const out = new Map<string, string>();
		for (const url of this.ports.linked())
			if (isWebUrl(url.trim())) out.set(linkKey(url), url.trim());
		return out;
	}

	#searchedKeys(): Set<string> {
		return new Set((this.found() ?? []).map(gitHubItemKey));
	}

	/**
	 * What the population is read from: the last complete search; with no
	 * Project registered, nothing searched — empty, known once a pass is in
	 * (its linked items read). Undefined until then.
	 */
	found(): readonly KnownItem[] | undefined {
		if (this.ports.boards().length === 0)
			return this.ports.passed() ? [] : undefined;
		// A search read under other Projects is not this population: unknown
		// until one is read under these (`#read` lets the old one go).
		return this.#completeFor === this.projectsKey()
			? this.#complete
			: undefined;
	}

	/** `#notGiven`, of the search `found` gives. */
	beyond(): NotGiven | undefined {
		return this.#completeFor === this.projectsKey()
			? this.#notGiven
			: undefined;
	}

	/**
	 * What a search that gave `items` did not (`#notGiven`), of `count` by
	 * GitHub's count. Known before it and not given: kept while the last word
	 * on it is that it is open and the viewer's.
	 */
	#beyondOf(
		items: readonly KnownItem[],
		count: number | undefined,
	): NotGiven | undefined {
		const gave = new Set(items.map((item) => item.nodeId));
		const viewer = this.viewer;
		if (count === undefined || count <= gave.size || viewer === undefined)
			return undefined;
		return {
			count: count - gave.size,
			kept: [...(this.found() ?? []), ...(this.beyond()?.kept ?? [])]
				.map((item) => this.#itemOf(gitHubItemKey(item)) ?? item)
				.filter((item) => !gave.has(item.nodeId) && isOpenAndMine(item)),
		};
	}

	/** Linked items the last complete search did not give, by URL key: all of them. */
	uncovered(): Map<string, string> {
		const searched = this.#searchedKeys();
		return new Map([...this.linked()].filter(([key]) => !searched.has(key)));
	}

	/** The open pull requests among them. */
	openPulls(): readonly KnownItem[] {
		return (this.relevant() ?? []).flatMap(({ item }) =>
			item.kind === "pull" && isItemOpen(item.state) ? [item] : [],
		);
	}

	/** Open pull requests that are observed as cards in their own right, by node id. */
	watchedPulls(): string[] {
		return [...new Set(this.openPulls().map((item) => item.nodeId))];
	}

	/** An item as last read (`relevant`'s newest), by URL key, read by any path. */
	#itemOf(key: string): KnownItem | undefined {
		return (
			this.#byItself(key) ??
			[...(this.found() ?? []), ...(this.beyond()?.kept ?? [])].find(
				(one) => gitHubItemKey(one) === key,
			)
		);
	}

	/**
	 * The pull requests the open tasks link, as read, by URL key: their
	 * details are kept whatever their state (a merged one's included), and
	 * one with none is a miss (`due`).
	 */
	taskPulls(): Map<string, KnownItem> {
		const out = new Map<string, KnownItem>();
		for (const key of this.linked().keys()) {
			const item = this.#itemOf(key);
			if (item?.kind === "pull") out.set(key, item);
		}
		return out;
	}

	/**
	 * Whether something a pass would read has never been read: a linked item
	 * outside the search (linked since the last pass), or a watched pull
	 * request's details. REST does not watch what was never read, so no pass
	 * is skipped for it.
	 */
	unreadYet(): boolean {
		return (
			this.watchedPulls().some((id) => !this.#pullReadAt.has(id)) ||
			[...this.uncovered().keys()].some((key) => !this.hasRead(key))
		);
	}

	/** The items REST watches: every one `items` gives. */
	tracked(): readonly KnownItem[] {
		return (this.relevant() ?? []).map(({ item }) => item);
	}
}

/** The ones of `boards` that are registered (`refs`), by the ref as registered. */
function registeredOf(
	boards: readonly ItemBoard[],
	refs: readonly string[],
): readonly ItemBoard[] {
	return boards.flatMap((board) => {
		const ref = refs.find((one) => sameProject(one, board.ref));
		return ref === undefined ? [] : [{ ...board, ref }];
	});
}
