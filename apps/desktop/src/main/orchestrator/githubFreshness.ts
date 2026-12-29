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
 *   assigned to the viewer, every page) — a change in
 *   *which* items it lists wakes a full pass (`wake`); a change of an
 *   item's content is not one (its own watch below says so);
 * - **each registered Project's cards**: `GET /{orgs|users}/{owner}/
 *   projectsV2/{number}/items?q=is:open assignee:@me` (every page) — a card added, removed or moved (its `updated_at`) wakes a pass,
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
 *   `X-Poll-Interval` honoured by the client; never marked read), as far
 *   back as the newest one seen before: a thread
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
 * **Its budget** is the one bound: no list is cut at a number of pages, for
 * what lay past it would move and nobody would hear. The round waits `FRESH_MS`, or longer when it sent more
 * than `REQUESTS_PER_MINUTE` would allow — GitHub's secondary limits count
 * requests, 304s included, and the Workspace watcher shares the client.
 */

import { tokenOf } from "../shell/ghCli.js";
import { Refusal } from "../../model/refusal.js";
import { LetGo, standing, unlessLetGo } from "../standing.js";
import type { FreshnessRound } from "../../model/githubHealth.js";
import { asRecord, recordsIn } from "../../model/record.js";
import { failureText } from "../../model/failure.js";
import {
	type GitHubItem,
	type GitHubItemId,
	type ItemSummary,
	type KnownItem,
	isItemOpen,
	itemId,
} from "../../model/github.js";
import {
	PROJECT_OWNER_KINDS,
	type ProjectOwnerKind,
	projectPath,
	type GitHubRest,
	type RestAnswer,
	REST_PER_MINUTE,
	itemPath,
	repoPath,
	checkStamps,
} from "../shell/githubRest.js";
import {
	GITHUB_PAGE,
	GitHubUnavailable,
	isNotThere,
} from "../shell/githubHttp.js";
import { parseProjectRef } from "../../model/projectRef.js";
import { restSummaryOf } from "../shell/githubItemParts.js";
import { MAX_LINKED_ITEMS } from "./githubPace.js";
import { MINE_OPEN } from "./githubQuery.js";
import type { GitHubSourcePorts, GitHubItemSource } from "./githubItems.js";
import type { KnownItems, KnownItemsPorts } from "./knownItems.js";

/** How often a round asks, at most. */
export const FRESH_MS = 20_000;
/**
 * What a round's requests may average to, per minute: a fifth of what the
 * client sends is left to the Workspace watcher, which shares it.
 */
export const REQUESTS_PER_MINUTE = REST_PER_MINUTE * 0.8;
/** A closed or merged item is asked about every this many rounds. */
export const CLOSED_EVERY = 6;
/** Notification reasons that are news for a task's member (`mention` event). */
const ASKING_REASONS = new Set(["mention", "team_mention", "review_requested"]);

/** Notification reasons that ask something of the viewer: a pass looks. */
const WAKING_REASONS = new Set([...ASKING_REASONS, "assign", "manual"]);

/**
 * What REST says of an item that GraphQL's reading does not carry
 * (`docs/orchestrator.md`, "News for the member"): a pull request that can no longer
 * merge cleanly (`mergeable_state` `dirty`), and the newest notification
 * that mentions the viewer or asks it for a review.
 */
export interface RestSignals {
	/** Read for this pull request: whether it conflicts. Absent: not read yet. */
	readonly conflict?: KnownItem["conflict"];
	/**
	 * The notifications read: the newest asking the viewer, or null (none).
	 * Absent: not read yet (since a start, or never readable).
	 */
	readonly asked?: KnownItem["asked"];
}

/** What the watch reads from, and tells. */
export interface FreshnessPorts
	extends Pick<GitHubSourcePorts, "token" | "after" | "pace" | "now" | "log"> {
	/** How `item` stands, by REST's answer to a request sent at `at`. */
	readonly stands: (item: GitHubItem, summary: ItemSummary, at: number) => void;
	readonly rest: Pick<GitHubRest, "get">;
	/** The items to watch now. */
	readonly tracked: KnownItems["tracked"];
	/** The registered Projects (`owner/number`). */
	readonly boards: KnownItemsPorts["boards"];
	/** Read these items again (one request). */
	readonly refresh: GitHubItemSource["refresh"];
	/** The population may have changed: a full pass, soon. */
	readonly wake: () => void;
	/** How the rounds stand changed (`lastRound`): the board shows it. */
	readonly changed: () => void;
}

/** How a round asks REST: with `more`, on past each page it says yes of. */
type Get = (
	path: string,
	token: string,
	more?: (page: unknown) => boolean,
) => Promise<RestAnswer>;

/** `more` for a list that is read to its end. */
const toTheEnd = (): boolean => true;

/** A notification subject's API URL (`…/repos/o/r/pulls/5`) as a key. */
export function notificationKey(url: unknown): GitHubItemId | undefined {
	if (typeof url !== "string") return undefined;
	const match = /\/repos\/([^/]+)\/([^/]+)\/(?:issues|pulls)\/(\d+)$/u.exec(
		url,
	);
	return match === null
		? undefined
		: itemId({
				owner: match[1]!,
				repository: match[2]!,
				number: Number(match[3]),
			});
}

export class GitHubFreshness {
	#running = false;
	#timer: (() => void) | undefined;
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
	readonly #boardOwners = new Map<string, ProjectOwnerKind>();
	/** Notifications: the newest `updated_at` seen; off once refused. */
	#notifiedUpTo: string | undefined;
	/** Whether REST last read each pull request as conflicting, by key (`o/r#5`); absent: not read. */
	readonly #conflicts = new Map<GitHubItemId, boolean>();
	/** The newest notification asking something of the viewer, by item key. */
	readonly #asked = new Map<GitHubItemId, NonNullable<RestSignals["asked"]>>();

	/** What REST says of `repo#number` beyond GraphQL's reading. */
	signals(item: GitHubItem): RestSignals {
		const key = itemId(item);
		const conflict = this.#conflicts.get(key);
		return {
			...(conflict === undefined ? {} : { conflict }),
			...(this.#notifiedUpTo === undefined
				? {}
				: { asked: this.#asked.get(key) ?? null }),
		};
	}
	#notificationsOff: string | undefined;
	/** What each tracked item's REST answers were, by id. */
	readonly #stamps = new Map<GitHubItemId, string>();

	constructor(private readonly ports: FreshnessPorts) {}

	#now(): number {
		return this.ports.now();
	}

	/** What it runs as since it last started; a round of an earlier one says nothing. */
	#since = Symbol("start");

	start(): void {
		if (this.#running) return;
		this.#running = true;
		this.#since = Symbol("start");
		this.#schedule(0);
	}

	/** Stop, and forget what was seen: a restart begins from a baseline. */
	stop(): void {
		this.#running = false;
		this.#timer?.();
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

	/** The last round (REST's poll), for the GitHub card. */
	lastRound(): FreshnessRound | undefined {
		if (this.#lastRound === undefined || this.#problem === undefined)
			return this.#lastRound;
		return { ...this.#lastRound, problem: this.#problem };
	}

	/** Why notifications are not read, when they are not. */
	notificationsProblem(): string | undefined {
		return this.#notificationsOff;
	}

	/** The next round in `ms`; a blind wait (`paced`) on the pace. */
	#schedule(ms: number, paced = false): void {
		this.#timer?.();
		const run = (): void => {
			this.#timer = undefined;
			void this.round();
		};
		this.#timer = paced
			? this.ports.pace.after(ms, run)
			: this.ports.after(ms, run);
	}

	/** One round. Exposed for tests; the timer runs it otherwise. */
	round(): Promise<void> {
		return unlessLetGo(() => this.#oneRound());
	}

	async #oneRound(): Promise<void> {
		if (!this.#running) return;
		const began = this.#now();
		this.#round += 1;
		const before = this.#lastRound;
		this.#lastRound = { at: began, outcome: "in_flight" };
		const since = this.#since;
		// Stopped under it, or started again: what it saw is forgotten.
		const stands = standing(() => {
			if (!this.#running || this.#since !== since) throw new LetGo();
		});
		let sent = 0;
		const get: Get = async (path, token, more) => {
			sent += 1;
			const answer = stands.after(
				await this.ports.rest.get(
					path,
					token,
					more === undefined ? {} : { more },
				),
			);
			sent += answer.pages - 1;
			return answer;
		};
		try {
			const token = tokenOf(stands.after(await this.ports.token()));
			let moved = false;
			const refresh = new Set<GitHubItemId>();
			// The population's membership: none to watch with no Project
			// registered (nothing is searched).
			if (this.ports.boards().length === 0) this.#members = undefined;
			else {
				const assigned = await get(
					`/issues?filter=assigned&state=open&sort=created&direction=desc&per_page=${String(GITHUB_PAGE)}`,
					token,
					toTheEnd,
				);
				if (!Array.isArray(assigned.body))
					throw new Refusal(
						"GitHub が、自分に割り当てられた項目の一覧を返しませんでした。",
					);
				const members = (assigned.body as unknown[])
					.map((one) => String(asRecord(one)?.["html_url"] ?? ""))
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
			const byKey = new Map(tracked.map((one) => [itemId(one), one] as const));
			for (const item of tracked) {
				if (!isItemOpen(item.state) && this.#round % CLOSED_EVERY !== 1)
					continue;
				const key = itemId(item);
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
			const items = [...refresh].flatMap((key) => byKey.get(key) ?? []);
			this.#lastRound = { at: began, outcome: "ok" };
			for (let at = 0; at < items.length; at += MAX_LINKED_ITEMS)
				stands.after(
					await this.ports.refresh(items.slice(at, at + MAX_LINKED_ITEMS)),
				);
		} catch (error: unknown) {
			stands.look();
			const problem = failureText(error);
			if (problem !== this.#problem)
				this.ports.log(
					`[devhub] orchestrator GitHub items: REST change detection: ${problem}`,
				);
			this.#problem = problem;
			// A refresh's own failure is the source's to say; the round's
			// reads were done by then.
			if (this.#lastRound?.outcome !== "ok")
				this.#lastRound = { at: began, outcome: "failed" };
		}
		// Every failure is on the card at once; a success after one too.
		if (
			this.#lastRound?.outcome === "failed" ||
			before?.outcome !== this.#lastRound?.outcome
		)
			this.ports.changed();
		this.#schedule(
			Math.max(FRESH_MS, Math.ceil((sent * 60_000) / REQUESTS_PER_MINUTE)),
			true,
		);
	}

	/**
	 * What a Project's assigned open cards are now: each card's id and when it
	 * last moved. The owner is an organisation or a user, and REST names the
	 * two apart: the first that answers is remembered.
	 */
	async #readBoard(ref: string, token: string, get: Get): Promise<string> {
		const project = parseProjectRef(ref);
		if (project === undefined)
			throw new Error(`Invalid GitHub Project: ${ref}`);
		const q = encodeURIComponent(MINE_OPEN);
		const kinds = this.#boardOwners.has(ref)
			? [this.#boardOwners.get(ref)!]
			: PROJECT_OWNER_KINDS;
		for (const kind of kinds) {
			let answer: RestAnswer;
			try {
				answer = await get(
					`${projectPath(kind, project)}/items?per_page=${String(GITHUB_PAGE)}&q=${q}`,
					token,
					toTheEnd,
				);
			} catch (error: unknown) {
				if (isNotThere(error)) continue;
				throw error;
			}
			if (!Array.isArray(answer.body))
				throw new Refusal(
					`Project ${ref}: GitHub がカードの一覧を返しませんでした。`,
				);
			this.#boardOwners.set(ref, kind);
			return (answer.body as unknown[])
				.map((one) => {
					const card = asRecord(one);
					return `${String(card?.["id"] ?? "")}@${String(card?.["updated_at"] ?? "")}`;
				})
				.sort()
				.join(" ");
		}
		throw new Refusal(
			`Project ${ref}: GitHub の REST に見つかりません（組織のものとしても、ユーザーのものとしても）。`,
		);
	}

	/** New notification threads: the items they are about, and whether one wakes a pass. */
	async #readNotifications(
		token: string,
		get: Get,
	): Promise<{ pass: boolean; items: GitHubItemId[] }> {
		const since = this.#notifiedUpTo;
		const at = (thread: unknown): string =>
			String(asRecord(thread)?.["updated_at"] ?? "");
		let answer: RestAnswer;
		try {
			// The newest first: on for as long as a whole page is news.
			answer = await get(
				"/notifications?per_page=50",
				token,
				(page) =>
					since !== undefined &&
					Array.isArray(page) &&
					(page as unknown[]).every((one) => at(one) > since),
			);
		} catch (error: unknown) {
			if (
				error instanceof GitHubUnavailable &&
				(error.status === 401 || error.status === 403 || error.status === 404)
			) {
				this.#notificationsOff = `notifications are not read (${failureText(error)}); the other watches still are`;
				this.ports.log(
					`[devhub] orchestrator GitHub items: ${this.#notificationsOff}`,
				);
				return { pass: false, items: [] };
			}
			throw error;
		}
		const threads = recordsIn(answer.body);
		const newest = threads.map(at).sort().at(-1);
		// Read once, even empty: from then on every thread newer is news.
		this.#notifiedUpTo =
			newest === undefined || (since !== undefined && since > newest)
				? (since ?? "")
				: newest;
		// The first read is the baseline: what was there before is not news.
		if (since === undefined || !answer.changed)
			return { pass: false, items: [] };
		const items: GitHubItemId[] = [];
		let pass = false;
		for (const thread of threads) {
			if (at(thread) <= since) continue;
			const key = notificationKey(asRecord(thread["subject"])?.["url"]);
			if (key !== undefined) items.push(key);
			const reason = String(thread["reason"] ?? "");
			if (key !== undefined && ASKING_REASONS.has(reason))
				this.#asked.set(key, {
					reason:
						reason === "review_requested" ? "review_requested" : "mention",
					at: at(thread),
				});
			if (WAKING_REASONS.has(reason)) pass = true;
		}
		return { pass, items };
	}

	/** What REST says of a tracked item now, as one comparable string. */
	async #stampOf(item: KnownItem, token: string, get: Get): Promise<string> {
		const askedAt = this.#now();
		const said = (body: unknown) => {
			const summary = restSummaryOf(body);
			if (summary !== undefined) this.ports.stands(item, summary, askedAt);
		};
		try {
			if (item.kind === "issue") {
				const issue = await get(itemPath("issues", item), token);
				said(issue.body);
				return issue.stamp;
			}
			const pull = await get(itemPath("pulls", item), token);
			said(pull.body);
			const stamps = [pull.stamp];
			// `mergeable_state` `dirty`: it no longer merges cleanly.
			const key = itemId(item);
			this.#conflicts.set(
				key,
				asRecord(pull.body)?.["mergeable_state"] === "dirty",
			);
			const head = asRecord(asRecord(pull.body)?.["head"]);
			const sha = typeof head?.["sha"] === "string" ? head["sha"] : undefined;
			if (isItemOpen(item.state) && sha !== undefined)
				stamps.push(
					...(await checkStamps(
						(path) => get(path, token),
						repoPath(item.owner, item.repository),
						sha,
					)),
				);
			return stamps.join("|");
		} catch (error: unknown) {
			// Gone, or no longer readable: that is news for the source, whose
			// own read says what GitHub says of it.
			if (isNotThere(error)) return `gone ${String(error.status)}`;
			throw error;
		}
	}
}
