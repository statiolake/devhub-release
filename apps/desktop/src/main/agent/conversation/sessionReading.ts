/**
 * What reading a CLI's own sessions has in common, whichever CLI it is: what
 * an earlier session is, which CLIs keep them, and how a machine is asked.
 */

import { cutTo, lineTo } from "../../../model/cutText.js";
import {
	type AgentId,
	isSessionId,
	type SessionId,
} from "../../../model/ids.js";
import { isJsonObject, type JsonObject } from "../../../model/jsonValue.js";
import type { AgentProfile } from "../../../model/agentProfile.js";
import type { Runtime } from "../../runtime/runtime.js";
import { SessionsUnreadable } from "./failures.js";
import { machineNote } from "../../../model/machineName.js";
import { failureReason } from "../../failureReason.js";

/** One earlier session, as the resume picker lists it. */
export interface PastSession {
	/** Claude's session id, Codex's thread id: what the launch resumes. */
	readonly id: SessionId;
	/** Its title, or its first message when it has none. */
	readonly title: string;
	/** When it last changed, in ms since the epoch, if the CLI says. */
	readonly updatedAt: number | undefined;
	/** The directory it ran in, if the CLI says. */
	readonly cwd: string | undefined;
	/** The git branch it was last on, if the CLI recorded one. */
	readonly branch: string | undefined;
	/**
	 * Whether an Agent in the Workspace listed for can go on with it. Claude
	 * resumes a session only in the directory it ran in (its file is kept
	 * under that directory's name), as its own `/resume` says of another
	 * project's; Codex resumes a thread in any directory it is given.
	 */
	readonly resumableHere: boolean;
	/**
	 * It ran in another worktree of the Workspace's repository: which one.
	 * Set only by a listing told about the repository (`ListingContext`).
	 */
	readonly worktree?: SessionWorktree;
	/**
	 * What the Agent running it now is called, or the name a person gave the
	 * one that ran it (`model/sessionMeta.ts`).
	 */
	readonly agentName?: string;
	/**
	 * The metadata of the Agent that ran it (`model/sessionMeta.ts`), or of
	 * the one running it now; absent when it has none.
	 */
	readonly meta?: Readonly<Record<string, string>>;
	/** The Agent that ran it (or runs it) is under the orchestrator's management. */
	readonly managed?: true;
	/** The model it ran on over its profile's own (`model/agentModel.ts`). */
	readonly model?: string;
	/**
	 * The listed Claude account whose folder holds it, by its profile
	 * (`claudeAccounts.ts`); absent where the accounts are not managed.
	 */
	readonly account?: string;
	/** The Agent running it now, if one is. */
	readonly liveAgentId?: AgentId;
}

/** The worktree a session ran in, when it is not the Workspace's own. */
export interface SessionWorktree {
	/** Its folder: where it is, or was. */
	readonly root: string;
	/** The branch checked out there, or the one the CLI last recorded. */
	readonly branch?: string;
	/**
	 * The folder is still one of the repository's worktrees. When it is not,
	 * a resume makes it again (`shell/sessionWorktree.ts`).
	 */
	readonly present: boolean;
}

/**
 * The repository's checkouts, as `git worktree list` gives them (real paths),
 * and the prefix DevHub's own worktrees of it start with
 * (`worktreeSiblingPrefix`) — which still says a session ran in one of them
 * once its folder has been removed.
 */
export interface RepositoryWorktrees {
	readonly worktrees: readonly {
		readonly path: string;
		readonly branch?: string;
	}[];
	readonly siblingPrefix: string;
	/**
	 * The worktrees DevHub removed from it, each with the branch it was on
	 * (`model/removedWorktrees.ts`): what says a session ran in one of them
	 * when its folder was named by its caller, not by the prefix.
	 */
	readonly removed: readonly {
		readonly path: string;
		readonly branch?: string;
	}[];
}

/**
 * Which sessions a listing offers: the Workspace's directory's, or every
 * directory's on the machine — as the CLIs' own pickers offer both.
 */
export type SessionScope = "here" | "everywhere";

/** One message of a session's last exchanges, as the picker previews it. */
export interface PreviewLine {
	readonly role: "person" | "agent";
	readonly text: string;
}

/** The kinds whose CLI keeps sessions DevHub can list and go on with. */
const RESUMABLE_KINDS = [
	"claude",
	"codex",
	"opencode",
] as const satisfies readonly AgentProfile["kind"][];

export type ResumableKind = (typeof RESUMABLE_KINDS)[number];

/** What a listing or a history needs of the profile: its command, as resolved on the machine. */
export type SessionProfile = Pick<
	AgentProfile,
	"id" | "kind" | "command" | "args" | "env" | "displayName" | "secretEnv"
>;
/** How many messages a preview shows. */
export const PREVIEWED = 6;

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

export function shortened(line: PreviewLine): PreviewLine {
	return { role: line.role, text: cutTo(line.text.trim(), 600) };
}

/** Whether a profile's CLI keeps sessions DevHub can list. */
export function listsSessions(
	kind: AgentProfile["kind"],
): kind is ResumableKind {
	return RESUMABLE_KINDS.some((one) => one === kind);
}

export function resumableKind(kind: AgentProfile["kind"]): ResumableKind {
	if (listsSessions(kind)) return kind;
	throw new Error(`a ${kind} profile has no sessions DevHub can list`);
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
				`${what}${machineNote(runtime.names)}: ${failureReason(failure, "the machine did not answer about its sessions")}`,
				{ cause: failure },
			);
		}
	};
}

/** A session file's line as the record it holds, if it is a JSON object. */
export function jsonRecord(line: string): JsonObject | undefined {
	let value: unknown;
	try {
		value = JSON.parse(line);
	} catch {
		return undefined;
	}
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
	if (typeof id === "string" && isSessionId(id)) return id;
	console.warn(
		`[devhub] ${cli} lists a session as ${JSON.stringify(id)}, which is no session's id; left out`,
	);
	return undefined;
}
