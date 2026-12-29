/**
 * What every GitHub request DevHub makes shares, whichever API it is on:
 * the failure it is reported as, and what the answers' headers say of the
 * rate limits and how each request ended: GitHub's budget
 * (`model/githubBudget.ts`), made and kept here alone.
 *
 * Its own module so that the GraphQL client (`githubGraphQl.ts`) and the REST
 * client (`githubRest.ts`) both stand on it without one importing the
 * other.
 */

import { byName } from "../../model/nameOrder.js";
import { withoutStop } from "../../model/cutText.js";
import { programSaid } from "../../model/programSaid.js";
import {
	type GitHubFailure,
	type GitHubApi,
	type GitHubBudget,
	type GitHubBudgets,
	type GitHubHold,
	type GitHubRate,
	holdOn,
} from "../../model/githubBudget.js";
import { clockTime } from "../../model/clockTime.js";
import {
	failureText,
	errorWireAt,
	NamedFailure,
	withReason,
} from "../../model/failure.js";
import { type Reason } from "../../model/refusal.js";

const LATER_AGAIN = "時間をおいて、もう一度試してください。";

/**
 * A failure with words, never carrying the token: GitHub's own, or DevHub's
 * about what GitHub answered. Drawn under its own title with the person's
 * words as the detail; what GitHub or the program said goes with it, to
 * whoever asked and to the log.
 */
export class GitHubUnavailable extends NamedFailure {
	/**
	 * The HTTP status GitHub answered, when it answered one: a REST reader
	 * tells "no such Issue" (404) from a refusal by it, never by the words.
	 */
	readonly status: number | undefined;
	/**
	 * Until when one of GitHub's rate limits holds requests back (ms since the
	 * epoch), when that is what refused this one. Nothing is wrong then: it is
	 * asked again once the time is up, and whoever shows it says so.
	 */
	readonly until: number | undefined;
	/** One of GitHub's rate limits refused it (`limitReached`), `until` known or not. */
	readonly limited: boolean;
	constructor(
		readonly reason: Reason,
		about: {
			readonly status?: number;
			readonly until?: number;
			readonly limited?: true;
		} = {},
	) {
		super(withReason(errorWireAt("github_unavailable"), reason));
		this.name = "GitHubUnavailable";
		this.status = about.status;
		this.until = about.until;
		this.limited = about.limited === true;
	}
}

/** GitHub has nothing at what was asked for, or nothing this account may read; 410: an Issue deleted since. */
export function isNotThere(error: unknown): error is GitHubUnavailable {
	return (
		error instanceof GitHubUnavailable &&
		(error.status === 404 || error.status === 410)
	);
}

/** Whether `failure` is a rate limit's: a wait, and nothing wrong. */
export function isRateLimited(failure: unknown): boolean {
	return failure instanceof GitHubUnavailable && failure.limited;
}

/** How the person signs in to GitHub, or signs in again. */
export const RUN_GH_LOGIN = "ターミナルで `gh auth login` を実行してください。";

/** GitHub does not take the token `gh` holds. */
export function credentialsRefused(status?: number): GitHubUnavailable {
	return new GitHubUnavailable(
		{
			message:
				"GitHub refused DevHub's credentials. Run `gh auth login` and try again.",
			shown: `GitHub がサインイン情報を受け付けませんでした。${RUN_GH_LOGIN}`,
		},
		{ status },
	);
}

/** The request never got an answer: the network's words, never the request (which carries the token). */
export function notReached(failure: unknown): GitHubUnavailable {
	return new GitHubUnavailable({
		message: failureText(failure),
		shown:
			"GitHub に接続できませんでした。ネットワークの接続を確認してください。",
	});
}

/** An answer came, and could not be read. */
export function answerUnreadable(failure: unknown): GitHubUnavailable {
	return new GitHubUnavailable({
		message: `GitHub's answer could not be read: ${failureText(failure)}`,
		shown: `GitHub の応答を読み込めませんでした。${LATER_AGAIN}`,
	});
}

/**
 * GitHub answered `status` in place of what was asked (`where`: the REST
 * path), and said why (`answer`), when it did.
 */
export function answeredWith(
	status: number,
	answer: string | undefined,
	where?: string,
): GitHubUnavailable {
	const said = answer === undefined ? undefined : programSaid(answer);
	return new GitHubUnavailable(
		{
			message: `GitHub answered ${String(status)}${where === undefined ? "" : ` to ${where}`}${said === undefined ? "" : `: ${said}`}.`,
			shown:
				status >= 500
					? `GitHub 側でエラーが起きています。${LATER_AGAIN}`
					: status === 404
						? "見つからないか、サインインしているアカウントに見る権限がありません。URL と、ターミナルの `gh auth status` に出るアカウントを確認してください。"
						: `${gitHubRefused(said)}。`,
		},
		{ status },
	);
}

/** Until when requests to `api` are held back now, where that is known: what its budget holds. */
export function heldUntil(
	api: GitHubApi,
	now = Date.now(),
): number | undefined {
	return holdOn(budgets[api], now)?.until;
}

/**
 * One of GitHub's rate limits refused the request, or holds it back unsent:
 * `why` in the program's words, and until when, where GitHub said.
 */
export function limitReached(
	why: string,
	until: number | undefined,
	status?: number,
	now = Date.now(),
): GitHubUnavailable {
	return new GitHubUnavailable(
		{
			message: why,
			shown:
				until === undefined
					? "GitHub の利用上限に達しています。しばらくすると、また読み込めるようになります。"
					: `GitHub の利用上限に達したため、${clockTime(until, now)} まで読み込みを止めています。`,
		},
		{ status, until, limited: true },
	);
}

/** Where GitHub's API is, and how long one request of it may take. */
export const GITHUB_API = "https://api.github.com";
/** The most one page of a list holds, REST's `per_page` and GraphQL's `first` alike. */
export const GITHUB_PAGE = 100;
export const GITHUB_TIMEOUT_MS = 20_000;

const budgets: Record<GitHubApi, GitHubBudget> = {
	rest: { rates: [] },
	graphql: { rates: [] },
};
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
): { readonly rate?: GitHubRate; readonly hold?: GitHubHold } {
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
		...(retry === undefined || retry <= 0
			? {}
			: {
					hold: {
						until: now + retry * 1000,
						reason: {
							message: `GitHub said to retry after ${String(retry)} s`,
							shown: `GitHub が ${String(retry)} 秒待つよう求めました`,
						},
					},
				}),
	};
}

/**
 * What a refusal that is no rate limit's is (`answeredWith`'s words): a 401,
 * and a 403 GitHub gives no sentence for, are of the token.
 */
export function refusedWith(
	status: number,
	said: string | undefined,
	where?: string,
): GitHubUnavailable {
	return status === 401 || (status === 403 && said === undefined)
		? credentialsRefused(status)
		: answeredWith(status, said, where);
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

/** Each API's budget now: no request of its own. */
export function gitHubBudgets(): GitHubBudgets {
	return { ...budgets };
}

/**
 * Throws while `api`'s limit is waited out: a request sent before it is over
 * is refused, and counts against DevHub. Said to its budget as a rate
 * limit's failure, as one GitHub refused is.
 */
export function refuseWhileHeld(api: GitHubApi, now = Date.now()): void {
	const hold = holdOn(budgets[api], now);
	if (hold === undefined) return;
	const refusal = limitReached(
		`${hold.reason.message}: not asking again before ${new Date(hold.until).toISOString()}.`,
		hold.until,
		undefined,
		now,
	);
	noteGitHubCall(api, { reason: refusal.reason, rateLimited: true }, now);
	throw refusal;
}

/**
 * Called when a request ended, read or not: how its API stands moved with it
 * (`GitHubStatus` is told again). One listener.
 */
export function onGitHubCallEnded(run: (() => void) | undefined): void {
	listener = run;
}

/** For tests: forget every budget. */
export function resetGitHubBudgets(): void {
	budgets.rest = { rates: [] };
	budgets.graphql = { rates: [] };
}

/** `api` is held until `hold.until`: the longest said stands. */
export function noteHold(api: GitHubApi, hold: GitHubHold): void {
	const kept = budgets[api].hold;
	if (kept === undefined || hold.until > kept.until)
		budgets[api] = { ...budgets[api], hold };
}

/** A resource's budget as an answer said it; the cost, which few say, stays. */
export function noteRate(rate: GitHubRate): void {
	const api = apiOfResource(rate.resource);
	const { rates } = budgets[api];
	const cost =
		rate.cost ?? rates.find((one) => one.resource === rate.resource)?.cost;
	budgets[api] = {
		...budgets[api],
		rates: [
			...rates.filter((one) => one.resource !== rate.resource),
			{ ...rate, ...(cost === undefined ? {} : { cost }) },
		].sort((a, b) => byName(a.resource, b.resource)),
	};
}

/** One answer's rate headers, to `api`'s budget; and what they said. */
export function noteRateHeaders(
	api: GitHubApi,
	headers: Pick<Headers, "get">,
	now = Date.now(),
): ReturnType<typeof parseRateHeaders> {
	const seen = parseRateHeaders(headers, now);
	if (seen.rate !== undefined) noteRate(seen.rate);
	if (seen.hold !== undefined) noteHold(api, seen.hold);
	return seen;
}

/**
 * How one request to `api` ended: read (no `failure`), or not, with why.
 * Every request DevHub makes of GitHub says it here, the ones refused
 * before they were sent (a limit being waited out) included.
 */
export function noteGitHubCall(
	api: GitHubApi,
	failure?: GitHubFailure,
	now = Date.now(),
): void {
	budgets[api] = {
		...budgets[api],
		lastAt: now,
		...(failure === undefined
			? { lastOkAt: now }
			: { lastFailure: { at: now, ...failure } }),
	};
	listener?.();
}

/** GitHub's own sentence in a refused answer's body, its full stop off; none when it has none to read. */
export async function refusalSentence(
	response: Response,
): Promise<string | undefined> {
	try {
		const body = (await response.json()) as { message?: unknown } | null;
		return typeof body?.message === "string"
			? withoutStop(body.message)
			: undefined;
	} catch {
		return undefined;
	}
}

/** GitHub answered with an error: `said`, its own words, when it had any. */
export function gitHubRefused(said: string | undefined): string {
	return `GitHub が要求を断りました${said === undefined ? "" : `: ${said}`}`;
}

/** What every request to GitHub's REST API says of itself. */
export const GITHUB_API_HEADERS = {
	accept: "application/vnd.github+json",
	"x-github-api-version": "2022-11-28",
	"user-agent": "DevHub",
} as const;

/** The same, asked as whoever `token` is. */
export function gitHubHeaders(token: string) {
	return { ...GITHUB_API_HEADERS, authorization: `bearer ${token}` };
}
