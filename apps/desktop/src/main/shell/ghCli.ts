/**
 * The person's `gh`, which DevHub asks two things: the token it is signed in
 * with, and who that is.
 *
 * The token is read from `gh auth token` and used. It is never written to a
 * config file, never logged, and never put in an error message: a failure says
 * that authentication was refused, not what was refused with.
 */

import { ranAsText } from "../runtime/runtime.js";
import { exitCodeWords, type ProgramSaid } from "../../model/endedWords.js";
import type { GitHubLogin } from "../../model/github.js";
import { reasonOf } from "../../model/failure.js";
import { bothRead, type Reason } from "../../model/refusal.js";
import { ProgramFailure, runToEnd } from "../terminal/programRun.js";
import { programWhy } from "../../model/programSaid.js";
import { GitHubUnavailable, RUN_GH_LOGIN } from "./githubHttp.js";
import { withPathShortfall } from "./loginEnvironment.js";

const GH_TIMEOUT_MS = 10 * 1000;

/**
 * What came of running `gh`.
 *
 * `unrunnable` is every way DevHub failed to get an answer out of the binary —
 * missing from PATH, not executable, too slow — and it carries what was tried
 * and what happened, in the words of each of its two readers. It is apart from
 * a `gh` that ran and declined, because the fixes differ: `gh auth login` is
 * no advice for somebody who has no `gh`.
 */
export type GhRun = ({ readonly kind: "ran" } & ProgramSaid) | GhUnrunnable;
interface GhUnrunnable {
	readonly kind: "unrunnable";
	readonly reason: Reason;
}

/** No `gh` on the PATH DevHub was given. */
function ghMissing(): Reason {
	const { message, shown } = withPathShortfall({
		message: "there is no `gh` on DevHub's PATH",
		shown: "いまの PATH には gh がありません",
	});
	return {
		message,
		shown: `GitHub CLI（gh）が見つかりません。インストールするか、PATH に加えてください（${shown}）。`,
	};
}

/**
 * Run the person's `gh` with DevHub's environment. The one place that starts
 * the GitHub CLI. What it prints may be the token, so nothing here says it.
 */
export async function runGh(
	args: readonly string[],
	environment: Readonly<Record<string, string | undefined>>,
	timeoutMs: number,
): Promise<GhRun> {
	try {
		const { code, stdout, stderr } = ranAsText(
			await runToEnd({ file: "gh", args, env: environment, timeoutMs }),
		);
		return { kind: "ran", code, stdout, stderr };
	} catch (failure: unknown) {
		// The common one, and the one with a fix of its own: there is no `gh`
		// on the PATH DevHub was given.
		return {
			kind: "unrunnable",
			reason:
				failure instanceof ProgramFailure && failure.end === "missing"
					? ghMissing()
					: reasonOf(failure),
		};
	}
}

/**
 * What `gh` answered on stdout, for a question whose whole answer is one line.
 * `refused`: it ran and declined, by its exit or by saying nothing.
 */
async function askGh(
	args: readonly string[],
	environment: Readonly<Record<string, string | undefined>>,
): Promise<
	| { readonly kind: "output"; readonly text: string }
	| GhUnrunnable
	| (Pick<ProgramSaid, "code"> & {
			readonly kind: "refused";
			readonly why: string;
	  })
> {
	const ran = await runGh(args, environment, GH_TIMEOUT_MS);
	if (ran.kind === "unrunnable") return ran;
	const text = ran.stdout.trim();
	return ran.code === 0 && text.length > 0
		? { kind: "output", text }
		: { kind: "refused", code: ran.code, why: programWhy(ran.stderr) };
}

/** How `gh` ends when it is not signed in (`gh help exit-codes`), but for `gh auth token`. */
export const GH_SIGNED_OUT = 4;

/** The token, or why DevHub does not have one. */
export type GitHubTokenResult =
	| { readonly kind: "token"; readonly token: string }
	| GhUnrunnable
	| { readonly kind: "unauthenticated" };

/**
 * Why nothing can be asked of GitHub without a token, and what helps: one
 * sentence for whoever shows or prints it, a page or a command.
 *
 * Two problems with two fixes: telling somebody who has no `gh` to run
 * `gh auth login` is advice that cannot work, so each says its own.
 */
export function credentialsMissing(
	credentials: Exclude<GitHubTokenResult, { readonly kind: "token" }>,
): GitHubUnavailable {
	return new GitHubUnavailable(
		bothRead(
			credentials.kind === "unrunnable"
				? credentials.reason.shown
				: `GitHub にサインインしていません。${RUN_GH_LOGIN}`,
		),
	);
}

/** The token of `answer`; refused with why there is none (`credentialsMissing`). */
export function tokenOf(answer: GitHubTokenResult): string {
	if (answer.kind !== "token") throw credentialsMissing(answer);
	return answer.token;
}

/**
 * The token `gh` is holding, or why DevHub does not have one.
 *
 * Read on every poll rather than kept: a token that was revoked, refreshed or
 * logged out of should stop working when it stops being valid, and a copy in
 * this process is a copy that outlives the person's decision to end it.
 */
export async function readGitHubToken(
	environment: Readonly<Record<string, string | undefined>>,
): Promise<GitHubTokenResult> {
	const result = await askGh(["auth", "token"], environment);
	switch (result.kind) {
		case "output":
			return { kind: "token", token: result.text };
		case "unrunnable":
			return { kind: "unrunnable", reason: result.reason };
		case "refused":
			return { kind: "unauthenticated" };
	}
}

export async function readGitHubLogin(
	environment: Readonly<Record<string, string | undefined>>,
): Promise<GitHubLogin> {
	// `--jq` rather than parsing `gh auth status`, whose sentence is written for
	// a person and has been reworded between releases. This asks for the one
	// field and gets the one field.
	const result = await askGh(["api", "user", "--jq", ".login"], environment);
	switch (result.kind) {
		case "output":
			return { kind: "login", login: result.text };
		case "unrunnable":
			return { kind: "unknown", reason: result.reason.shown };
		case "refused":
			return {
				kind: "unknown",
				reason:
					result.code === GH_SIGNED_OUT
						? credentialsMissing({ kind: "unauthenticated" }).reason.shown
						: `gh が GitHub のユーザー名を答えませんでした（${result.why || exitCodeWords(result.code)}）。`,
			};
	}
}
