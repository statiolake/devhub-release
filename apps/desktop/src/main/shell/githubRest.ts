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
 *   is hit again (up to `MAX_BACKOFF_MS`), and success forgets it. While it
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

import {
	GitHubUnavailable,
	isRateRefusal,
	noteGitHubCall,
	noteRateHeaders,
} from "./githubHttp.js";

const API = "https://api.github.com";
const REQUEST_TIMEOUT_MS = 20_000;
/** The least a secondary limit said without `retry-after` is waited out. */
export const SECONDARY_BACKOFF_MS = 60_000;
/** The most it is backed off to. */
export const MAX_BACKOFF_MS = 15 * 60_000;
/** The least time between two writes (GitHub: "at least one second"). */
export const WRITE_GAP_MS = 1000;
/** How many URLs' answers are kept; the least recently used go first. */
const MAX_ENTRIES = 4000;

/** One URL's last answer. */
interface Entry {
	readonly etag?: string;
	readonly lastModified?: string;
	readonly body: unknown;
	/** The `rel="next"` link of that answer. */
	readonly next?: string;
	/** ms since the epoch before which GitHub asked not to be polled (`X-Poll-Interval`). */
	readonly notBefore?: number;
}

/** What one `get` gives. */
export interface RestAnswer {
	/** The body; an array's pages joined when `pages` asked for more than one. */
	readonly body: unknown;
	/**
	 * Whether it differs from the last answer to the same request. True the
	 * first time too — `known` says whether there was a last answer.
	 */
	readonly changed: boolean;
	/** Whether this request had been answered before (this process). */
	readonly known: boolean;
	/**
	 * What identifies this version of the answer (its pages' ETags): equal
	 * stamps are the same answer.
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
	/** Until when it refuses to send (a limit GitHub said), and why. */
	readonly pausedUntil?: number;
	readonly pausedWhy?: string;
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
	#pausedUntil: number | undefined;
	#pausedWhy: string | undefined;
	#backoffMs = SECONDARY_BACKOFF_MS;
	#sent = 0;
	#notModified = 0;
	/** The writes, one after another; when the last was sent. */
	#writing: Promise<unknown> = Promise.resolve();
	#lastWriteAt: number | undefined;

	constructor(options: GitHubRestOptions = {}) {
		this.#base = options.base ?? API;
		this.#fetch = options.fetch ?? ((...args) => fetch(...args));
		this.#now = options.now ?? Date.now;
		this.#sleep =
			options.sleep ??
			((ms) =>
				new Promise((resolve) => {
					setTimeout(resolve, ms);
				}));
		this.#maxConcurrent = options.maxConcurrent ?? 4;
		this.#perMinute = options.perMinute ?? 300;
	}

	state(): GitHubRestState {
		const paused =
			this.#pausedUntil !== undefined && this.#pausedUntil > this.#now();
		return {
			...(paused
				? {
						pausedUntil: this.#pausedUntil!,
						...(this.#pausedWhy === undefined
							? {}
							: { pausedWhy: this.#pausedWhy }),
					}
				: {}),
			sent: this.#sent,
			notModified: this.#notModified,
		};
	}

	/** For tests: forget every answer and every limit. */
	reset(): void {
		this.#cache.clear();
		this.#pageCounts.clear();
		this.#sentAt = [];
		this.#pausedUntil = undefined;
		this.#pausedWhy = undefined;
		this.#backoffMs = SECONDARY_BACKOFF_MS;
		this.#sent = 0;
		this.#notModified = 0;
		this.#lastWriteAt = undefined;
	}

	/**
	 * GET `path` (`/repos/o/r/issues/1?…`), conditionally. With `pages` above
	 * one, follows `rel="next"` up to that many pages, each page conditional
	 * on its own; the bodies (arrays) are joined. Throws `GitHubUnavailable`
	 * (with the status, when GitHub answered one) for anything but 200/304.
	 */
	async get(
		path: string,
		token: string,
		options: { readonly pages?: number } = {},
	): Promise<RestAnswer> {
		const first = path.startsWith("http") ? path : `${this.#base}${path}`;
		const pages = Math.max(1, options.pages ?? 1);
		const bodies: unknown[] = [];
		const stamps: string[] = [];
		let changed = false;
		let known = true;
		let url: string | undefined = first;
		let count = 0;
		while (url !== undefined && count < pages) {
			const one = await this.#one(url, token);
			bodies.push(one.body);
			stamps.push(one.stamp);
			changed ||= one.changed;
			known &&= one.known;
			count += 1;
			url = one.next;
		}
		if (pages > 1) {
			if (this.#pageCounts.get(first) !== count) changed = true;
			this.#pageCounts.set(first, count);
		}
		const body =
			pages > 1 && bodies.every((one) => Array.isArray(one))
				? (bodies as unknown[][]).flat()
				: bodies[0];
		return { body, changed, known, stamp: stamps.join(" ") };
	}

	async #one(
		url: string,
		token: string,
	): Promise<{
		body: unknown;
		changed: boolean;
		known: boolean;
		stamp: string;
		next?: string;
	}> {
		const entry = this.#cache.get(url);
		const stampOf = (one: Entry) => one.etag ?? one.lastModified ?? "";
		if (entry?.notBefore !== undefined && entry.notBefore > this.#now()) {
			return {
				body: entry.body,
				changed: false,
				known: true,
				stamp: stampOf(entry),
				...(entry.next === undefined ? {} : { next: entry.next }),
			};
		}
		this.#refuseWhilePaused();
		await this.#slot();
		try {
			this.#refuseWhilePaused();
			const response = await this.#send(url, token, { entry });
			const now = this.#now();
			noteRateHeaders("rest", response.headers, now);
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
				return {
					body: entry.body,
					changed: false,
					known: true,
					stamp: stampOf(entry),
					...(entry.next === undefined ? {} : { next: entry.next }),
				};
			}
			if (response.status !== 200) {
				throw await this.#refusal(response, url, now);
			}
			this.#backoffMs = SECONDARY_BACKOFF_MS;
			const body = await this.#body(response, now);
			const etag = response.headers.get("etag") ?? undefined;
			const lastModified = response.headers.get("last-modified") ?? undefined;
			const next = nextLink(response.headers.get("link"));
			const fresh: Entry = {
				body,
				...(etag === undefined ? {} : { etag }),
				...(lastModified === undefined ? {} : { lastModified }),
				...(next === undefined ? {} : { next }),
				...(notBefore === undefined ? {} : { notBefore }),
			};
			const changed =
				entry === undefined ||
				(etag !== undefined
					? entry.etag !== etag
					: JSON.stringify(entry.body) !== JSON.stringify(body));
			this.#remember(url, fresh);
			noteGitHubCall("rest", undefined, now);
			return {
				body,
				changed,
				known: entry !== undefined,
				stamp:
					etag ?? lastModified ?? String(JSON.stringify(body).length) + "b",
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
		method: "POST" | "PATCH" | "DELETE",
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
		method: "POST" | "PATCH" | "DELETE",
		path: string,
		token: string,
		body: unknown,
	): Promise<unknown> {
		const url = path.startsWith("http") ? path : `${this.#base}${path}`;
		this.#refuseWhilePaused();
		if (this.#lastWriteAt !== undefined) {
			const wait = this.#lastWriteAt + WRITE_GAP_MS - this.#now();
			if (wait > 0) await this.#sleep(wait);
		}
		await this.#slot();
		try {
			this.#refuseWhilePaused();
			this.#lastWriteAt = this.#now();
			const response = await this.#send(url, token, { method, body });
			const now = this.#now();
			noteRateHeaders("rest", response.headers, now);
			if (response.status < 200 || response.status > 299)
				throw await this.#refusal(response, url, now);
			this.#backoffMs = SECONDARY_BACKOFF_MS;
			if (response.status === 204) {
				noteGitHubCall("rest", undefined, now);
				return undefined;
			}
			const text = await response.text().catch((error: unknown) => {
				const failure = new GitHubUnavailable(
					`GitHub's answer could not be read: ${error instanceof Error ? error.message : String(error)}`,
				);
				noteGitHubCall(
					"rest",
					{ reason: failure.message, rateLimited: false },
					now,
				);
				throw failure;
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
			const failure = new GitHubUnavailable(
				`GitHub's answer could not be read: ${error instanceof Error ? error.message : String(error)}`,
			);
			noteGitHubCall(
				"rest",
				{ reason: failure.message, rateLimited: false },
				now,
			);
			throw failure;
		}
	}

	async #send(
		url: string,
		token: string,
		request: {
			readonly entry?: Entry | undefined;
			readonly method?: "POST" | "PATCH" | "DELETE";
			readonly body?: unknown;
		},
	): Promise<Response> {
		const entry = request.entry;
		const controller = new AbortController();
		const timer = setTimeout(() => {
			controller.abort();
		}, REQUEST_TIMEOUT_MS);
		this.#sent += 1;
		this.#sentAt.push(this.#now());
		try {
			return await this.#fetch(url, {
				method: request.method ?? "GET",
				headers: {
					accept: "application/vnd.github+json",
					authorization: `bearer ${token}`,
					"user-agent": "DevHub",
					"x-github-api-version": "2022-11-28",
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
			// The network's words, never the request (which carries the token).
			const reason =
				error instanceof Error ? error.message : "GitHub could not be reached.";
			noteGitHubCall("rest", { reason, rateLimited: false }, this.#now());
			throw new GitHubUnavailable(reason);
		} finally {
			clearTimeout(timer);
		}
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
	): Promise<GitHubUnavailable> {
		const refusal = await this.#refusalOf(response, url, now);
		const status = response.status;
		if (status === 401 || status === 403 || status === 429 || status >= 500)
			noteGitHubCall(
				"rest",
				{
					reason: refusal.message,
					rateLimited: isRateRefusal(status, response.headers, refusal.message),
				},
				now,
			);
		return refusal;
	}

	async #refusalOf(
		response: Response,
		url: string,
		now: number,
	): Promise<GitHubUnavailable> {
		const said = await Promise.resolve()
			.then(() => response.json() as unknown)
			.then((one: unknown) =>
				typeof one === "object" &&
				one !== null &&
				typeof (one as { message?: unknown }).message === "string"
					? (one as { message: string }).message.replace(/\.$/u, "")
					: undefined,
			)
			.catch(() => undefined);
		const status = response.status;
		const where = url.startsWith(this.#base)
			? url.slice(this.#base.length)
			: url;
		if (status === 401)
			return new GitHubUnavailable(
				"GitHub refused DevHub's credentials. Run `gh auth login` and try again.",
				status,
			);
		if (status === 403 || status === 429) {
			const retry = Number(response.headers.get("retry-after") ?? "");
			const remaining = response.headers.get("x-ratelimit-remaining");
			const reset = Number(response.headers.get("x-ratelimit-reset") ?? "");
			const secondary =
				status === 429 || /secondary rate limit|abuse/iu.test(said ?? "");
			if (Number.isFinite(retry) && retry > 0) {
				this.#pause(
					now + retry * 1000,
					`GitHub said to retry after ${String(retry)} s`,
				);
			} else if (remaining === "0" && Number.isFinite(reset) && reset > 0) {
				this.#pause(
					Math.max(now, reset * 1000),
					"GitHub's REST rate limit is used up until it resets",
				);
			} else if (secondary) {
				this.#pause(
					now + this.#backoffMs,
					`GitHub's secondary rate limit: waiting ${String(Math.round(this.#backoffMs / 1000))} s`,
				);
				this.#backoffMs = Math.min(MAX_BACKOFF_MS, this.#backoffMs * 2);
			} else if (said === undefined) {
				return new GitHubUnavailable(
					"GitHub refused DevHub's credentials. Run `gh auth login` and try again.",
					status,
				);
			}
		}
		return new GitHubUnavailable(
			`GitHub answered ${String(status)} to ${where.split("?")[0] ?? where}${said === undefined ? "" : `: ${said}`}.`,
			status,
		);
	}

	#pause(until: number, why: string): void {
		if (this.#pausedUntil === undefined || until > this.#pausedUntil) {
			this.#pausedUntil = until;
			this.#pausedWhy = why;
		}
	}

	#refuseWhilePaused(): void {
		const until = this.#pausedUntil;
		if (until === undefined) return;
		if (until <= this.#now()) {
			this.#pausedUntil = undefined;
			this.#pausedWhy = undefined;
			return;
		}
		const failure = new GitHubUnavailable(
			`${this.#pausedWhy ?? "GitHub asked DevHub to wait"}: not asking again before ${new Date(until).toISOString()}.`,
		);
		noteGitHubCall(
			"rest",
			{ reason: failure.message, rateLimited: true },
			this.#now(),
		);
		throw failure;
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
