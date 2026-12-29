/**
 * What reading a CLI's own sessions has in common, whichever CLI it is: what
 * an earlier session is, which CLIs keep them, and how a machine is asked.
 */

import { whyFailed } from "../../runtime/machineScript.js";
import type { PreviewLine } from "../../../model/pastSession.js";
import {
	isFollowedKind,
	type SessionNameKind,
} from "../../../model/agentProfile.js";
import { cutTo, lineTo } from "../../../model/cutText.js";
import { asSessionId, type SessionId } from "../../../model/ids.js";
import {
	isJsonObject,
	type JsonObject,
	jsonIn,
} from "../../../model/jsonValue.js";
import type { AgentProfile } from "../../../model/agentProfile.js";
import type { Runtime } from "../../runtime/runtime.js";
import { SessionsUnreadable } from "./failures.js";
import { machineNote } from "../../../model/machineName.js";
import { failureReason } from "../../failureReason.js";
import type { SessionScope } from "../../../model/pastSession.js";
import type { WorktreeOnBranch } from "../../../model/worktrees.js";

/**
 * The repository's checkouts, as `git worktree list` gives them (real paths),
 * and the prefix DevHub's own worktrees of it start with
 * (`worktreeSiblingPrefix`) — which still says a session ran in one of them
 * once its folder has been removed.
 */
export interface RepositoryWorktrees {
	readonly worktrees: readonly WorktreeOnBranch[];
	readonly siblingPrefix: string;
	/**
	 * The worktrees DevHub removed from it, each with the branch it was on
	 * (`model/removedWorktrees.ts`): what says a session ran in one of them
	 * when its folder was named by its caller, not by the prefix.
	 */
	readonly removed: readonly WorktreeOnBranch[];
}

/** Which sessions a listing is asked for. */
export interface SessionsAsked {
	/** The Workspace's directory, its real path. */
	readonly cwd: string;
	readonly scope: SessionScope;
	/**
	 * The repository the directory is a checkout of, where it is of one:
	 * `here` is then every checkout of it, and its worktrees that have been
	 * removed.
	 */
	readonly repository?: RepositoryWorktrees | undefined;
}

/** What a listing or a history needs of the profile: its command, as resolved on the machine. */
export type SessionProfile = Pick<
	AgentProfile,
	"id" | "kind" | "command" | "args" | "env" | "displayName" | "secretEnv"
>;
/** A profile resolved on a machine, whose sessions are read there. */
export interface ProfileOnMachine {
	readonly runtime: Runtime;
	readonly profile: SessionProfile;
}

/** How many messages a preview shows. */
const PREVIEWED = 6;

/** The JSON objects among the lines of a file's end; the first, likely cut, is not one. */
export function tailRecords(text: string): Record<string, unknown>[] {
	const records: Record<string, unknown>[] = [];
	for (const line of text.split("\n")) {
		if (line.trim().length === 0) continue;
		// The first line of a file's end is cut wherever the read began.
		const record = jsonRecord(line);
		if (record !== undefined) records.push(record);
	}
	return records;
}

/** The last of `lines`, as a preview shows them. */
export function previewed(lines: readonly PreviewLine[]): PreviewLine[] {
	return lines
		.slice(-PREVIEWED)
		.map(({ role, text }) => ({ role, text: cutTo(text.trim(), 600) }));
}

/** Whether a profile's CLI keeps sessions DevHub can list. */
export function listsSessions(
	kind: AgentProfile["kind"],
): kind is SessionNameKind {
	return isFollowedKind(kind);
}

export function resumableKind(kind: AgentProfile["kind"]): SessionNameKind {
	if (listsSessions(kind)) return kind;
	throw new Error(`a ${kind} profile has no sessions DevHub can list`);
}

/** `what` DevHub could not do on the machine, and `why`: it did not answer, or it said no. */
export const notTold = (runtime: Runtime, what: string, why: string): string =>
	`${what}${machineNote(runtime.names)}: ${why}`;

/** Refuse an answer of the machine's that says no (`notTold`). */
export function mustAnswer(
	runtime: Runtime,
	what: string,
	answer: Parameters<typeof whyFailed>[0],
): void {
	if (answer.code !== 0)
		throw new SessionsUnreadable(notTold(runtime, what, whyFailed(answer)));
}

/**
 * `runtime.exec`, with a failure to get an answer at all — a deadline, a
 * machine that is not there — said as what was being asked, not as the
 * runtime's own words about itself.
 */
export function askMachine(
	runtime: Runtime,
	what: string,
): (request: Parameters<Runtime["exec"]>[0]) => ReturnType<Runtime["exec"]> {
	return async (request) => {
		try {
			return await runtime.exec(request);
		} catch (failure: unknown) {
			throw new SessionsUnreadable(
				notTold(
					runtime,
					what,
					failureReason(
						failure,
						"the machine did not answer about its sessions",
					),
				),
				{ cause: failure },
			);
		}
	};
}

/** A session file's line as the record it holds, if it is a JSON object. */
export function jsonRecord(line: string): JsonObject | undefined {
	const value = jsonIn(line);
	return isJsonObject(value) ? value : undefined;
}

export function clippedLine(text: string): string {
	return lineTo(text, 200);
}

/**
 * The id a CLI's listing gives a session; undefined, and logged, for one no
 * CLI could be given: it could never be gone on with, so it is not offered.
 */
export function listedId(cli: string, id: unknown): SessionId | undefined {
	const session = asSessionId(id);
	if (session !== undefined) return session;
	console.warn(
		`[devhub] ${cli} lists a session as ${JSON.stringify(id)}, which is no session's id; left out`,
	);
	return undefined;
}
