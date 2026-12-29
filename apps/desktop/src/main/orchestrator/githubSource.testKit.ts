/**
 * GitHub's items (`githubItems.ts`) and REST's change detection
 * (`githubFreshness.ts`) with every port they have, for tests: `given` in
 * place of the ones the test is about.
 */

import type { GitHubRate } from "../../model/githubBudget.js";
import { bodyRate } from "../shell/githubGraphQl.js";
import { GitHubFreshness, type FreshnessPorts } from "./githubFreshness.js";
import { GitHubItemKeeper } from "../shell/githubItemKeeper.js";
import { GitHubItemSource, type GitHubSourcePorts } from "./githubItems.js";

/** REST not answering yet: it says nothing of what moved, so every pass is read. */
const UNANSWERED: GitHubSourcePorts["rest"] = {
	get: () => new Promise(() => undefined),
	write: () => Promise.reject(new Error("this test gives no REST write")),
};

/** The items' source; unless `given` says otherwise, timers never come due and blind waits are on its timers. */
export function sourceWith(
	given: Pick<GitHubSourcePorts, "settings" | "post"> &
		Partial<GitHubSourcePorts>,
): GitHubItemSource {
	const after = given.after ?? (() => () => undefined);
	const now = given.now ?? Date.now;
	// What `postGraphQl` keeps of each answer's body.
	let rate: GitHubRate | undefined;
	return new GitHubItemSource({
		rate: () => rate,
		items: new GitHubItemKeeper(),
		linked: () => [],
		token: () => Promise.resolve({ kind: "token" as const, token: "t" }),
		rest: UNANSWERED,
		pace: { after },
		polled: () => undefined,
		learned: () => undefined,
		changed: () => undefined,
		now,
		random: () => 0,
		log: () => undefined,
		...given,
		post: async (...asked) => {
			const answer = await given.post(...asked);
			rate = bodyRate(answer.data, now()) ?? rate;
			return answer;
		},
		after,
	});
}

/** The change detection on `given`'s REST and clock. */
export function freshnessWith(
	given: Pick<FreshnessPorts, "rest" | "tracked" | "after" | "now"> &
		Partial<FreshnessPorts>,
): GitHubFreshness {
	return new GitHubFreshness({
		stands: () => undefined,
		token: () => Promise.resolve({ kind: "token" as const, token: "t" }),
		boards: () => [],
		refresh: () => Promise.resolve(),
		wake: () => undefined,
		pace: { after: given.after },
		changed: () => undefined,
		log: () => undefined,
		...given,
	});
}
