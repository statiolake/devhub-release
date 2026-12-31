/** What reading a CLI's own sessions has in common, whichever CLI it is. */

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
import { succeeded } from "../../../model/endedWords.js";

/**
 * The repository's checkouts, as `git worktree list` gives them (real paths),
 * and the prefix DevHub's own worktrees of it start with
 * (`worktreeSiblingPrefix`).
 */
export interface RepositoryWorktrees {
	readonly worktrees: readonly WorktreeOnBranch[];
	readonly siblingPrefix: string;
	/**
	 * The worktrees DevHub removed from it (`model/removedWorktrees.ts`): what
	 * says a session ran in one of them when its folder was named by its caller,
	 * not by the prefix.
	 */
	readonly removed: readonly WorktreeOnBranch[];
}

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

/** Undefined: the directory's sessions alone, or everything. */
export function repositoryAsked({
	scope,
	repository,
}: Pick<SessionsAsked, "scope" | "repository">):
	| RepositoryWorktrees
	| undefined {
	return scope === "here" ? repository : undefined;
}

/** The command is as resolved on the machine. */
export type SessionProfile = Pick<
	AgentProfile,
	"id" | "kind" | "command" | "args" | "env" | "displayName" | "secretEnv"
>;
export interface ProfileOnMachine {
	readonly runtime: Runtime;
	readonly profile: SessionProfile;
}

const PREVIEWED = 6;

/**
 * The JSON objects among the lines of a file's end, whose first line is cut
 * wherever the read began.
 */
export function tailRecords(text: string): Record<string, unknown>[] {
	const records: Record<string, unknown>[] = [];
	for (const line of text.split("\n")) {
		if (line.trim().length === 0) continue;
		const record = jsonRecord(line);
		if (record !== undefined) records.push(record);
	}
	return records;
}

export function previewed(lines: readonly PreviewLine[]): PreviewLine[] {
	return lines
		.slice(-PREVIEWED)
		.map(({ role, text }) => ({ role, text: cutTo(text.trim(), 600) }));
}

export function listsSessions(
	kind: AgentProfile["kind"],
): kind is SessionNameKind {
	return isFollowedKind(kind);
}

export function resumableKind(kind: AgentProfile["kind"]): SessionNameKind {
	if (listsSessions(kind)) return kind;
	throw new Error(`a ${kind} profile has no sessions DevHub can list`);
}

/** `why`: the machine did not answer, or it said no. */
export const notTold = (runtime: Runtime, what: string, why: string): string =>
	`${what}${machineNote(runtime.names)}: ${why}`;

export function mustAnswer(
	runtime: Runtime,
	what: string,
	answer: Parameters<typeof whyFailed>[0],
): void {
	if (!succeeded(answer))
		throw new SessionsUnreadable(notTold(runtime, what, whyFailed(answer)));
}

/**
 * `runtime.exec`, with a failure to get an answer at all said as what was being
 * asked, not as the runtime's own words about itself.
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

export function jsonRecord(line: string): JsonObject | undefined {
	const value = jsonIn(line);
	return isJsonObject(value) ? value : undefined;
}

export function clippedLine(text: string): string {
	return lineTo(text, 200);
}

/**
 * Undefined, and logged, for one no CLI could be given: it could never be gone
 * on with, so it is not offered.
 */
export function listedId(cli: string, id: unknown): SessionId | undefined {
	const sessionId = asSessionId(id);
	if (sessionId !== undefined) return sessionId;
	console.warn(
		`[devhub] ${cli} lists a session as ${JSON.stringify(id)}, which is no session's id; left out`,
	);
	return undefined;
}
