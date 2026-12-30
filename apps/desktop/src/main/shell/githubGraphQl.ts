/**
 * The client of GitHub's GraphQL, as `githubRest.ts` is of its REST. What is
 * asked is its callers'.
 */

import { momentIn } from "../../model/clockTime.js";
import { PROJECT_SCOPE } from "../../model/projectStatus.js";
import { programSaid } from "../../model/programSaid.js";
import type { GitHubRate } from "../../model/githubBudget.js";
import {
	answeredWith,
	answerUnreadable,
	refusedWith,
	GitHubUnavailable,
	isRateRefusal,
	limitReached,
	noteGitHubCall,
	noteRateHeaders,
	notReached,
	refusalSentence,
	GITHUB_API,
	GITHUB_TIMEOUT_MS,
	heldUntil,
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

export interface GraphQlBody {
	readonly query: string;
	readonly variables: Readonly<Record<string, unknown>>;
}

/**
 * The one way to GraphQL, whoever shapes the query, and so the one place that
 * holds back while GraphQL's limit does (`refuseWhileHeld`). The token is never
 * in what is thrown.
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
	// One moment for everything an answer says, its headers and how it ended: two
	// clocks read a millisecond apart would make a refusal look newer than the
	// rates it carried.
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
		if (!response.ok) {
			// A 403 is as often a secondary rate limit as a refusal: GitHub's
			// own sentence says which.
			const said = await refusalSentence(response);
			if (isRateRefusal(response.status, response.headers, said))
				throw failed(
					limitReached(
						answeredWith(response.status, said).reason.message,
						heldUntil("graphql", answeredAt),
						response.status,
						answeredAt,
					),
					true,
				);
			throw failed(refusedWith(response.status, said));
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

export function saysRateLimit(error: GraphQlError): boolean {
	return (
		error.type === "RATE_LIMITED" || /rate limit/iu.test(error.message ?? "")
	);
}

const SCOPE_MISSING = new RegExp(`${PROJECT_SCOPE}|required scopes`, "iu");

export function saysScopeMissing(error: GraphQlError): boolean {
	return (
		error.type === "INSUFFICIENT_SCOPES" ||
		SCOPE_MISSING.test(error.message ?? "")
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
			heldUntil("graphql"),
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
 * (`RATE_LIMIT`).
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
