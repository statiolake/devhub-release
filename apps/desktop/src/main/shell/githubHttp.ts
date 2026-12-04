/**
 * What every GitHub request DevHub makes shares, whichever API it is on:
 * the failure it is reported as, and what the answers' headers say of the
 * rate limits, and how each request ended (the board's GitHub card reads
 * them, `readGitHubApis`).
 *
 * Its own module so that the GraphQL reads (`github.ts`) and the REST
 * client (`githubRest.ts`) both stand on it without one importing the
 * other.
 */

import { errorWireAt, NamedFailure, withDetail } from "../../model/wire.js";

/**
 * A failure with words, never carrying the token: GitHub's own, or DevHub's
 * about what GitHub answered. Drawn under its own title with those words as
 * the detail, and read as that title and those words wherever it is text.
 */
export class GitHubUnavailable extends NamedFailure {
	/**
	 * The HTTP status GitHub answered, when it answered one: a REST reader
	 * tells "no such Issue" (404) from a refusal by it, never by the words.
	 */
	readonly status: number | undefined;
	constructor(reason: string, status?: number) {
		super(withDetail(errorWireAt("github_unavailable"), reason));
		this.name = "GitHubUnavailable";
		this.status = status;
	}
}

/** Which of GitHub's APIs a request went to: each has its own budget. */
export type GitHubApi = "rest" | "graphql";

/**
 * What GitHub's response headers say of a rate limit: one resource's
 * (`x-ratelimit-resource`: core, graphql, search …) own budget, as of the
 * last answer that carried it (`readAt`).
 */
export interface HeaderRateLimit {
	readonly resource: string;
	readonly limit: number;
	readonly remaining: number;
	readonly used: number;
	/** ms since the epoch (the header is in epoch seconds). */
	readonly resetAt: number;
	/** When the answer carrying it came (ms since the epoch). */
	readonly readAt: number;
}

/** A request that got DevHub nothing to read: when, why, and whether a limit said so. */
export interface GitHubCallFailure {
	readonly at: number;
	readonly reason: string;
	/** A rate limit (primary or secondary) refused it, or DevHub waited one out. */
	readonly rateLimited: boolean;
}

/**
 * How one API's requests stand, as the last of them left it: the board's
 * GitHub card reads it (`readGitHubApis`), and judges what is stale.
 */
export interface GitHubApiReading {
	/** When a request last ended, either way. */
	readonly lastAt?: number;
	/** When one last got an answer DevHub could read. */
	readonly lastOkAt?: number;
	/** The last request that did not. */
	readonly lastFailure?: GitHubCallFailure;
	/** The resources this API's answers carried (`core`, `search` …; `graphql`). */
	readonly rates: readonly HeaderRateLimit[];
	/** ms since the epoch until which GitHub said to wait (`retry-after`). */
	readonly retryAfterUntil?: number;
}

interface ApiLog {
	lastAt?: number;
	lastOkAt?: number;
	lastFailure?: GitHubCallFailure;
	retryAfterUntil?: number;
}

const headerRates = new Map<string, HeaderRateLimit>();
const logs: Record<GitHubApi, ApiLog> = { rest: {}, graphql: {} };
let listener: (() => void) | undefined;

/** The API a resource's budget is spent by: `graphql` is GraphQL's, every other REST's. */
export function apiOfResource(resource: string): GitHubApi {
	return resource === "graphql" ? "graphql" : "rest";
}

/**
 * The rate-limit headers of one response (GitHub's "Rate limits for the REST
 * API": `x-ratelimit-limit`, `-remaining`, `-used`, `-reset` in UTC epoch
 * seconds, `-resource`; and `retry-after` in seconds for a secondary limit,
 * which is sent without the `x-ratelimit-*` ones). Pure.
 */
export function parseRateHeaders(
	headers: Pick<Headers, "get">,
	now: number,
): { rate?: HeaderRateLimit; retryAfterUntil?: number } {
	const number = (name: string): number | undefined => {
		const text = headers.get(name);
		if (text === null || text.trim() === "") return undefined;
		const value = Number(text);
		return Number.isFinite(value) ? value : undefined;
	};
	const resource = headers.get("x-ratelimit-resource");
	const limit = number("x-ratelimit-limit");
	const remaining = number("x-ratelimit-remaining");
	const used = number("x-ratelimit-used");
	const reset = number("x-ratelimit-reset");
	const retry = number("retry-after");
	return {
		...(resource === null ||
		limit === undefined ||
		remaining === undefined ||
		reset === undefined
			? {}
			: {
					rate: {
						resource,
						limit,
						remaining,
						used: used ?? limit - remaining,
						resetAt: reset * 1000,
						readAt: now,
					},
				}),
		...(retry === undefined ? {} : { retryAfterUntil: now + retry * 1000 }),
	};
}

/**
 * Whether a refusal is a rate limit's (GitHub's "Rate limits for the REST
 * API" and "… for the GraphQL API"): a 429; a 403 with `retry-after`, or
 * with `x-ratelimit-remaining: 0`, or whose words say a rate limit. Pure.
 */
export function isRateRefusal(
	status: number,
	headers: Pick<Headers, "get">,
	said: string | undefined,
): boolean {
	if (status === 429) return true;
	if (status !== 403) return false;
	return (
		headers.get("retry-after") !== null ||
		headers.get("x-ratelimit-remaining") === "0" ||
		/rate limit|abuse/iu.test(said ?? "")
	);
}

/** How each API's requests stand now: no request of its own. */
export function readGitHubApis(
	now = Date.now(),
): Readonly<Record<GitHubApi, GitHubApiReading>> {
	const reading = (api: GitHubApi): GitHubApiReading => {
		const log = logs[api];
		if (log.retryAfterUntil !== undefined && log.retryAfterUntil <= now)
			log.retryAfterUntil = undefined;
		return {
			...(log.lastAt === undefined ? {} : { lastAt: log.lastAt }),
			...(log.lastOkAt === undefined ? {} : { lastOkAt: log.lastOkAt }),
			...(log.lastFailure === undefined
				? {}
				: { lastFailure: log.lastFailure }),
			rates: [...headerRates.values()]
				.filter((one) => apiOfResource(one.resource) === api)
				.sort((a, b) => a.resource.localeCompare(b.resource)),
			...(log.retryAfterUntil === undefined
				? {}
				: { retryAfterUntil: log.retryAfterUntil }),
		};
	};
	return { rest: reading("rest"), graphql: reading("graphql") };
}

/**
 * Called when how the APIs stand turns: a request failed, or one succeeded
 * after a failure. The board republishes on it, so a failure is on the card
 * without waiting for something else to publish. One listener.
 */
export function onGitHubCallsTurned(run: (() => void) | undefined): void {
	listener = run;
}

/** For tests: forget the headers read and every request's outcome. */
export function resetGitHubCalls(): void {
	headerRates.clear();
	logs.rest = {};
	logs.graphql = {};
}

/** One answer's rate headers, for `api`'s budget. */
export function noteRateHeaders(
	api: GitHubApi,
	headers: Pick<Headers, "get">,
	now = Date.now(),
): void {
	const seen = parseRateHeaders(headers, now);
	if (seen.rate !== undefined) headerRates.set(seen.rate.resource, seen.rate);
	if (seen.retryAfterUntil !== undefined)
		logs[api].retryAfterUntil = seen.retryAfterUntil;
}

/**
 * How one request to `api` ended: read (no `failure`), or not, with why.
 * Every request DevHub makes of GitHub says it here, the ones refused
 * before they were sent (a limit being waited out) included.
 */
export function noteGitHubCall(
	api: GitHubApi,
	failure?: { readonly reason: string; readonly rateLimited: boolean },
	now = Date.now(),
): void {
	const log = logs[api];
	const failing =
		log.lastFailure !== undefined &&
		(log.lastOkAt === undefined || log.lastFailure.at >= log.lastOkAt);
	log.lastAt = now;
	if (failure === undefined) {
		log.lastOkAt = now;
		if (failing) listener?.();
		return;
	}
	log.lastFailure = { at: now, ...failure };
	listener?.();
}
