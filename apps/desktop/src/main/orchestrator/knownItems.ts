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

import type { ProjectSeen } from "../../model/github.js";
import type { ItemNames } from "../../model/itemRenames.js";
import { projectKey, sameProject } from "../../model/projectRef.js";
import {
	type GitHubItem,
	type GitHubItemId,
	type ItemBoard,
	type KnownItem,
	isItemOpen,
	isOpenAndMine,
	itemAlone,
	itemId,
	standsSame,
} from "../../model/github.js";
import type { ItemAsker, ItemLearned } from "../shell/githubItemKeeper.js";
import { type GitHubReading, type PullReading } from "./githubReading.js";
import type { GitHubFreshness } from "./githubFreshness.js";
import { itemAhead } from "./itemAhead.js";
import type { GitHubSourcePorts } from "./githubItems.js";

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
	/** The items managed agents and tasks are linked to now. */
	readonly linked: GitHubSourcePorts["linked"];
	/** Whether a complete pass has been read since `forget`. */
	readonly passed: () => boolean;
	/** What REST says of an item beyond its reading (`RestSignals`). */
	readonly signals: GitHubFreshness["signals"];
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
	/**
	 * What a link was read to name that GitHub answered under another name
	 * (its repository renamed, the Issue transferred): the link's id → the
	 * item, by whose own id everything here is kept. It stays so: never
	 * forgotten.
	 */
	readonly #named = new Map<GitHubItemId, KnownItem>();
	/** Linked items read by URL, by their id. */
	#linkedItems = new Map<GitHubItemId, KnownItem>();
	/**
	 * Items read again because REST saw them move (`refresh`), by id:
	 * the latest word on them until a pass reads them again.
	 */
	#refreshed = new Map<GitHubItemId, KnownItem>();
	/**
	 * Cards read on demand (`readNow`), by id: the latest word on them
	 * until a pass reads them again (by URL, or found by the search).
	 */
	#onDemand = new Map<GitHubItemId, KnownItem>();
	#projects = new Map<string, ProjectSeen>();
	#pulls = new Map<string, PullReading>();
	/** When each linked item (by id) was last read, by URL. */
	#linkedReadAt = new Map<GitHubItemId, number>();
	/** When each pull request's details (node id) were last read. */
	#pullReadAt = new Map<string, number>();
	/**
	 * When each item (by id) was last read, by any path (a search page,
	 * by URL, on demand, a refresh): what its pull request's details are
	 * weighed against (`detailsOf`).
	 */
	#itemReadAt = new Map<GitHubItemId, number>();
	/** When GitHub was asked for each reading held: what the others' is weighed against. */
	readonly #askedAt = new WeakMap<KnownItem | PullReading, number>();

	constructor(private readonly ports: KnownItemsPorts) {}

	/** Nothing is known any more: who the token is stays the poller's to say. */
	forget(): void {
		this.#complete = undefined;
		this.#notGiven = undefined;
		this.#completeFor = undefined;
		this.#linkedItems = new Map();
		this.#projects = new Map();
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
		reading: Pick<GitHubReading, "projects" | "linked" | "pulls">,
		at: number,
		askedAt: number,
	): void {
		for (const [ref, seen] of reading.projects) this.#projects.set(ref, seen);
		for (const [asked, item] of reading.linked) {
			const key = this.#readByUrl(asked, item, at);
			this.#onDemand.delete(key);
			this.#refreshed.delete(key);
			this.#linkedItems.set(key, item);
		}
		this.#tell([...reading.linked.values()], reading.pulls, askedAt);
		this.#tookDetails(reading.pulls, at);
	}

	/** `item` was the answer to `asked` at `at`: its key. */
	#readByUrl(asked: GitHubItemId, item: KnownItem, at: number): GitHubItemId {
		const key = itemId(item);
		if (asked !== key) this.#named.set(asked, item);
		this.#linkedReadAt.set(key, at);
		this.#itemReadAt.set(key, at);
		return key;
	}

	/** The key of the item asked for as `asked`: the one GitHub answered it with, once it did. */
	keyOf(asked: GitHubItemId): GitHubItemId {
		const item = this.#named.get(asked);
		return item === undefined ? asked : itemId(item);
	}

	/** The names GitHub answered with another, with the item by its name now (`TaskStore.itemsRenamed`). */
	renamed(): ItemNames {
		return new Map([...this.#named].map(([id, item]) => [id, itemAlone(item)]));
	}

	/** A page of the search, asked at `askedAt`, gave `items` at `at`. */
	tookPage(items: readonly KnownItem[], at: number, askedAt: number): void {
		for (const item of items) {
			this.#itemReadAt.set(itemId(item), at);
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
			this.#onDemand.delete(itemId(item));
			this.#refreshed.delete(itemId(item));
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
		for (const [asked, item] of reading.linked) {
			const key = this.#readByUrl(asked, item, at);
			this.#refreshed.set(key, item);
			this.#onDemand.delete(key);
			if (this.#linkedItems.has(key)) this.#linkedItems.set(key, item);
		}
		this.#tell([...reading.linked.values()], reading.pulls, askedAt);
		this.#tookDetails(reading.pulls, at);
	}

	/**
	 * One card (`asked`) read on demand, asked for at `askedAt` and read at `at`, answered to `viewer`: the item
	 * and its pull request's `details` are of the same moment.
	 */
	tookOnDemand(
		asked: GitHubItemId,
		item: KnownItem,
		details: PullReading | undefined,
		viewer: string,
		at: number,
		askedAt: number,
	): void {
		this.#onDemandViewer = viewer;
		const key = this.#readByUrl(asked, item, at);
		this.#onDemand.set(key, item);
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
			...(this.beyond()?.kept ?? []).map(itemId),
			...partial.map(itemId),
			...this.#onDemand.keys(),
			...this.#refreshed.keys(),
		]);
		for (const key of [...this.#itemReadAt.keys()])
			if (!held.has(key)) this.#itemReadAt.delete(key);
	}

	// --- what is known ------------------------------------------------------------

	/** The title GitHub gave registered Project `ref`. */
	project(ref: string): ProjectSeen | undefined {
		return this.#projects.get(ref);
	}

	/** When each linked item (by id) was last read, by URL. */
	get linkedReadAt(): ReadonlyMap<GitHubItemId, number> {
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
	hasRead(key: GitHubItemId): boolean {
		return this.#byItself(key) !== undefined;
	}

	/** The newest reading of `key` by itself, not of the search. */
	#byItself(key: GitHubItemId): KnownItem | undefined {
		return this.#reread(key) ?? this.#linkedItems.get(key);
	}

	/** What a read on demand, or a refresh, found of `key`: newer than the search's. */
	#reread(key: GitHubItemId): KnownItem | undefined {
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
		const refs = this.ports.boards();
		return relevant.map((item) =>
			this.#now(item, registeredOf(item.boards, refs)),
		);
	}

	/** Whether `items` gives one of these, by the keeper's keys (`linkId`). */
	shows(keys: ReadonlySet<GitHubItemId>): boolean {
		return (this.relevant() ?? []).some((item) => keys.has(itemId(item)));
	}

	/** When GitHub last gave item `key` (`#itemReadAt`); undefined: not since launch. */
	readAt(key: GitHubItemId): number | undefined {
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
			{ said: item, at: askedAt(item) },
			details === undefined
				? undefined
				: { said: details, at: askedAt(details) },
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
	 * The items `items` gives, as read: the searched ones on a registered
	 * Project, and the linked ones (searched, or read by URL). Undefined until the first pass is in (`found`).
	 */
	relevant(): readonly KnownItem[] | undefined {
		const refs = this.ports.boards();
		const found = this.found();
		if (this.viewer === undefined || found === undefined) return undefined;
		const linked = this.linked();
		const out = new Map<string, KnownItem>();
		const add = (item: KnownItem, asked = false) => {
			if (out.has(item.nodeId)) return;
			const boards = registeredOf(item.boards, refs);
			if (boards.length === 0 && !asked && !linked.has(itemId(item))) return;
			out.set(item.nodeId, item);
		};
		for (const item of found) add(this.#reread(itemId(item)) ?? item);
		const searched = this.#searchedKeys();
		// One the search gave until it was closed is held by the reading that
		// saw it close (`#refreshed`), not yet by a pass's.
		for (const key of linked.keys()) {
			const item = searched.has(key) ? undefined : this.#byItself(key);
			if (item !== undefined) add(item);
		}
		for (const item of this.beyond()?.kept ?? [])
			add(this.#reread(itemId(item)) ?? item);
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
		if (details === undefined || standsSame(details.state, pull.state))
			return details;
		const itemAt = this.#itemReadAt.get(itemId(pull));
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

	/** The items the open tasks and gates are about, by the key each is kept under. */
	linked(): Map<GitHubItemId, GitHubItem> {
		return new Map(
			this.ports.linked().map((item) => [this.keyOf(itemId(item)), item]),
		);
	}

	#searchedKeys(): Set<GitHubItemId> {
		return new Set((this.found() ?? []).map(itemId));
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
				.map((item) => this.#itemOf(itemId(item)) ?? item)
				.filter((item) => !gave.has(item.nodeId) && isOpenAndMine(item)),
		};
	}

	/** Linked items the last complete search did not give, by id: all of them. */
	uncovered(): Map<GitHubItemId, GitHubItem> {
		const searched = this.#searchedKeys();
		return new Map([...this.linked()].filter(([key]) => !searched.has(key)));
	}

	/** The open pull requests among them. */
	openPulls(): readonly KnownItem[] {
		return (this.relevant() ?? []).filter(
			(item) => item.kind === "pull" && isItemOpen(item.state),
		);
	}

	/** Open pull requests that are observed as cards in their own right, by node id. */
	watchedPulls(): string[] {
		return [...new Set(this.openPulls().map((item) => item.nodeId))];
	}

	/** An item as last read (`relevant`'s newest), by id, read by any path. */
	#itemOf(key: GitHubItemId): KnownItem | undefined {
		return (
			this.#byItself(key) ??
			[...(this.found() ?? []), ...(this.beyond()?.kept ?? [])].find(
				(one) => itemId(one) === key,
			)
		);
	}

	/**
	 * The pull requests the open tasks link, as read, by id: their
	 * details are kept whatever their state (a merged one's included), and
	 * one with none is a miss (`due`).
	 */
	taskPulls(): Map<GitHubItemId, KnownItem> {
		const out = new Map<GitHubItemId, KnownItem>();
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
		return this.relevant() ?? [];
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
