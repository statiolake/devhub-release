/**
 * How DevHub reads GitHub's REST API: conditionally, within its limits.
 *
 * **REST first; GraphQL only for what REST cannot say** (`docs/orchestrator.md`,
 * "What DevHub reads from GitHub"). The reason is the conditional request: a
 * REST GET answered `304 Not Modified` to `If-None-Match` (the ETag) or
 * `If-Modified-Since` costs nothing of the primary rate limit, so asking
 * "has it moved?" every few seconds is free while nothing moves. GraphQL has
 * no such thing — every query is paid for.
 *
 * **What is kept, per URL**: the ETag, the Last-Modified, the body (so a 304
 * answers with it), the next page's link (a 304 need not carry `Link`), and
 * how long GitHub said to leave the URL alone (`X-Poll-Interval`). In memory
 * only: what DevHub derives from GitHub is not kept on disk either, so a
 * restart reads afresh and a persisted ETag would save a handful of 200s of
 * a budget of thousands an hour.
 *
 * **Its limits** (GitHub's "Best practices" and "Rate limits for the REST
 * API"):
 * - at most `maxConcurrent` requests in flight, and at most `perMinute` sent
 *   in any minute — GitHub's secondary limits count requests, 304s included
 *   as far as DevHub knows, so the budget is sized for them;
 * - a `retry-after` is waited out; an exhausted primary limit
 *   (`x-ratelimit-remaining: 0`) waits for `x-ratelimit-reset`; a secondary
 *   limit said without either waits at least a minute, doubling each time it
 *   is hit again (up to `REST_MAX_BACKOFF_MS`), and success forgets it. While it
 *   waits, a request is refused at once with when it may go again — never
 *   queued for minutes, never sent;
 * - every answer's rate headers feed what the board shows
 *   (`noteRateHeaders`, the `core` resource), and every request's outcome
 *   too (`noteGitHubCall`): a refusal, a network failure, and a request
 *   refused here while a limit is waited out are each a failure, the last
 *   two with no headers — so the card never shows the last good reading
 *   as if it still held.
 *
 * **Writes** (`write`: POST, PATCH, DELETE) go through the same limits, one
 * at a time and at least `WRITE_GAP_MS` apart (GitHub's "Best practices":
 * a second between mutative requests), are never retried here and touch
 * nothing kept for the conditional reads.
 *
 * The token is a parameter of each request and is never kept, logged, or put
 * in what is thrown.
 */

import { later } from "../../model/later.js";
import { limitLength } from "../../model/amounts.js";
import { holdOn, usedUp } from "../../model/githubBudget.js";
import {
	answeredWith,
	answerUnreadable,
	credentialsRefused,
	type GitHubUnavailable,
	isRateRefusal,
	limitReached,
	noteGitHubCall,
	noteRateHeaders,
	notReached,
	refusalSentence,
	GITHUB_API,
	GITHUB_TIMEOUT_MS,
	gitHubBudgets,
	noteHold,
	refuseWhileHeld,
	gitHubHeaders,
} from "./githubHttp.js";
import type { ProjectReference } from "../../model/projectRef.js";
import type { IssueReference } from "../../model/github.js";

/** The least a secondary limit said without `retry-after` is waited out. */
export const SECONDARY_BACKOFF_MS = 60_000;
/** The most it is backed off to. */
export const REST_MAX_BACKOFF_MS = 15 * 60_000;
/** The most requests sent in a minute, whoever asks. */
export const REST_PER_MINUTE = 300;
/** The least time between two writes (GitHub: "at least one second"). */
export const WRITE_GAP_MS = 1000;
/** How many URLs' answers are kept; the least recently used go first. */
const MAX_ENTRIES = 4000;

/** What a write is sent as. */
type WriteMethod = "POST" | "PATCH" | "DELETE";

/** One URL's last answer. */
interface Entry {
	readonly etag?: string;
	readonly lastModified?: string;
	readonly body: unknown;
	/** `RestAnswer.stamp`, of this page: its ETag, or without one what it says. */
	readonly stamp: string;
	/** The `rel="next"` link of that answer. */
	readonly next?: string;
	/** ms since the epoch before which GitHub asked not to be polled (`X-Poll-Interval`). */
	readonly notBefore?: number;
}

/** What one `get` gives. */
export interface RestAnswer {
	/** The body; an array's pages joined when it was read by pages (`more`). */
	readonly body: unknown;
	/** How many pages it is, each a request. */
	readonly pages: number;
	/**
	 * Whether it differs from the last answer to the same request. True the
	 * first time too — `known` says whether there was a last answer.
	 */
	readonly changed: boolean;
	/** Whether this request had been answered before (this process). */
	readonly known: boolean;
	/**
	 * What identifies this version of the answer (its pages' ETags, or their
	 * text where GitHub gave none): equal stamps are the same answer.
	 */
	readonly stamp: string;
}

export interface GitHubRestOptions {
	readonly base?: string;
	readonly fetch?: typeof fetch;
	readonly now?: () => number;
	readonly sleep?: (ms: number) => Promise<void>;
	readonly maxConcurrent?: number;
	readonly perMinute?: number;
}

/** How the client stands, for a status line and tests. */
export interface GitHubRestState {
	/** Requests sent since the process started, and how many were answered 304. */
	readonly sent: number;
	readonly notModified: number;
}

/** The `rel="next"` URL of a `Link` header. */
export function nextLink(header: string | null): string | undefined {
	if (header === null) return undefined;
	for (const part of header.split(",")) {
		const match = /<([^>]+)>\s*;\s*rel="?next"?/u.exec(part);
		if (match?.[1] !== undefined) return match[1];
	}
	return undefined;
}

export class GitHubRest {
	readonly #base: string;
	readonly #fetch: typeof fetch;
	readonly #now: () => number;
	readonly #sleep: (ms: number) => Promise<void>;
	readonly #maxConcurrent: number;
	readonly #perMinute: number;
	readonly #cache = new Map<string, Entry>();
	/** How many pages the last paged read of a first URL had. */
	readonly #pageCounts = new Map<string, number>();
	#inFlight = 0;
	readonly #waiting: (() => void)[] = [];
	/** When each request of the last minute was sent. */
	#sentAt: number[] = [];
	#backoffMs = SECONDARY_BACKOFF_MS;
	#sent = 0;
	#notModified = 0;
	/** The writes, one after another; when the last was sent. */
	#writing: Promise<unknown> = Promise.resolve();
	#lastWriteAt: number | undefined;

	constructor(options: GitHubRestOptions = {}) {
		this.#base = options.base ?? GITHUB_API;
		this.#fetch = options.fetch ?? ((...args) => fetch(...args));
		this.#now = options.now ?? Date.now;
		this.#sleep = options.sleep ?? later;
		this.#maxConcurrent = options.maxConcurrent ?? 4;
		this.#perMinute = options.perMinute ?? REST_PER_MINUTE;
	}

	state(): GitHubRestState {
		return {
			sent: this.#sent,
			notModified: this.#notModified,
		};
	}

	/** For tests: forget every answer, and how long it backs off. */
	reset(): void {
		this.#cache.clear();
		this.#pageCounts.clear();
		this.#sentAt = [];
		this.#backoffMs = SECONDARY_BACKOFF_MS;
		this.#sent = 0;
		this.#notModified = 0;
		this.#lastWriteAt = undefined;
	}

	/**
	 * GET `path` (`/repos/o/r/issues/1?…`), conditionally. With `more`, the
	 * page after one it says yes of is read too (`rel="next"`), each page
	 * conditional on its own; the bodies (arrays) are joined. No count bounds
	 * the pages: this client's limits do (`#slot`). Throws `GitHubUnavailable`
	 * (with the status, when GitHub answered one) for anything but 200/304.
	 */
	async get(
		path: string,
		token: string,
		options: { readonly more?: (page: unknown) => boolean } = {},
	): Promise<RestAnswer> {
		const first = this.#urlOf(path);
		const { more } = options;
		const bodies: unknown[] = [];
		const stamps: string[] = [];
		let changed = false;
		let known = true;
		let url: string | undefined = first;
		while (url !== undefined) {
			const one = await this.#one(url, token);
			bodies.push(one.body);
			stamps.push(one.stamp);
			changed ||= one.changed;
			known &&= one.known;
			url = more?.(one.body) === true ? one.next : undefined;
		}
		const pages = bodies.length;
		if (more !== undefined) {
			if (this.#pageCounts.get(first) !== pages) changed = true;
			this.#pageCounts.set(first, pages);
		}
		const body =
			more !== undefined && bodies.every((one) => Array.isArray(one))
				? (bodies as unknown[][]).flat()
				: bodies[0];
		return { body, pages, changed, known, stamp: stamps.join(" ") };
	}

	/** A path of the API, or a whole URL GitHub gave. */
	#urlOf(path: string): string {
		return path.startsWith("http") ? path : `${this.#base}${path}`;
	}

	async #one(
		url: string,
		token: string,
	): Promise<Omit<RestAnswer, "pages"> & Pick<Entry, "next">> {
		const entry = this.#cache.get(url);
		const unchanged = (one: Entry) => ({
			body: one.body,
			changed: false,
			known: true,
			stamp: one.stamp,
			...(one.next === undefined ? {} : { next: one.next }),
		});
		if (entry?.notBefore !== undefined && entry.notBefore > this.#now()) {
			return unchanged(entry);
		}
		refuseWhileHeld("rest", this.#now());
		await this.#slot();
		try {
			refuseWhileHeld("rest", this.#now());
			const response = await this.#send(url, token, { entry });
			const now = this.#now();
			const seen = noteRateHeaders("rest", response.headers, now);
			const poll = Number(response.headers.get("x-poll-interval") ?? "");
			const notBefore =
				Number.isFinite(poll) && poll > 0 ? now + poll * 1000 : undefined;
			if (response.status === 304 && entry !== undefined) {
				this.#notModified += 1;
				this.#backoffMs = SECONDARY_BACKOFF_MS;
				const kept: Entry = {
					...entry,
					...(notBefore === undefined ? {} : { notBefore }),
				};
				this.#remember(url, kept);
				noteGitHubCall("rest", undefined, now);
				return unchanged(entry);
			}
			if (response.status !== 200) {
				throw await this.#refusal(response, url, now, seen);
			}
			this.#backoffMs = SECONDARY_BACKOFF_MS;
			const body = await this.#body(response, now);
			const etag = response.headers.get("etag") ?? undefined;
			const lastModified = response.headers.get("last-modified") ?? undefined;
			const next = nextLink(response.headers.get("link"));
			const fresh: Entry = {
				body,
				stamp: etag ?? JSON.stringify(body),
				...(etag === undefined ? {} : { etag }),
				...(lastModified === undefined ? {} : { lastModified }),
				...(next === undefined ? {} : { next }),
				...(notBefore === undefined ? {} : { notBefore }),
			};
			this.#remember(url, fresh);
			noteGitHubCall("rest", undefined, now);
			return {
				body,
				changed: entry?.stamp !== fresh.stamp,
				known: entry !== undefined,
				stamp: fresh.stamp,
				...(next === undefined ? {} : { next }),
			};
		} finally {
			this.#release();
		}
	}

	/**
	 * POST, PATCH or DELETE `path` with `body` (JSON), within the client's
	 * limits, after the writes before it and `WRITE_GAP_MS` after the last.
	 * GitHub's answer (parsed; undefined for an empty one, a 204) for any
	 * 2xx; otherwise throws `GitHubUnavailable` with the status and GitHub's
	 * words. Never retried here: a caller that wants it again asks again.
	 */
	write(
		method: WriteMethod,
		path: string,
		token: string,
		body?: unknown,
	): Promise<unknown> {
		const run = this.#writing.then(
			() => this.#writeOne(method, path, token, body),
			() => this.#writeOne(method, path, token, body),
		);
		this.#writing = run.catch(() => undefined);
		return run;
	}

	async #writeOne(
		method: WriteMethod,
		path: string,
		token: string,
		body: unknown,
	): Promise<unknown> {
		const url = this.#urlOf(path);
		refuseWhileHeld("rest", this.#now());
		if (this.#lastWriteAt !== undefined) {
			const wait = this.#lastWriteAt + WRITE_GAP_MS - this.#now();
			if (wait > 0) await this.#sleep(wait);
		}
		await this.#slot();
		try {
			refuseWhileHeld("rest", this.#now());
			this.#lastWriteAt = this.#now();
			const response = await this.#send(url, token, { method, body });
			const now = this.#now();
			const seen = noteRateHeaders("rest", response.headers, now);
			if (response.status < 200 || response.status > 299)
				throw await this.#refusal(response, url, now, seen);
			this.#backoffMs = SECONDARY_BACKOFF_MS;
			if (response.status === 204) {
				noteGitHubCall("rest", undefined, now);
				return undefined;
			}
			const text = await response.text().catch((error: unknown) => {
				throw this.#failed(answerUnreadable(error), now);
			});
			noteGitHubCall("rest", undefined, now);
			if (text.trim() === "") return undefined;
			try {
				return JSON.parse(text) as unknown;
			} catch {
				// GitHub did what was asked (2xx); only its words are not JSON.
				return text;
			}
		} finally {
			this.#release();
		}
	}

	/** A 200's body, read; a failure to read it is the request's. */
	async #body(response: Response, now: number): Promise<unknown> {
		try {
			return (await response.json()) as unknown;
		} catch (error: unknown) {
			throw this.#failed(answerUnreadable(error), now);
		}
	}

	async #send(
		url: string,
		token: string,
		request: {
			readonly entry?: Entry | undefined;
			readonly method?: WriteMethod;
			readonly body?: unknown;
		},
	): Promise<Response> {
		const entry = request.entry;
		const controller = new AbortController();
		const timer = setTimeout(() => {
			controller.abort();
		}, GITHUB_TIMEOUT_MS);
		this.#sent += 1;
		this.#sentAt.push(this.#now());
		try {
			return await this.#fetch(url, {
				method: request.method ?? "GET",
				headers: {
					...gitHubHeaders(token),
					...(entry?.etag === undefined ? {} : { "if-none-match": entry.etag }),
					...(entry?.lastModified === undefined
						? {}
						: { "if-modified-since": entry.lastModified }),
					...(request.body === undefined
						? {}
						: { "content-type": "application/json" }),
				},
				...(request.body === undefined
					? {}
					: { body: JSON.stringify(request.body) }),
				signal: controller.signal,
			});
		} catch (error: unknown) {
			throw this.#failed(notReached(error), this.#now());
		} finally {
			clearTimeout(timer);
		}
	}

	/** `failure`, said to the call log as the request's. */
	#failed(
		failure: GitHubUnavailable,
		now: number,
		rateLimited = false,
	): GitHubUnavailable {
		noteGitHubCall("rest", { reason: failure.reason, rateLimited }, now);
		return failure;
	}

	/**
	 * What a non-200 answer is, and what it says to wait for. A refusal
	 * DevHub could not read past (401, 403, 429, 5xx) is the request's
	 * failure (`noteGitHubCall`); a 404, 410 or 422 is GitHub's answer about
	 * the thing asked, and the caller says what it means.
	 */
	async #refusal(
		response: Response,
		url: string,
		now: number,
		seen: ReturnType<typeof noteRateHeaders>,
	): Promise<GitHubUnavailable> {
		const refusal = await this.#refusalOf(response, url, now, seen);
		const status = response.status;
		return status === 401 || status === 403 || status === 429 || status >= 500
			? this.#failed(refusal, now, refusal.limited)
			: refusal;
	}

	async #refusalOf(
		response: Response,
		url: string,
		now: number,
		seen: ReturnType<typeof noteRateHeaders>,
	): Promise<GitHubUnavailable> {
		const said = await refusalSentence(response);
		const status = response.status;
		const where = url.startsWith(this.#base)
			? url.slice(this.#base.length)
			: url;
		if (status === 401) return credentialsRefused(status);
		const answered = answeredWith(status, said, where.split("?")[0] ?? where);
		if (!isRateRefusal(status, response.headers, said))
			return status === 403 && said === undefined
				? credentialsRefused(status)
				: answered;
		// What the answer itself says to wait for; one that does not is
		// waited out longer each time in a row.
		const { rate } = seen;
		if (rate?.remaining === 0 && rate.resetAt > now)
			noteHold("rest", usedUp("rest", rate.resetAt));
		else if (seen.hold === undefined) {
			noteHold("rest", {
				until: now + this.#backoffMs,
				reason: {
					message: `GitHub's secondary rate limit: waiting ${limitLength(this.#backoffMs, "en")}`,
					shown: "GitHub の短い時間あたりの要求数の上限に達しました",
				},
			});
			this.#backoffMs = Math.min(REST_MAX_BACKOFF_MS, this.#backoffMs * 2);
		}
		return limitReached(
			answered.reason.message,
			holdOn(gitHubBudgets().rest, now)?.until,
			status,
			now,
		);
	}

	/** A place among the requests in flight, and in the minute's budget. */
	async #slot(): Promise<void> {
		while (this.#inFlight >= this.#maxConcurrent) {
			await new Promise<void>((resolve) => {
				this.#waiting.push(resolve);
			});
		}
		this.#inFlight += 1;
		for (;;) {
			const now = this.#now();
			this.#sentAt = this.#sentAt.filter((at) => now - at < 60_000);
			if (this.#sentAt.length < this.#perMinute) return;
			await this.#sleep(this.#sentAt[0]! + 60_000 - now);
		}
	}

	#release(): void {
		this.#inFlight -= 1;
		this.#waiting.shift()?.();
	}

	#remember(url: string, entry: Entry): void {
		this.#cache.delete(url);
		this.#cache.set(url, entry);
		while (this.#cache.size > MAX_ENTRIES) {
			const oldest = this.#cache.keys().next().value;
			if (oldest === undefined) break;
			this.#cache.delete(oldest);
		}
	}
}

/**
 * The one client: the Workspace watcher and the orchestrator share it, and
 * so share its budget and its waits.
 */
export const gitHubRest = new GitHubRest();

/** `/repos/{owner}/{repo}`, encoded. */
export function repoPath(owner: string, repository: string): string {
	return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repository)}`;
}

/** `/repos/{owner}/{repo}/issues/{n}`, or a pull request's own under `/pulls`, encoded. */
export function itemPath(
	kind: "issues" | "pulls",
	item: IssueReference,
): string {
	return `${repoPath(item.owner, item.repository)}/${kind}/${String(item.number)}`;
}

/** What REST files a Project's owner under: an organisation, or a user. */
export const PROJECT_OWNER_KINDS = ["orgs", "users"] as const;
export type ProjectOwnerKind = (typeof PROJECT_OWNER_KINDS)[number];

/** `/orgs/{owner}/projectsV2/{number}`, encoded; a user's under `/users`. */
export function projectPath(
	kind: ProjectOwnerKind,
	project: ProjectReference,
): string {
	return `/${kind}/${encodeURIComponent(project.owner)}/projectsV2/${String(project.number)}`;
}

/** The stamps of what checks commit `sha` of `repo` (`/repos/o/n`): its check runs and its commit status, each read by `get`. */
export async function checkStamps(
	get: (path: string) => Promise<{ readonly stamp: string }>,
	repo: string,
	sha: string,
): Promise<readonly string[]> {
	const commit = `${repo}/commits/${encodeURIComponent(sha)}`;
	const read = await Promise.all([
		get(`${commit}/check-runs?per_page=100`),
		get(`${commit}/status`),
	]);
	return read.map((one) => one.stamp);
}
