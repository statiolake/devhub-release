/**
 * The client of GitHub's GraphQL, as `githubRest.ts` is of its REST: one
 * request, its timeout, its limits and how it is refused. What is asked is its
 * callers'.
 */

import { momentIn } from "../../model/clockTime.js";
import { programSaid } from "../../model/programSaid.js";
import { type GitHubRate, holdOn } from "../../model/githubBudget.js";
import {
	answeredWith,
	answerUnreadable,
	credentialsRefused,
	GitHubUnavailable,
	isRateRefusal,
	limitReached,
	noteGitHubCall,
	noteRateHeaders,
	notReached,
	refusalSentence,
	GITHUB_API,
	GITHUB_TIMEOUT_MS,
	gitHubBudgets,
	noteRate,
	refuseWhileHeld,
	gitHubRefused,
	gitHubHeaders,
} from "./githubHttp.js";

/** One of GitHub's complaints: `path` names the field it is about (`nodes`, 3; `projectV2`). */
export interface GraphQlError {
	readonly message?: string;
	readonly type?: string;
	readonly path?: readonly (string | number)[];
}

/** What GitHub answers a query: `Data` is what it asked for, any of which may be missing. */
export interface GraphQlAnswer<Data> {
	readonly data?: Data | null;
	readonly errors?: readonly GraphQlError[] | null;
}

/** A GraphQL request: the query, and its variables' values. */
export interface GraphQlBody {
	readonly query: string;
	readonly variables: Readonly<Record<string, unknown>>;
}

/**
 * One GraphQL request with `token`: the one way to GraphQL, whoever shapes the
 * query (the reads of `github.ts`, the orchestrator's items). `Data` is what
 * the query asked for, as its caller reads it; the token is never in what is
 * thrown.
 *
 * So it is the one place that holds back while GraphQL's limit does
 * (`refuseWhileHeld`).
 */
export async function postGraphQl<Data = unknown>(
	body: GraphQlBody,
	token: string,
): Promise<GraphQlAnswer<Data>> {
	refuseWhileHeld("graphql");
	const controller = new AbortController();
	const timer = setTimeout(() => {
		controller.abort();
	}, GITHUB_TIMEOUT_MS);
	// Every way this ends is said to the call log (`noteGitHubCall`): the
	// GitHub card judges GraphQL's budget by it, so a failure is
	// never left looking like the last success.
	// One moment for everything an answer says, its headers and how it ended,
	// as the REST client does: two clocks read a millisecond apart would make
	// a refusal look newer than the rates it carried.
	let answeredAt: number | undefined;
	const failed = (
		failure: GitHubUnavailable,
		rateLimited = false,
	): GitHubUnavailable => {
		noteGitHubCall(
			"graphql",
			{ reason: failure.reason, rateLimited },
			answeredAt,
		);
		return failure;
	};
	// The answer is read inside the same timeout as the request: a body that
	// stalls must fail, not hold its caller (one request at a time) forever.
	try {
		let response: Response;
		try {
			response = await fetch(`${GITHUB_API}/graphql`, {
				method: "POST",
				headers: {
					...gitHubHeaders(token),
					"content-type": "application/json",
				},
				body: JSON.stringify(body),
				signal: controller.signal,
			});
		} catch (error: unknown) {
			throw failed(notReached(error));
		}
		// Every answer says where the limits stand, a refusal's too.
		answeredAt = Date.now();
		noteRateHeaders("graphql", response.headers, answeredAt);
		if (response.status === 401) {
			throw failed(credentialsRefused(response.status));
		}
		if (!response.ok) {
			// A 403 is as often a secondary rate limit as a refusal: GitHub's
			// own sentence says which.
			const said = await refusalSentence(response);
			const answered = answeredWith(response.status, said);
			if (isRateRefusal(response.status, response.headers, said))
				throw failed(
					limitReached(
						answered.reason.message,
						holdOn(gitHubBudgets().graphql, answeredAt)?.until,
						response.status,
						answeredAt,
					),
					true,
				);
			throw failed(
				response.status === 403 && said === undefined
					? credentialsRefused(response.status)
					: answered,
			);
		}
		let answer: GraphQlAnswer<Data>;
		try {
			answer = (await response.json()) as GraphQlAnswer<Data>;
		} catch (error: unknown) {
			throw failed(answerUnreadable(error));
		}
		noteGraphQlAnswer(answer, answeredAt);
		return answer;
	} finally {
		clearTimeout(timer);
	}
}

/** Whether one of a 200's errors is a rate limit's. */
export function saysRateLimit(error: GraphQlError): boolean {
	return (
		error.type === "RATE_LIMITED" || /rate limit/iu.test(error.message ?? "")
	);
}

/** Whether one of a 200's errors is that the token may not read Projects. */
export function saysScopeMissing(error: GraphQlError): boolean {
	return (
		error.type === "INSUFFICIENT_SCOPES" ||
		/read:project|required scopes/iu.test(error.message ?? "")
	);
}

/** What GitHub said in place of an answer, in a 200's errors. */
export function graphQlRefusal(
	errors: readonly GraphQlError[],
): GitHubUnavailable {
	const limited = errors.find(saysRateLimit);
	if (limited !== undefined)
		return limitReached(
			`GitHub: ${programSaid(limited.message ?? "rate limited")}`,
			holdOn(gitHubBudgets().graphql, Date.now())?.until,
		);
	const said = programSaid(
		errors.map((one) => one.message ?? "an error").join("; "),
	);
	return new GitHubUnavailable({
		message: `GitHub: ${said}`,
		shown: gitHubRefused(said),
	});
}

/** What a query asks to hear its cost and its budget (`bodyRate`). */
export const RATE_LIMIT = "rateLimit{ cost remaining limit resetAt }";

/**
 * GraphQL's budget as an answer's body says it, when the query asked
 * (`RATE_LIMIT`): the headers' reading of that moment, and what the query cost.
 */
export function bodyRate(data: unknown, at: number): GitHubRate | undefined {
	const said = (
		data as { readonly rateLimit?: Record<string, unknown> } | null | undefined
	)?.rateLimit;
	const { cost, remaining, limit } = said ?? {};
	const resetAt = momentIn(said?.["resetAt"]);
	if (
		typeof cost !== "number" ||
		typeof remaining !== "number" ||
		typeof limit !== "number" ||
		resetAt === undefined
	)
		return undefined;
	return {
		resource: "graphql",
		cost,
		remaining,
		limit,
		used: limit - remaining,
		resetAt,
		readAt: at,
	};
}

/**
 * A 200's errors, to the call log: GraphQL says a rate limit in the body
 * (`type: "RATE_LIMITED"`, a secondary limit answered 200), and an answer
 * with errors and no data read nothing. Partial data with errors is read.
 */
function noteGraphQlAnswer(answer: GraphQlAnswer<unknown>, at: number): void {
	const rate = bodyRate(answer.data, at);
	if (rate !== undefined) noteRate(rate);
	const errors = answer.errors ?? [];
	if (errors.some(saysRateLimit)) {
		noteGitHubCall(
			"graphql",
			{ reason: graphQlRefusal(errors).reason, rateLimited: true },
			at,
		);
		return;
	}
	if (
		errors.length > 0 &&
		(answer.data === undefined || answer.data === null)
	) {
		noteGitHubCall(
			"graphql",
			{ reason: graphQlRefusal(errors).reason, rateLimited: false },
			at,
		);
		return;
	}
	noteGitHubCall("graphql", undefined, at);
}
