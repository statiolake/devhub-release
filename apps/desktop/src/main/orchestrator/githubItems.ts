/**
 * The GitHub source: the items — Issues and pull requests alike — the
 * invariant (`invariant.ts`) is read off. This is when GitHub is asked,
 * and what of; what was read is held in `knownItems.ts`, a request and its
 * answer are `githubQuery.ts` and `githubReading.ts`, and what DevHub
 * writes is `githubWrites.ts` (read back here soon). An
 * Issue is read with its blockers (`blockedBy`, `MAX_BLOCKED_BY`): what
 * the sync of the plan's dependencies reads, on every reading.
 *
 * **What is read.** The population is asked of GitHub directly: one search,
 * `is:open assignee:@me archived:false` (`SEARCH_QUERY`, 100 a page — one
 * page, as a rule), giving each open Issue and pull request assigned to the
 * viewer with its state, assignees and the Projects it is on (its
 * `projectItems`, each with its lane, the Status field). An item is in the
 * population when one of those is a registered Project (`[orchestrator.github]
 * projects`); an item on several is one item, with a lane on each. An Issue
 * and a pull request are one thing here, an **item**: a pull request is an
 * item as an Issue is, whether or not an Issue goes with it. No Project is
 * read in full: a Project of thousands of cards (Done, closed) costs
 * nothing more than one of ten.
 *
 * A search gives 1,000 items at the most, whatever its pages, and counts them
 * all (`issueCount`). Where it counts more than it gave, an item it did not
 * give is not taken for gone (`NotGiven`), and the GitHub card and
 * `orchestrator status` say how many it did not give.
 *
 * **Projects only add the population.** With no Project registered nothing
 * is searched — the population is empty, and known so once a pass is in —
 * and everything else is read as ever: the items the open tasks link, and
 * their pull requests' details. DevHub works without a Project; one
 * registered makes the items assigned to the viewer on it candidate tasks.
 *
 * The items the open tasks link (`linked`) that the search did not give —
 * closed, merged, not assigned to the viewer — are read by URL
 * (`resource(url:)`, `MAX_LINKED_ITEMS` a batch, `linkedBatches` a pass),
 * so a task's merged pull request or closed Issue is seen (staleness, a
 * gate met). Every capped list (these, the pull requests' details) is
 * read fairly (`fairPick`): never read first, then the
 * least recently read, ties at random.
 *
 * **Read on demand, transparently.** Conceptually DevHub reads GitHub every
 * time; the passes and what they keep only make that rarer. So a linked
 * item the passes have not read — never, or not again for `UNREAD_PASSES`
 * passes — is due a read now (`due`): the loop reads it on demand as it
 * sweeps the tasks (`readNow`, as an operation does), each at most once a
 * pass, `MAX_LINKED_ITEMS` a pass in all, never two at once for one card.
 * So is a pull request a task links whose details are not cached (the
 * passes read open ones' only): its details are kept whatever its state
 * while a task links it, and ones older than its item in another state
 * are a miss (`KnownItems.detailsOf`). "Not read" is only a read in flight.
 * The rate limit holds them until its reset (said, `held`); a read that
 * was tried and failed is what the loop raises, with GitHub's words —
 * never being unread alone.
 *
 * For each item, its pull request — a pull request item's own, an Issue's
 * the one that closes it (the open one, else the latest) — with the review
 * decision, unresolved conversations and checks (`nodes(ids:)` for at most
 * `MAX_WATCHED_PULLS` open pull requests the last pass named): read once a
 * pass, with its first page, never with every page.
 *
 * **One request per tick**, never two in flight, no `gh` subcommands (the
 * token is `gh auth token`'s, read as the Workspace watcher reads it, and the
 * request goes through the same client, `postGraphQl`). A **pass** is the
 * search's pages (one, as a rule), the first carrying the extras — the pull
 * request details, the linked items, and a look at each registered Project
 * (its title, or that GitHub has no such Project) — and the population is
 * known once its last page is read. With no Project registered a pass is
 * its extras alone: one request, and no search. Only when the pass found
 * what the extras did not cover yet (at launch: the pull requests just
 * named) does one request of extras alone follow it. So a pass is about
 * one request.
 *
 * **Never silently unread.** Until the population is known, `state()` says
 * what is being read (`reading`: the search, and its page), and every
 * complaint names where it is from (`problem`: `Project acme/7: …`,
 * `検索: …`, `プルリクエストの詳細: …`, GitHub's own words) — a
 * Project GitHub answers as nothing (no such owner, no such Project, one the
 * token cannot see) included, and a missing `read:project` scope (which
 * `projectItems` needs) says how to add it.
 *
 * **The interval** is between passes: a pass's further pages, and the one
 * request of extras, follow the last answer at once (still one at a time);
 * a complete pass waits `[orchestrator.github] interval`. Either only ever
 * backs off (`nextDelay`): slower as `remaining` falls (mid-pass too: then
 * at the interval's pace), paused until `resetAt` when it is low, doubling
 * after a failure. A pass has a bounded number of requests, so nothing
 * here asks again and again at once.
 *
 * **It says nothing itself**: no event comes from here. What it read is
 * state (`items`), and the invariant reads it on every poll (`polled`).
 *
 * **The mode does not reach it.** It reads while there is an orchestrator,
 * whatever the mode: off pauses what DevHub does, not what it reads
 * (`docs/orchestrator.md`, "Modes"), so the board stays current while off
 * and the turn-on acts on fresh facts. Stopping (no orchestrator) forgets.
 */

import { tokenOf, type GitHubTokenResult } from "../shell/ghCli.js";
import type { OrchestratorConfig } from "../../model/configTables/orchestrator.js";
import type { ItemNames } from "../../model/itemRenames.js";
import { LetGo, standing, type StandingAct, unlessLetGo } from "../standing.js";
import { limitLength, grouped } from "../../model/amounts.js";
import type { GitHubStanding } from "../../model/githubHealth.js";
import { asRecord } from "../../model/record.js";
import { failureText } from "../../model/failure.js";
import {
	type GitHubFirstReading,
	type GitHubPollOutcome,
	type GitHubRate,
	rateLow,
} from "../../model/githubBudget.js";
import {
	type GitHubItem,
	type GitHubItemId,
	type KnownItem,
	gitHubItemUrl,
	inPopulation,
	itemId,
	sameLogin,
} from "../../model/github.js";
import { CARD_GONE_TYPES, CardGoneError } from "./cardGone.js";
import { settledInterval } from "../../model/interval.js";
import { parseProjectRef } from "../../model/projectRef.js";
import { resetsWords } from "../../model/clockTime.js";
import {
	graphQlRefusal,
	type GraphQlAnswer,
	type GraphQlBody,
} from "../shell/githubGraphQl.js";
import type { GitHubRest } from "../shell/githubRest.js";
import { GitHubFreshness } from "./githubFreshness.js";
import type { GitHubItemKeeper } from "../shell/githubItemKeeper.js";
import type { PollPace } from "../shell/pollCadence.js";
import type { Clock } from "../../model/clock.js";
import type { WorkflowPlacementChange } from "../../model/projectWorkflow.js";
import { Refusal } from "../../model/refusal.js";
import {
	type PullReading,
	githubRefused,
	parseReading,
	parseThreadsPage,
	withThreadsPage,
	type GitHubReading,
} from "./githubReading.js";
import {
	fairPick,
	MAX_LINKED_ITEMS,
	linkedBatches,
	nextDelay,
} from "./githubPace.js";
import {
	type GitHubAsk,
	githubQuery,
	linkedAlias,
	reviewThreadsQuery,
} from "./githubQuery.js";
import { KnownItems } from "./knownItems.js";
import {
	placeWorkflow,
	writeBlockedBy,
	type BlockedByWrite,
	type RefusedWrite,
} from "./githubWrites.js";
import { GITHUB_TIMEOUT_MS, limitReached } from "../shell/githubHttp.js";
import type { CardReads } from "./cardReads.js";

/** How many pull requests have their details read in a request. */
export const MAX_WATCHED_PULLS = 50;

/**
 * Passes after which a linked item read once and not read again by a pass
 * (the cap, GitHub's errors) is stale: due a read on demand (`due`).
 */
export const UNREAD_PASSES = 3;

/**
 * The linked items the passes have not read — never, or not again for
 * `UNREAD_PASSES` passes — and the ones of them to read on demand now
 * (`GitHubItemSource.due`).
 */
export interface LinkedDue {
	/**
	 * To read now (`readNow`): not in flight, not tried this pass, at most
	 * `MAX_LINKED_ITEMS` a pass in all. Empty while `held`.
	 */
	readonly read: readonly GitHubItem[];
	/** Every one unread or stale now, read now or not. */
	readonly unread: readonly GitHubItem[];
	/** Why none is read now: the rate limit, and when it resets. */
	readonly held?: string;
}

// --- the poller ------------------------------------------------------------------

export interface GitHubSourcePorts {
	/** Where what GitHub says of an item is kept, whoever read it. */
	readonly items: GitHubItemKeeper;
	/** `[orchestrator.github]` now. */
	readonly settings: () => Pick<
		OrchestratorConfig["github"],
		"projects" | "interval"
	>;
	/** The items the open tasks and gates are about (`CardReads.taskItems`). */
	readonly linked: CardReads["taskItems"];
	/** The token, or why there is none (said once). */
	readonly token: () => Promise<GitHubTokenResult>;
	readonly post: (
		body: GraphQlBody,
		token: string,
	) => Promise<GraphQlAnswer<unknown>>;
	/** GraphQL's budget, as the last answer anybody's request got said it. */
	readonly rate: () => GitHubRate | undefined;
	readonly after: Clock["after"];
	/**
	 * GitHub's REST API, conditionally (`githubRest.ts`): with it, what moved
	 * is found by REST (`githubFreshness.ts`) and read again at once, and a
	 * pass is skipped while REST says nothing moved (`PASS_FLOOR_MS`).
	 */
	readonly rest: Pick<GitHubRest, "get" | "write">;
	/**
	 * What blind waits are armed on — REST's rounds and the passes' own
	 * interval — stretched while nobody is looking
	 * (`main/shell/pollCadence.ts`). A wake (REST
	 * saw something move) and a read's timeout are never on it.
	 */
	readonly pace: PollPace;
	/** A poll has been read: what `items` gives may have moved. */
	readonly polled: () => void;
	/** Another's reading said something new of an item `items` gives. */
	readonly learned: () => void;
	/** How it stands (`state()`) moved. */
	readonly changed: () => void;
	readonly now: () => number;
	/** Breaks ties between items equally due (`fairPick`): `Math.random`. */
	readonly random: () => number;
	readonly log: (line: string) => void;
}

/**
 * How the source stands: `active` polls; `idle` (no orchestrator) has
 * forgotten it. A Project registered or not, it is the same.
 */
type GitHubPolling = GitHubStanding["state"];

/**
 * The longest a pass is skipped while REST says nothing moved: what REST
 * cannot see (a review thread resolved, a card moved on a Project REST's
 * filter missed) is this late at worst.
 */
export const PASS_FLOOR_MS = 10 * 60_000;
/** The least time between two passes' first requests when REST wakes one. */
export const MIN_PASS_GAP_MS = 15_000;

/** The points GitHub's rate limit has left, and when it resets. */
const rateWords = (rate: GitHubRate, now: number): string =>
	`GitHub の rate limit: 残り ${grouped(rate.remaining)}/${grouped(rate.limit)} points、${resetsWords(rate.resetAt, now)}`;

export class GitHubItemSource {
	#mode: GitHubPolling = "idle";
	/** What was read, whichever way. */
	readonly #known: KnownItems;
	/** REST's change detection, when there is a REST client. */
	readonly #freshness: GitHubFreshness;
	/** The refreshes queued or in flight, one after another. */
	#refreshing: Promise<void> | undefined;
	/** When the pass under way sent its first request; when the last complete one did. */
	#passStartAt: number | undefined;
	#lastPassAt: number | undefined;
	/** REST woke a pass while a request was out. */
	#wakeDue = false;
	/** A pass was woken (REST, or DevHub's own write): it is not skipped. */
	#woken = false;
	/** What the last pass was asked with (`#askedNow`): a change is a pass. */
	#passAsked: string | undefined;
	#inFlight: Promise<void> | undefined;
	#timer: (() => void) | undefined;
	#failures = 0;
	/**
	 * GraphQL's budget as its own last answer left it: what it is paced by, so
	 * that another's answer never quickens the polling.
	 */
	#rate: GitHubRate | undefined;
	/** The pass being read, page by page. */
	#partial: KnownItem[] = [];
	/** The registered Projects the pass under way is read under. */
	#partialFor: string | undefined;
	#after: string | null = null;
	/** Pages of the pass under way read so far; 0 between passes. */
	#page = 0;
	/** The pass just completed found what its extras did not cover. */
	#extrasDue = false;
	/** The linked items' ids the last extras asked. */
	#askedLinked = new Set<GitHubItemId>();
	/** The pull request ids the pass and the extras after it asked. */
	#askedPulls = new Set<string>();
	#problem: string | undefined;
	/** When GitHub began failing: the first error since the last read that worked. */
	#problemAt: number | undefined;
	/**
	 * Since when the first complete pass has been on its way, and the last
	 * error said meanwhile: a page that reads does not clear it, so a pass
	 * that fails at a later page each time is still a first pass failing.
	 * Gone once a pass is complete, or forgotten.
	 */
	#firstPass: { readonly since: number; readonly problem?: string } | undefined;
	/** When the last request was sent. */
	#lastAt: number | undefined;
	#outcome: GitHubPollOutcome | undefined;
	#nextAt: number | undefined;
	/** The tick armed is a blind one, on the pace: it may come after `#nextAt`. */
	#paced = false;
	/** Complete passes so far; and each linked key's pass it was last read at, or first missed at. */
	#passes = 0;
	#linkedPass = new Map<GitHubItemId, number>();
	/** The on-demand reads in flight, by id: one request a card. */
	#readingNow = new Map<GitHubItemId, Promise<KnownItem | undefined>>();
	/** The pass (`#passes`) each card (by id) was last read on demand at, read or not. */
	#triedAt = new Map<GitHubItemId, number>();
	/** The linked items the request out asks (by id). */
	#askingLinked = new Set<GitHubItemId>();

	constructor(private readonly ports: GitHubSourcePorts) {
		const items = ports.items.asker((keys) => {
			if (this.#mode === "active" && this.#known.shows(keys)) ports.learned();
		});
		this.#known = new KnownItems({
			items,
			boards: () => this.#boardRefs(),
			linked: () => ports.linked(),
			passed: () => this.#passes > 0,
			signals: (item) => this.#freshness.signals(item),
		});
		this.#freshness = new GitHubFreshness({
			rest: ports.rest,
			token: ports.token,
			tracked: () => this.#known.tracked(),
			boards: () => this.#boardRefs(),
			stands: (item, summary, at) => {
				items.learn([{ item, at, summary }]);
			},
			refresh: (items) => this.refresh(items),
			wake: () => {
				this.#wake();
			},
			after: ports.after,
			pace: ports.pace,
			now: ports.now,
			log: ports.log,
			changed: ports.changed,
		});
	}

	#now(): number {
		return this.ports.now();
	}

	/** GitHub's rate where so little of it is left that nothing is asked now (`rateLow`). */
	#lowRate(now: number): GitHubRate | undefined {
		const rate = this.#rate;
		return rate !== undefined && rateLow(rate, now) ? rate : undefined;
	}

	/** Whether the next request begins a pass: its first page, or with no Project its extras. */
	#passBegins(): boolean {
		return this.#page === 0 && !this.#extrasDue;
	}

	/** The keys `items` are known by now. */
	#keysOf(items: readonly GitHubItem[]): Set<GitHubItemId> {
		return new Set(items.map((item) => this.#known.keyOf(itemId(item))));
	}

	/**
	 * Poll while there is an orchestrator, a Project registered or not, in
	 * every mode; else stop and forget.
	 */
	follow(active: boolean): void {
		if (active === (this.#mode === "active")) return;
		if (!active) {
			this.stop();
			return;
		}
		this.#mode = "active";
		this.#freshness.start();
		this.#schedule(0);
		this.ports.changed();
	}

	/**
	 * Another each time what was read is forgotten: an answer asked for before is
	 * of a pass, or an account, that is no more, even where it polls again.
	 */
	#since = Symbol("since");

	/** Stop and forget. */
	stop(): void {
		const was = this.#mode;
		this.#mode = "idle";
		this.#freshness.stop();
		this.#timer?.();
		this.#timer = undefined;
		this.#paced = false;
		this.#known.viewer = undefined;
		this.#forget();
		this.#failures = 0;
		this.#problem = undefined;
		this.#problemAt = undefined;
		this.#nextAt = undefined;
		if (was !== "idle") this.ports.changed();
	}

	/** The next search starts at its first page, with nothing of one before. */
	#toFirstPage(): void {
		this.#partial = [];
		this.#after = null;
		this.#page = 0;
	}

	#forget(): void {
		this.#since = Symbol("since");
		this.#known.forget();
		this.#partialFor = undefined;
		this.#firstPass = undefined;
		this.#toFirstPage();
		this.#extrasDue = false;
		this.#askedLinked = new Set();
		this.#askedPulls = new Set();
		this.#passes = 0;
		this.#linkedPass = new Map();
		this.#triedAt = new Map();
		this.#askingLinked = new Set();
		this.#passStartAt = undefined;
		this.#lastPassAt = undefined;
	}

	/** For `orchestrator status` and the board: how the source stands. */
	state(): Omit<GitHubStanding, "apis"> {
		const items = this.#mode === "idle" ? undefined : this.items();
		const notGiven = this.#known.beyond()?.count;
		const reading: GitHubFirstReading | undefined =
			this.#mode === "idle" || items !== undefined
				? undefined
				: this.#boardRefs().length === 0
					? { of: "linked" }
					: { of: "assigned", page: this.#page + 1 };
		const nextAt =
			this.#mode === "idle" ||
			this.#nextAt === undefined ||
			this.#outcome === "in_flight"
				? undefined
				: Math.max(this.#nextAt, this.#lastAt ?? this.#nextAt);
		return {
			state: this.#mode,
			...(this.#lastAt === undefined ? {} : { lastAt: this.#lastAt }),
			...(this.#outcome === undefined ? {} : { lastOutcome: this.#outcome }),
			...(nextAt === undefined ? {} : { nextAt }),
			...(() => {
				const restPoll = this.#freshness.lastRound();
				return restPoll === undefined ? {} : { restPoll };
			})(),
			...(this.#problem === undefined ? {} : { problem: this.#problem }),
			...(this.#problemAt === undefined ? {} : { problemAt: this.#problemAt }),
			...(reading === undefined ? {} : { reading }),
			...(items === undefined
				? {}
				: {
						assigned: items.filter(inPopulation).length,
						...(notGiven === undefined ? {} : { notGiven }),
					}),
			boards: this.#boardRefs().map(
				(ref) => this.#known.project(ref) ?? { ref },
			),
		};
	}

	/**
	 * The population as last read, and the items linked outside it
	 * (`KnownItems.items`). Undefined until the first pass is in.
	 */
	items(): readonly KnownItem[] | undefined {
		return this.#known.items();
	}

	/** The names GitHub answered with another (`KnownItems.renamed`). */
	renamed(): ItemNames {
		return this.#known.renamed();
	}

	/** When GitHub last gave item `key`; undefined: not since launch. */
	readAt(key: GitHubItemId): number | undefined {
		return this.#known.readAt(key);
	}

	/** The cards read on demand (`readNow`), as facts (`KnownItems.onDemandItems`). */
	onDemandItems(): readonly KnownItem[] {
		return this.#known.onDemandItems();
	}

	/** The registered Projects now, the ones that name one. */
	#boardRefs(): string[] {
		return this.ports
			.settings()
			.projects.filter((ref) => parseProjectRef(ref) !== undefined);
	}

	#random(): number {
		return this.ports.random();
	}

	/**
	 * The uncovered items this pass reads by URL: never read first, then the
	 * least recently read, ties at random (`fairPick`) — `linkedBatches`
	 * batches of `MAX_LINKED_ITEMS`, so none is starved by the cap.
	 */
	#linkedToRead(): GitHubItem[] {
		const uncovered = this.#known.uncovered();
		const picked = fairPick(
			[...uncovered.keys()],
			this.#known.linkedReadAt,
			MAX_LINKED_ITEMS * linkedBatches(uncovered.size, this.#rate),
			() => this.#random(),
		);
		return picked.map((key) => uncovered.get(key)!);
	}

	/** The ones whose details this pass reads: `MAX_WATCHED_PULLS`, fairly. */
	#pullsToRead(): string[] {
		return fairPick(
			this.#known.watchedPulls(),
			this.#known.pullReadAt,
			MAX_WATCHED_PULLS,
			() => this.#random(),
		);
	}

	/**
	 * The linked items the passes have not read, and the ones of them due a
	 * read on demand now: never read, or read once and not read again for
	 * `UNREAD_PASSES` passes (stale). The loop reads `read` as it sweeps the
	 * tasks (`readNow`), and raises only a read that failed. Undefined while
	 * not polling (idle).
	 * A pull request a task links whose details are not cached (never read,
	 * or older than its item: `KnownItems.detailsOf`) is a miss as its item is,
	 * searched or not, merged or open: every fact a reader uses is read
	 * through.
	 * Before the first complete pass nothing is due while that pass is on its
	 * way; once GitHub has erred on it, the linked items never read are,
	 * each read for its own answer.
	 */
	due(): LinkedDue | undefined {
		if (this.#mode !== "active") return undefined;
		const known = this.#known.found() !== undefined;
		const candidates = new Map(
			known ? this.#known.uncovered() : this.#known.linked(),
		);
		const unread: GitHubItem[] = [];
		const keys: GitHubItemId[] = [];
		for (const [key, item] of candidates) {
			const read = this.#known.hasRead(key);
			const since = this.#linkedPass.get(key);
			const stale =
				read &&
				known &&
				since !== undefined &&
				this.#passes - since >= UNREAD_PASSES;
			if (read && !stale) continue;
			unread.push(item);
			keys.push(key);
		}
		const linked = this.#known.linked();
		for (const [key, pull] of this.#known.taskPulls()) {
			if (keys.includes(key) || this.#known.detailsOf(pull) !== undefined)
				continue;
			const item = linked.get(key)!;
			candidates.set(key, item);
			unread.push(item);
			keys.push(key);
		}
		if (unread.length === 0) return { read: [], unread };
		const now = this.#now();
		const low = this.#lowRate(now);
		if (low !== undefined)
			return {
				read: [],
				unread,
				held: `${rateWords(low, now)} (その後に読む)`,
			};
		// The first pass on its way reads them itself, only once it erred;
		// and the request of extras that follows a pass at once (`#passDone`)
		// reads what it never asked before any is read on demand.
		if ((!known && this.#firstPass?.problem === undefined) || this.#extrasDue)
			return { read: [], unread };
		const left =
			MAX_LINKED_ITEMS -
			[...this.#triedAt.values()].filter((pass) => pass === this.#passes)
				.length;
		const open = keys.filter(
			(key) =>
				!this.#readingNow.has(itemId(candidates.get(key)!)) &&
				this.#triedAt.get(key) !== this.#passes &&
				// The request out asks it.
				!this.#askingLinked.has(key),
		);
		return {
			read: fairPick(open, this.#known.linkedReadAt, left, () =>
				this.#random(),
			).map((key) => candidates.get(key)!),
			unread,
		};
	}

	/**
	 * The next tick in `ms`. A pass's own interval is a blind wait (`paced`),
	 * on the pace; `#nextAt` is when it is due unstretched, the soonest it
	 * can come.
	 */
	#schedule(ms: number, paced = false): void {
		this.#timer?.();
		this.#nextAt = this.#now() + ms;
		this.#paced = paced;
		const run = (): void => {
			this.#timer = undefined;
			this.#paced = false;
			void this.tick();
		};
		this.#timer = paced
			? this.ports.pace.after(ms, run)
			: this.ports.after(ms, run);
	}

	#say(problem: string | undefined): void {
		if (problem !== undefined && problem !== this.#problem)
			this.ports.log(`[devhub] orchestrator GitHub items: ${problem}`);
		// The failing is one from its first error to the next read that
		// works, whatever words each error has (a request id or a time in
		// them differs every pass): its escalation's hour runs from its start.
		this.#problemAt =
			problem === undefined ? undefined : (this.#problemAt ?? this.#now());
		this.#problem = problem;
		if (problem !== undefined && this.#firstPass !== undefined)
			this.#firstPass = { ...this.#firstPass, problem };
	}

	/** GitHub's "blocked by" relations written (`githubWrites.ts`), and read back soon. */
	async writeBlockedBy(
		changes: readonly BlockedByWrite[],
	): Promise<readonly RefusedWrite[]> {
		const refused = await writeBlockedBy(this.ports, changes);
		// DevHub's own write: read back by a pass soon, not left to whether
		// REST's watches see it move.
		if (refused.length < changes.length) this.#wake();
		return refused;
	}

	/** A workflow's Project placement written (`placeWorkflow`), and read back soon. */
	async changeWorkflowPlacement(
		issue: GitHubItem,
		project: string,
		change: WorkflowPlacementChange,
	): Promise<void> {
		await placeWorkflow(this.ports, issue, project, change);
		// DevHub's own write: read back by a pass soon, not left to whether
		// REST's watches see the card move.
		this.#wake();
	}

	/**
	 * Why the Issues are read without their blockers, once GitHub refused
	 * the field (an API without issue dependencies): the sync then has
	 * nothing to read, and says so (`OrchestratorService`). Undefined: read.
	 */
	blockedByProblem(): string | undefined {
		return this.#blockedByRefused;
	}

	#blockedByRefused: string | undefined;

	/** What an answer says to what was `asked` (absent: not asked), with the rate as it left it. */
	#readingOf(
		answer: Parameters<typeof parseReading>[0],
		asked: Partial<Parameters<typeof parseReading>[1]>,
	): GitHubReading {
		const reading = parseReading(answer, {
			search: false,
			boards: [],
			linked: [],
			...asked,
		});
		this.#rate = this.ports.rate();
		return reading;
	}

	/** One request of items: without the blockers once GitHub refused them. */
	async #post(ask: GitHubAsk, token: string) {
		const answer = await this.ports.post(
			githubQuery(
				this.#blockedByRefused === undefined
					? ask
					: { ...ask, noBlockedBy: true },
			),
			token,
		);
		this.#watchBlockedBy(answer);
		return answer;
	}

	/** Whether `viewer` is not who the items kept were read as: the token changed. */
	#isAnother(viewer: string): boolean {
		return (
			this.#known.viewer !== undefined && !sameLogin(this.#known.viewer, viewer)
		);
	}

	/**
	 * An answer refusing `blockedBy` (an undefined field fails the whole
	 * request): read without it from now on, for this session, and said —
	 * the next request reads everything else again.
	 */
	#watchBlockedBy(answer: Pick<GraphQlAnswer<unknown>, "errors">): void {
		if (this.#blockedByRefused !== undefined) return;
		const refused = (answer.errors ?? []).find((one) =>
			/blockedBy/u.test(one.message ?? ""),
		);
		if (refused === undefined) return;
		this.#blockedByRefused = `GitHub refused an Issue's blockedBy (${refused.message ?? "no words"}): Issues are read without it, and the plan's dependencies are not synced with GitHub's blocked-by`;
		this.ports.log(`[devhub] orchestrator: ${this.#blockedByRefused}`);
	}

	/**
	 * Read one card (Issue or pull request) by URL now, for an operation
	 * that needs its facts and finds it unread (`docs/orchestrator.md`, "One
	 * controlling Issue"): the same fields as the linked read (`ITEM`), kept like
	 * one (`items` gives it from now on, until a pass reads it again;
	 * `onDemandItems` even before the first complete pass). Independent of
	 * the polling: it reads before the first pass, or not started.
	 * Concurrent reads of one card share one request; it gives up after
	 * `GITHUB_TIMEOUT_MS`. Throws, with GitHub's words, when the facts
	 * cannot be had: no token, the rate limit exhausted (with its reset),
	 * GitHub's error, not found or no access, the timeout. Gives the card's
	 * facts.
	 */
	readNow(asked: GitHubItem): Promise<KnownItem | undefined> {
		const key = itemId(asked);
		const running = this.#readingNow.get(key);
		if (running !== undefined) return running;
		const reading = this.#readOne(asked);
		this.#readingNow.set(key, reading);
		this.#triedAt.set(this.#known.keyOf(key), this.#passes);
		const done = () => {
			if (this.#readingNow.get(key) === reading) this.#readingNow.delete(key);
		};
		reading.then(done, done);
		return reading;
	}

	async #readOne(asked: GitHubItem): Promise<KnownItem | undefined> {
		// Independent of the polling: before the first complete pass,
		// or not started, it reads with the same token all the same.
		await Promise.resolve();
		const now = this.#now();
		const low = this.#lowRate(now);
		if (low !== undefined)
			throw limitReached(rateWords(low, now), low.resetAt, undefined, now);
		const token = tokenOf(await this.ports.token());
		let timer: (() => void) | undefined;
		const timeout = new Promise<never>((_, reject) => {
			timer = this.ports.after(GITHUB_TIMEOUT_MS, () => {
				reject(
					new Refusal(
						`GitHub が ${limitLength(GITHUB_TIMEOUT_MS)}以内に答えませんでした。もう一度試してください。`,
					),
				);
			});
		});
		let answer: Awaited<ReturnType<GitHubSourcePorts["post"]>>;
		const askedAt = this.#now();
		try {
			answer = await Promise.race([
				this.#post({ linked: [asked] }, token),
				timeout,
			]);
		} finally {
			timer?.();
		}
		const reading = this.#readingOf(answer, { linked: [asked] });
		// A token changed is said first: what another account cannot see is
		// not a card gone.
		if (this.#isAnother(reading.viewer))
			throw new Refusal(
				`GitHub のトークンが変わり、${this.#known.viewer} ではなく ${reading.viewer} として応答がありました。`,
			);
		const item = reading.linked.get(itemId(asked));
		if (item === undefined) {
			// Definitive only when GitHub answered the card itself as nothing
			// (null, not a node DevHub could not parse) with no error but "not
			// found" or "forbidden"; anything else may pass.
			const url = gitHubItemUrl(asked);
			const node = asRecord(answer.data)?.[linkedAlias(0)];
			const gone =
				(node === null || node === undefined) &&
				(answer.errors ?? []).every((one) =>
					CARD_GONE_TYPES.includes(one.type ?? ""),
				);
			if (gone)
				throw new CardGoneError(
					url,
					reading.problems.length > 0 ? reading.problems.join("; ") : undefined,
				);
			throw reading.problems.length > 0
				? githubRefused(reading.problems, reading.limited)
				: new Refusal(
						`GitHub に ${url} がないか、このトークンでは読めません。`,
					);
		}
		// A pull request is read with its details, whatever its state: what
		// the workflow's facts, the news and the board read of it.
		let detail: PullReading | undefined;
		if (item.kind === "pull") {
			const detailAnswer = await this.ports.post(
				githubQuery({ pulls: [item.nodeId] }),
				token,
			);
			const details = this.#readingOf(detailAnswer, {});
			if (!sameLogin(details.viewer, reading.viewer))
				throw new Refusal(
					"プルリクエストを読んでいる間に、GitHub のアカウントが変わりました。",
				);
			detail = details.pulls.get(item.nodeId);
			if (detail === undefined || details.problems.length > 0)
				throw details.problems.length > 0
					? githubRefused(details.problems, details.limited)
					: new Refusal("GitHub がプルリクエストの詳細を返しませんでした。");
			// More review threads than a page: read on to the last, so the
			// details are whole (`threadsAfter`).
			while (detail.threadsAfter !== undefined) {
				const answer = await this.ports.post(
					reviewThreadsQuery(item.nodeId, detail.threadsAfter),
					token,
				);
				const page = parseThreadsPage(answer, item.nodeId, reading.viewer);
				if (page === undefined)
					throw answer.errors?.length
						? graphQlRefusal(answer.errors)
						: new Refusal(
								"GitHub がプルリクエストのレビューの続きを返しませんでした。",
							);
				detail = withThreadsPage(detail, page);
			}
		}
		this.#known.tookOnDemand(
			itemId(asked),
			item,
			detail,
			reading.viewer,
			this.#now(),
			askedAt,
		);
		const key = this.#known.keyOf(itemId(asked));
		if (this.#linkedPass.has(key)) this.#linkedPass.set(key, this.#passes);
		this.ports.polled();
		const found = (list: readonly KnownItem[] | undefined) =>
			list?.find((one) => itemId(one) === key);
		return found(this.items()) ?? found(this.onDemandItems());
	}

	/** One request. Never two at once; none unless active. */
	async tick(): Promise<void> {
		if (this.#refreshing !== undefined) await this.#refreshing;
		if (this.#mode !== "active" || this.#inFlight !== undefined) return;
		const base = settledInterval(this.ports.settings().interval);
		// REST says nothing moved since the last pass began: the pass is not
		// needed, until the floor says to read regardless.
		const now = this.#now();
		if (
			this.#passBegins() &&
			this.#known.found() !== undefined &&
			this.#lastPassAt !== undefined &&
			now - this.#lastPassAt < PASS_FLOOR_MS &&
			!this.#woken &&
			this.#passAsked === this.#askedNow() &&
			!this.#known.unreadYet() &&
			this.#freshness.quiet(this.#lastPassAt) === true
		) {
			this.#schedule(nextDelay(base, this.#rate, now).ms, true);
			this.ports.changed();
			return;
		}
		this.#lastAt = now;
		if (this.#known.found() === undefined && this.#firstPass === undefined)
			this.#firstPass = { since: now };
		this.#outcome = "in_flight";
		this.#nextAt = undefined;
		this.ports.changed();
		const reading = unlessLetGo(() => this.#read());
		this.#inFlight = reading;
		try {
			await reading;
			this.#failures = 0;
			this.#outcome = "ok";
		} catch (error) {
			this.#failures += 1;
			this.#outcome = "failed";
			this.#say(failureText(error));
		} finally {
			this.#inFlight = undefined;
		}
		// Stopped meanwhile: no next tick.
		if (this.#mode !== "active") {
			this.ports.changed();
			return;
		}
		const delay = nextDelay(
			base,
			this.#rate,
			this.#now(),
			this.#failures,
			this.#page > 0 || this.#extrasDue,
		);
		const woken = this.#wakeDue && this.#failures === 0;
		this.#schedule(
			woken ? Math.min(delay.ms, MIN_PASS_GAP_MS) : delay.ms,
			!woken,
		);
		this.#wakeDue = false;
		this.ports.changed();
	}

	/**
	 * REST saw the population move: a full pass soon — `MIN_PASS_GAP_MS`
	 * after the last request at the soonest, and never sooner than a low rate
	 * limit allows.
	 */
	#wake(): void {
		if (this.#mode !== "active") return;
		this.#woken = true;
		if (this.#inFlight !== undefined) {
			this.#wakeDue = true;
			return;
		}
		const now = this.#now();
		if (this.#lowRate(now) !== undefined) return;
		const at = Math.max(now, (this.#lastAt ?? 0) + MIN_PASS_GAP_MS);
		// A paced tick may be later than `#nextAt` (stretched): a wake is
		// not, so it takes the sooner of the two, unstretched.
		if (this.#nextAt === undefined || at < this.#nextAt || this.#paced)
			this.#schedule(Math.min(at, this.#nextAt ?? at) - now);
	}

	/**
	 * The registered Projects: a pass asked with others is not the latest
	 * word (a Project just registered is only a baseline to REST).
	 */
	#askedNow(): string {
		return JSON.stringify(this.#boardRefs());
	}

	/**
	 * Read these items again, now — REST saw them move: one request of them
	 * by URL (`resource(url:)`), with the details of the open pull requests
	 * among them. Kept as the latest word on each until a pass reads it again.
	 * Queued behind any request out (one at a time); a failure is said like a
	 * pass's, and the next pass reads them anyway.
	 */
	refresh(items: readonly GitHubItem[]): Promise<void> {
		const run = async (): Promise<void> => {
			if (this.#inFlight !== undefined) await this.#inFlight;
			if (this.#mode !== "active" || items.length === 0) return;
			const token = tokenOf(await this.ports.token());
			const keys = new Set(items.map(itemId));
			const pulls = this.#known
				.openPulls()
				.filter((item) => keys.has(itemId(item)))
				.map((item) => item.nodeId);
			const askedAt = this.#now();
			const answer = this.#asking().after(
				await this.#post(
					{ linked: items, ...(pulls.length === 0 ? {} : { pulls }) },
					token,
				),
			);
			const reading = this.#readingOf(answer, { linked: items });
			if (reading.problems.length > 0) this.#say(reading.problems.join("; "));
			if (this.#isAnother(reading.viewer)) return;
			this.#known.tookMoved(reading, this.#now(), askedAt);
			this.ports.polled();
		};
		const queued = (this.#refreshing ?? Promise.resolve())
			.then(() => unlessLetGo(run))
			.catch((error: unknown) => {
				this.#say(`reading what moved: ${failureText(error)}`);
			});
		this.#refreshing = queued;
		void queued.finally(() => {
			if (this.#refreshing === queued) this.#refreshing = undefined;
		});
		return queued;
	}

	/**
	 * What this tick asks: the pass's next page, or its extras alone — a
	 * pass's own with no Project registered (nothing to search).
	 */
	#ask(registered: readonly string[]): GitHubAsk {
		if (this.#page > 0) return { search: { after: this.#after } };
		const extras: GitHubAsk = {
			boards: registered.map((ref) => parseProjectRef(ref)!),
			linked: this.#linkedToRead(),
			pulls: this.#pullsToRead(),
		};
		return this.#extrasDue || registered.length === 0
			? extras
			: { search: { after: null }, ...extras };
	}

	/** A request that is out: stopped under it, or begun anew, what it says is nobody's. */
	#asking(): StandingAct<void> {
		const since = this.#since;
		return standing(() => {
			if (this.#since !== since) throw new LetGo();
		});
	}

	async #read(): Promise<void> {
		// A promise from the first line on: `tick` holds it as the one in flight.
		await Promise.resolve();
		const token = tokenOf(await this.ports.token());
		if (this.#mode === "idle") return;
		const asking = this.#asking();
		const registered = this.#boardRefs();
		// The registered Projects changed: a search read under others is
		// theirs (let go, never reused if they come back), and a pass under
		// way starts again under these.
		const key = this.#known.projectsKey();
		this.#known.letGoSearchOfOthers(key);
		if (this.#page > 0 && this.#partialFor !== key) {
			this.#toFirstPage();
		}
		const starts = this.#passBegins();
		const ask = this.#ask(registered);
		const asked = {
			search: ask.search !== undefined,
			boards: ask.boards === undefined ? [] : registered,
			linked: ask.linked ?? [],
		};
		if (starts) {
			this.#partialFor = key;
			this.#passStartAt = this.#now();
			this.#passAsked = this.#askedNow();
			this.#woken = false;
		}
		this.#askingLinked = this.#keysOf(asked.linked);
		let answer: Awaited<ReturnType<GitHubSourcePorts["post"]>>;
		const askedAt = this.#now();
		try {
			answer = asking.after(await this.#post(ask, token));
		} finally {
			this.#askingLinked = new Set();
		}
		const reading = this.#readingOf(answer, asked);
		this.#say(
			reading.problems.length === 0 ? undefined : reading.problems.join("; "),
		);
		this.#apply(reading, ask, starts, askedAt);
	}

	/** `starts`: the request, sent at `askedAt`, began a pass (`#read`). */
	#apply(
		reading: GitHubReading,
		ask: GitHubAsk,
		starts: boolean,
		askedAt: number,
	): void {
		if (this.#isAnother(reading.viewer)) {
			this.ports.log(
				`[devhub] orchestrator GitHub items: the viewer is ${reading.viewer} now, not ${this.#known.viewer}`,
			);
			this.#forget();
			this.#known.viewer = reading.viewer;
			return;
		}
		this.#known.viewer = reading.viewer;
		const extras = ask.boards !== undefined;
		if (extras) {
			this.#extrasDue = false;
			// The ones not asked this time keep what was last read: a fair share
			// is read each pass (`#linkedToRead`).
			this.#known.tookExtras(reading, this.#now(), askedAt);
			for (const key of reading.linked.keys())
				this.#linkedPass.set(this.#known.keyOf(key), this.#passes);
			this.#askedLinked = this.#keysOf(ask.linked ?? []);
			// All the pass asked, not its last request alone: one answered
			// incompletely is not asked again until the next pass.
			this.#askedPulls = new Set([
				...(starts ? [] : this.#askedPulls),
				...(ask.pulls ?? []),
			]);
		}
		const page = reading.search;
		if (page !== undefined) {
			this.#partial.push(...page.items);
			this.#known.tookPage(page.items, this.#now(), askedAt);
			if (page.next !== null) {
				this.#after = page.next;
				this.#page += 1;
			} else {
				this.#known.tookSearch(this.#partial, page.count, this.#partialFor);
				this.#passDone();
			}
		} else if (starts) this.#passDone(); // no Project: the pass was its extras
		this.#known.letGo(this.#partial);
		// A linked item newly uncovered starts counting its passes unread now.
		if (this.#known.found() !== undefined) {
			const uncovered = this.#known.uncovered();
			for (const key of [...this.#linkedPass.keys()])
				if (!uncovered.has(key)) this.#linkedPass.delete(key);
			for (const key of uncovered.keys())
				if (!this.#linkedPass.has(key)) this.#linkedPass.set(key, this.#passes);
		}
		this.ports.polled();
	}

	/**
	 * A pass complete: the search's last page read, or with no Project
	 * registered its extras (`KnownItems.found`).
	 */
	#passDone(): void {
		this.#firstPass = undefined;
		this.#lastPassAt = this.#passStartAt;
		this.#toFirstPage();
		this.#passes += 1;
		// What the extras never read yet (at launch: what the pass just
		// named): one request of them follows. Ones read before wait their
		// fair turn at the next pass.
		this.#extrasDue =
			this.#known
				.watchedPulls()
				.some(
					(id) => !this.#askedPulls.has(id) && !this.#known.pullReadAt.has(id),
				) ||
			[...this.#known.uncovered().keys()].some(
				(key) =>
					!this.#askedLinked.has(key) && !this.#known.linkedReadAt.has(key),
			);
	}
}
