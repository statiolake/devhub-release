/**
 * What tells the orchestrator's GitHub source (`githubItems.ts`) that
 * something moved: REST's conditional requests, every `FRESH_MS`, free while
 * nothing moves (a 304 costs nothing of the primary rate limit). GraphQL is
 * then asked only for what moved (`docs/orchestrator.md`, "What DevHub reads
 * from GitHub").
 *
 * **What is asked, each round** (one token read a round):
 * - **the population's membership**, while a Project is registered (with
 *   none, nothing is searched, so there is none to watch): `GET
 *   /issues?filter=assigned&state=open` (the open Issues and pull requests
 *   assigned to the viewer, up to `POPULATION_PAGES` pages) — a change in
 *   *which* items it lists wakes a full pass (`wake`); a change of an
 *   item's content is not one (its own watch below says so);
 * - **each registered Project's cards**: `GET /{orgs|users}/{owner}/
 *   projectsV2/{number}/items?q=is:open assignee:@me` (up to `BOARD_PAGES`
 *   pages) — a card added, removed or moved (its `updated_at`) wakes a pass,
 *   because a lane is what the workflow facts are read off and moving a card
 *   moves nothing on the Issue;
 * - **each tracked item** — every item the source gives (the population and
 *   the items the open tasks link; closed and merged ones every
 *   `CLOSED_EVERY` rounds): an Issue's `GET /repos/{o}/{r}/issues/{n}`, a
 *   pull request's `GET /repos/{o}/{r}/pulls/{n}` and, while open, its head
 *   commit's check runs and combined status — a change has the source read
 *   those items again (`refresh`, one GraphQL request for up to
 *   `MAX_LINKED_ITEMS` of them, their pull request details included);
 * - **`GET /notifications`**, as a wake-up only (`Last-Modified`, its
 *   `X-Poll-Interval` honoured by the client; never marked read): a thread
 *   about a tracked item refreshes it; one about another item that asks
 *   something of the viewer (assigned, review requested, mentioned) wakes a
 *   pass. A token that may not read notifications loses only this, said once.
 *
 * **Health.** The source skips a scheduled pass only while this is `quiet`:
 * the membership and every Project were read without a failure in a round
 * that began after the pass did, and nothing woke a pass since. Any failure
 * (no token, a refusal, a limit, a Project REST does not know) is `problem`,
 * and the source then passes at its interval as it always has.
 *
 * **Its budget**: the round waits `FRESH_MS`, or longer when it sent more
 * than `REQUESTS_PER_MINUTE` would allow — GitHub's secondary limits count
 * requests, 304s included, and the Workspace watcher shares the client.
 */

import type { RestAnswer } from "../shell/githubRest.js";
import { GitHubUnavailable } from "../shell/githubHttp.js";
import { parseProjectRef } from "../../model/orchestratorSettings.js";
import { describeFailure } from "../../model/describeFailure.js";
import type { PollPace } from "../shell/pollCadence.js";

/** How often a round asks, at most. */
export const FRESH_MS = 20_000;
/** What a round's requests may average to, per minute. */
export const REQUESTS_PER_MINUTE = 240;
/** Pages of the assigned items read (100 a page). */
export const POPULATION_PAGES = 3;
/** Pages of a Project's cards read (100 a page). */
export const BOARD_PAGES = 5;
/** A closed or merged item is asked about every this many rounds. */
export const CLOSED_EVERY = 6;
/** How many items one `refresh` reads (the source's `MAX_LINKED_ITEMS`). */
export const REFRESH_BATCH = 20;
/** Notification reasons that ask something of the viewer: a pass looks. */
const WAKING_REASONS = new Set([
	"assign",
	"review_requested",
	"mention",
	"team_mention",
	"manual",
]);

/** Notification reasons that are news for a task's member (`mention` event). */
const ASKING_REASONS = new Set(["mention", "team_mention", "review_requested"]);

/**
 * What REST says of an item that GraphQL's reading does not carry
 * (`docs/orchestrator.md`, "News for the member"): a pull request that can no longer
 * merge cleanly (`mergeable_state` `dirty`), and the newest notification
 * that mentions the viewer or asks it for a review.
 */
export interface RestSignals {
	/** Read for this pull request: whether it conflicts. Absent: not read yet. */
	readonly conflict?: boolean;
	/**
	 * The notifications read: the newest asking the viewer, or null (none).
	 * Absent: not read yet (since a start, or never readable).
	 */
	readonly asked?: {
		readonly reason: "mention" | "review_requested";
		/** The thread's `updated_at`: one mark per notification. */
		readonly at: string;
	} | null;
}

/** One item the source reads, as this watches it. */
export interface TrackedItem {
	readonly kind: "issue" | "pr";
	/** Its URL, as the source reads it by (`resource(url:)`). */
	readonly url: string;
	/** `owner/name`. */
	readonly repo: string;
	readonly number: number;
	readonly open: boolean;
}

/** What the watch reads from, and tells. */
export interface FreshnessPorts {
	readonly rest: {
		get(
			path: string,
			token: string,
			options?: { readonly pages?: number },
		): Promise<RestAnswer>;
	};
	readonly token: () => Promise<
		{ readonly token: string } | { readonly problem: string }
	>;
	/** The items to watch now. */
	readonly tracked: () => readonly TrackedItem[];
	/** The registered Projects (`owner/number`). */
	readonly boards: () => readonly string[];
	/** Read these items again (one request). */
	readonly refresh: (urls: readonly string[]) => Promise<void>;
	/** The population may have changed: a full pass, soon. */
	readonly wake: () => void;
	readonly setTimer: (ms: number, run: () => void) => { cancel(): void };
	/**
	 * What the wait between rounds is armed on, stretched while nobody is
	 * looking (`main/shell/pollCadence.ts`); `setTimer` when not given. Never
	 * sooner than the wait asked for, so the budget holds.
	 */
	readonly pace?: PollPace;
	readonly now?: () => number;
	readonly log?: (line: string) => void;
	/** How the rounds stand changed (`lastRound`): the board shows it. */
	readonly changed?: () => void;
	/** The round's least interval (default `FRESH_MS`). */
	readonly freshMs?: number;
}

/** The last round: when it began, and how it ended (`problem`: why it failed). */
export interface FreshnessRound {
	readonly at: number;
	readonly outcome: "ok" | "failed" | "in_flight";
	readonly problem?: string;
}

/** `https://github.com/o/r/issues/5` → `o/r#5`, lower case. */
function keyOf(repo: string, number: number): string {
	return `${repo.toLowerCase()}#${String(number)}`;
}

/** A notification subject's API URL (`…/repos/o/r/pulls/5`) as a key. */
export function subjectKey(url: unknown): string | undefined {
	if (typeof url !== "string") return undefined;
	const match = /\/repos\/([^/]+\/[^/]+)\/(?:issues|pulls)\/(\d+)$/u.exec(url);
	return match?.[1] === undefined || match[2] === undefined
		? undefined
		: keyOf(match[1], Number(match[2]));
}

function record(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

export class GitHubFreshness {
	#running = false;
	#timer: { cancel(): void } | undefined;
	#round = 0;
	/** When the last round began whose membership and Projects were all read. */
	#healthyAt: number | undefined;
	/** When a round last saw the population move. */
	#changedAt: number | undefined;
	#problem: string | undefined;
	#lastRound: FreshnessRound | undefined;
	/** The membership as last read, and each Project's cards. */
	#members: string | undefined;
	readonly #cards = new Map<string, string>();
	/** Which owner kind each registered Project is under, once found. */
	readonly #boardOwners = new Map<string, "orgs" | "users">();
	/** Notifications: the newest `updated_at` seen; off once refused. */
	#notifiedUpTo: string | undefined;
	/** Whether REST last read each pull request as conflicting, by key (`o/r#5`); absent: not read. */
	readonly #conflicts = new Map<string, boolean>();
	/** The newest notification asking something of the viewer, by item key. */
	readonly #asked = new Map<string, NonNullable<RestSignals["asked"]>>();

	/** What REST says of `repo#number` beyond GraphQL's reading. */
	signals(repo: string, number: number): RestSignals {
		const key = keyOf(repo, number);
		const conflict = this.#conflicts.get(key);
		return {
			...(conflict === undefined ? {} : { conflict }),
			...(this.#notifiedUpTo === undefined
				? {}
				: { asked: this.#asked.get(key) ?? null }),
		};
	}
	#notificationsOff: string | undefined;
	/** What each tracked URL's REST answers were, by URL key. */
	readonly #stamps = new Map<string, string>();

	constructor(private readonly ports: FreshnessPorts) {}

	#now(): number {
		return (this.ports.now ?? Date.now)();
	}

	start(): void {
		if (this.#running) return;
		this.#running = true;
		this.#schedule(0);
	}

	/** Stop, and forget what was seen: a restart begins from a baseline. */
	stop(): void {
		this.#running = false;
		this.#timer?.cancel();
		this.#timer = undefined;
		this.#healthyAt = undefined;
		this.#changedAt = undefined;
		this.#problem = undefined;
		this.#lastRound = undefined;
		this.#members = undefined;
		this.#cards.clear();
		this.#stamps.clear();
		this.#notifiedUpTo = undefined;
		this.#conflicts.clear();
		this.#asked.clear();
	}

	/**
	 * Whether a pass begun at `since` is still the latest word, as far as REST
	 * can tell: healthy, read in full since, and nothing moved since.
	 */
	quiet(since: number): boolean {
		return (
			this.#running &&
			this.#problem === undefined &&
			this.#healthyAt !== undefined &&
			this.#healthyAt >= since &&
			(this.#changedAt === undefined || this.#changedAt < since)
		);
	}

	/** Why passes are not being skipped, when something failed. */
	problem(): string | undefined {
		return this.#problem;
	}

	/** The last round (REST's poll), for the board's GitHub card. */
	lastRound(): FreshnessRound | undefined {
		return this.#lastRound;
	}

	/** Why notifications are not read, when they are not. */
	notificationsProblem(): string | undefined {
		return this.#notificationsOff;
	}

	/** The next round in `ms`; a blind wait (`paced`) on the pace. */
	#schedule(ms: number, paced = false): void {
		this.#timer?.cancel();
		const run = (): void => {
			this.#timer = undefined;
			void this.round();
		};
		this.#timer =
			paced && this.ports.pace !== undefined
				? this.ports.pace.after(ms, run)
				: this.ports.setTimer(ms, run);
	}

	/** One round. Exposed for tests; the timer runs it otherwise. */
	async round(): Promise<void> {
		if (!this.#running) return;
		const began = this.#now();
		this.#round += 1;
		const before = this.#lastRound;
		this.#lastRound = { at: began, outcome: "in_flight" };
		let sent = 0;
		const get = (path: string, token: string, pages = 1) => {
			sent += pages;
			return this.ports.rest.get(path, token, { pages });
		};
		try {
			const credentials = await this.ports.token();
			if ("problem" in credentials) throw new Error(credentials.problem);
			const token = credentials.token;
			let moved = false;
			const refresh = new Set<string>();
			// The population's membership: none to watch with no Project
			// registered (nothing is searched).
			if (this.ports.boards().length === 0) this.#members = undefined;
			else {
				const assigned = await get(
					"/issues?filter=assigned&state=open&sort=created&direction=desc&per_page=100",
					token,
					POPULATION_PAGES,
				);
				if (!Array.isArray(assigned.body))
					throw new Error("GitHub did not list the items assigned to me.");
				const members = (assigned.body as unknown[])
					.map((one) => String(record(one)?.["html_url"] ?? ""))
					.sort()
					.join(" ");
				if (this.#members !== undefined && this.#members !== members)
					moved = true;
				this.#members = members;
			}
			// Each registered Project's cards.
			for (const ref of this.ports.boards()) {
				const cards = await this.#readBoard(ref, token, get);
				const before = this.#cards.get(ref);
				if (before !== undefined && before !== cards) moved = true;
				this.#cards.set(ref, cards);
			}
			// Notifications: a wake-up, never a condition of health.
			if (this.#notificationsOff === undefined) {
				const woke = await this.#readNotifications(token, get);
				if (woke.pass) moved = true;
				for (const key of woke.items) refresh.add(key);
			}
			// Each tracked item.
			const tracked = this.ports.tracked();
			const byKey = new Map(
				tracked.map((one) => [keyOf(one.repo, one.number), one] as const),
			);
			for (const item of tracked) {
				if (!item.open && this.#round % CLOSED_EVERY !== 1) continue;
				const key = keyOf(item.repo, item.number);
				const stamp = await this.#stampOf(item, token, get);
				const before = this.#stamps.get(key);
				if (before !== undefined && before !== stamp) refresh.add(key);
				this.#stamps.set(key, stamp);
			}
			for (const key of [...this.#stamps.keys()])
				if (!byKey.has(key)) this.#stamps.delete(key);
			// Everything read: health holds from this round's start.
			this.#healthyAt = began;
			this.#problem = undefined;
			if (moved) {
				this.#changedAt = began;
				this.ports.wake();
			}
			const urls = [...refresh].flatMap((key) => {
				const one = byKey.get(key);
				return one === undefined ? [] : [one.url];
			});
			this.#lastRound = { at: began, outcome: "ok" };
			for (let at = 0; at < urls.length; at += REFRESH_BATCH)
				await this.ports.refresh(urls.slice(at, at + REFRESH_BATCH));
		} catch (error: unknown) {
			const problem = `REST change detection: ${describeFailure(error)}`;
			if (problem !== this.#problem)
				this.ports.log?.(`[devhub] orchestrator GitHub items: ${problem}`);
			this.#problem = problem;
			// A refresh's own failure is the source's to say; the round's
			// reads were done by then.
			if (this.#lastRound?.outcome !== "ok")
				this.#lastRound = { at: began, outcome: "failed", problem };
		}
		// Every failure is on the card at once; a success after one too.
		if (
			this.#lastRound?.outcome === "failed" ||
			before?.outcome !== this.#lastRound?.outcome
		)
			this.ports.changed?.();
		if (!this.#running) return;
		const base = this.ports.freshMs ?? FRESH_MS;
		this.#schedule(
			Math.max(base, Math.ceil((sent * 60_000) / REQUESTS_PER_MINUTE)),
			true,
		);
	}

	/**
	 * What a Project's assigned open cards are now: each card's id and when it
	 * last moved. The owner is an organisation or a user, and REST names the
	 * two apart: the first that answers is remembered.
	 */
	async #readBoard(
		ref: string,
		token: string,
		get: (path: string, token: string, pages?: number) => Promise<RestAnswer>,
	): Promise<string> {
		const project = parseProjectRef(ref);
		if (project === undefined)
			throw new Error(`Invalid GitHub Project: ${ref}`);
		const q = encodeURIComponent("is:open assignee:@me");
		const kinds = this.#boardOwners.has(ref)
			? [this.#boardOwners.get(ref)!]
			: (["orgs", "users"] as const);
		for (const kind of kinds) {
			let answer: RestAnswer;
			try {
				answer = await get(
					`/${kind}/${encodeURIComponent(project.owner)}/projectsV2/${String(project.number)}/items?per_page=100&q=${q}`,
					token,
					BOARD_PAGES,
				);
			} catch (error: unknown) {
				if (error instanceof GitHubUnavailable && error.status === 404)
					continue;
				throw error;
			}
			if (!Array.isArray(answer.body))
				throw new Error(`Project ${ref}: GitHub did not list its cards.`);
			this.#boardOwners.set(ref, kind);
			return (answer.body as unknown[])
				.map((one) => {
					const card = record(one);
					return `${String(card?.["id"] ?? "")}@${String(card?.["updated_at"] ?? "")}`;
				})
				.sort()
				.join(" ");
		}
		throw new Error(
			`Project ${ref}: REST answered no such Project (neither an organisation's nor a user's)`,
		);
	}

	/** New notification threads: the items they are about, and whether one wakes a pass. */
	async #readNotifications(
		token: string,
		get: (path: string, token: string, pages?: number) => Promise<RestAnswer>,
	): Promise<{ pass: boolean; items: string[] }> {
		let answer: RestAnswer;
		try {
			answer = await get("/notifications?per_page=50", token);
		} catch (error: unknown) {
			if (
				error instanceof GitHubUnavailable &&
				(error.status === 401 || error.status === 403 || error.status === 404)
			) {
				this.#notificationsOff = `notifications are not read (${describeFailure(error)}); the other watches still are`;
				this.ports.log?.(
					`[devhub] orchestrator GitHub items: ${this.#notificationsOff}`,
				);
				return { pass: false, items: [] };
			}
			throw error;
		}
		const threads = Array.isArray(answer.body)
			? (answer.body as unknown[]).flatMap((one) => {
					const thread = record(one);
					return thread === undefined ? [] : [thread];
				})
			: [];
		const newest = threads
			.map((one) => String(one["updated_at"] ?? ""))
			.sort()
			.at(-1);
		const since = this.#notifiedUpTo;
		// Read once, even empty: from then on every thread newer is news.
		this.#notifiedUpTo =
			newest === undefined || (since !== undefined && since > newest)
				? (since ?? "")
				: newest;
		// The first read is the baseline: what was there before is not news.
		if (since === undefined || !answer.changed)
			return { pass: false, items: [] };
		const items: string[] = [];
		let pass = false;
		for (const thread of threads) {
			if (String(thread["updated_at"] ?? "") <= since) continue;
			const key = subjectKey(record(thread["subject"])?.["url"]);
			if (key !== undefined) items.push(key);
			const reason = String(thread["reason"] ?? "");
			if (key !== undefined && ASKING_REASONS.has(reason))
				this.#asked.set(key, {
					reason:
						reason === "review_requested" ? "review_requested" : "mention",
					at: String(thread["updated_at"] ?? ""),
				});
			if (WAKING_REASONS.has(String(thread["reason"] ?? ""))) pass = true;
		}
		return { pass, items };
	}

	/** What REST says of a tracked item now, as one comparable string. */
	async #stampOf(
		item: TrackedItem,
		token: string,
		get: (path: string, token: string, pages?: number) => Promise<RestAnswer>,
	): Promise<string> {
		const [owner, name] = item.repo.split("/");
		const repo = `/repos/${encodeURIComponent(owner ?? "")}/${encodeURIComponent(name ?? "")}`;
		try {
			if (item.kind === "issue")
				return (await get(`${repo}/issues/${String(item.number)}`, token))
					.stamp;
			const pull = await get(`${repo}/pulls/${String(item.number)}`, token);
			const stamps = [pull.stamp];
			// `mergeable_state` `dirty`: it no longer merges cleanly.
			const key = keyOf(item.repo, item.number);
			this.#conflicts.set(
				key,
				record(pull.body)?.["mergeable_state"] === "dirty",
			);
			const head = record(record(pull.body)?.["head"]);
			const sha = typeof head?.["sha"] === "string" ? head["sha"] : undefined;
			if (item.open && sha !== undefined) {
				const commit = `${repo}/commits/${encodeURIComponent(sha)}`;
				stamps.push(
					(await get(`${commit}/check-runs?per_page=100`, token)).stamp,
					(await get(`${commit}/status`, token)).stamp,
				);
			}
			return stamps.join("|");
		} catch (error: unknown) {
			// Gone, or no longer readable: that is news for the source, whose
			// own read says what GitHub says of it.
			if (
				error instanceof GitHubUnavailable &&
				(error.status === 404 || error.status === 410)
			)
				return `gone ${String(error.status)}`;
			throw error;
		}
	}
}
