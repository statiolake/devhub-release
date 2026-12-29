/**
 * Where Claude keeps a session's files, said here only: `<config>/projects/`,
 * a folder per directory it ran in, in it the session as `<id>.jsonl`, and
 * what the session spawned (subagents, large tool results) in the folder
 * `<id>/` beside it.
 */

import { PRIVATE_FOLDER } from "../../../../model/atomicFile.js";
import {
	isSessionId,
	type SessionId,
	asSessionId,
} from "../../../../model/ids.js";
import {
	copyFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	readdirSync,
	statSync,
} from "node:fs";
import { join } from "node:path";
import type { SessionFiles } from "../../claudeAccounts.js";
import type { UsageRecord } from "../../../../model/tokenRequest.js";
import { isJsonObject } from "../../../../model/jsonValue.js";
import { pathBelow } from "../../../../model/pathWithin.js";

/** The folder of every directory's sessions, in a config dir. */
export const claudeProjects = (configDir: string) => `${configDir}/projects`;

/**
 * The name Claude keeps a directory's sessions under, in `projects/`: every
 * character but a letter or a digit as `-`.
 */
export function claudeProjectName(cwd: string): string {
	return cwd.replace(/[^a-zA-Z0-9]/g, "-");
}

/** What follows the id in a transcript's name. */
export const CLAUDE_TRANSCRIPT_END = ".jsonl";

/** Session `session`'s file, in its project's folder; also as a script names it (`$1`, `$3`). */
export const claudeSessionFile = (project: string, session: string) =>
	`${project}/${session}${CLAUDE_TRANSCRIPT_END}`;

/** The folder of what the session spawned, beside its file. */
export const claudeSessionFolder = (project: string, session: string) =>
	`${project}/${session}`;

/** The record of a workflow the session ran, in its folder. */
export const claudeWorkflowFile = (folder: string, run: string) =>
	`${folder}/workflows/${run}.json`;

/** The files a search of `projects/` takes: a session's, and its subagents'. */
export const CLAUDE_TRANSCRIPTS = `*${CLAUDE_TRANSCRIPT_END}`;

/**
 * A subagent's files, in the folder `subagents/` of its session's: its
 * transcript `agent-<id>.jsonl`, and beside it what it was started as.
 */
const SUBAGENT = "agent-";
const SUBAGENT_META_END = ".meta.json";

/** What each subagent was started as, as a search of `projects/` names them. */
export const CLAUDE_SUBAGENT_METAS = `${SUBAGENT}*${SUBAGENT_META_END}`;

/** The file that says what the subagent of transcript `transcript` was started as. */
export const claudeSubagentMeta = (transcript: string) =>
	`${transcript.slice(0, -CLAUDE_TRANSCRIPT_END.length)}${SUBAGENT_META_END}`;

/** What a subagent was asked to do, from that file (`claudeSubagentMeta`). */
export function claudeSubagentLabel(meta: Buffer): string | undefined {
	try {
		const value = JSON.parse(meta.toString("utf8")) as Record<string, unknown>;
		const description = value["description"];
		const type = value["agentType"];
		if (typeof description === "string" && description.trim() !== "")
			return description.trim();
		if (typeof type === "string" && type !== "") return type;
	} catch {
		// Not there yet, or cut short: the subagent is named by its id.
	}
	return undefined;
}

/** The variable that names the config dir. */
const CONFIG_DIR = "CLAUDE_CONFIG_DIR";

/** An environment, as far as the config dir is read from it. */
type Environment = Readonly<Record<string, string | undefined>>;

/**
 * The config dir of a CLI started with `profile`'s environment over the
 * machine's: the one `CLAUDE_CONFIG_DIR` names, else the one in the home
 * directory.
 */
export const claudeConfigDir = (
	profile: Environment,
	machine: Environment,
	home: string,
) => profile[CONFIG_DIR] ?? machine[CONFIG_DIR] ?? `${home}/.claude`;

/** What has a CLI keep its state in `configDir`, over its profile's environment. */
export const inClaudeConfigDir = (
	configDir: string,
): Readonly<Record<string, string>> => ({ [CONFIG_DIR]: configDir });

/** The folder of what Claude keeps of each process of its that runs, in a config dir. */
export const claudeProcesses = (configDir: string) => `${configDir}/sessions`;

/** Process `pid`'s, in that folder. */
export const claudeProcess = (folder: string, pid: string) =>
	`${folder}/${pid}.json`;

/** The session a process is in, as its file says; undefined: it names none. */
export function claudeProcessSession(text: string): SessionId | undefined {
	try {
		const value: unknown = JSON.parse(text);
		return isJsonObject(value) ? asSessionId(value["sessionId"]) : undefined;
	} catch {
		// Cut off or no JSON: it names none, which the caller says.
		return undefined;
	}
}

/** What a transcript is a transcript of: a session, or one subagent of it. */
export type TranscriptOf = Pick<UsageRecord, "session" | "subagent">;

/** What `path`, under config dir `configDir`, is the transcript of: a session, or a subagent of one. */
export function claudeTranscriptOf(
	configDir: string,
	path: string,
): TranscriptOf | undefined {
	const parts = pathBelow(path, claudeProjects(configDir))?.split("/") ?? [];
	if (parts.length === 2 && parts[1]!.endsWith(CLAUDE_TRANSCRIPT_END))
		return transcript(parts[1]!.slice(0, -CLAUDE_TRANSCRIPT_END.length));
	const sub = parts[3] ?? "";
	if (
		parts.length === 4 &&
		parts[2] === "subagents" &&
		sub.startsWith(SUBAGENT) &&
		sub.endsWith(CLAUDE_TRANSCRIPT_END)
	)
		return transcript(
			parts[1]!,
			sub.slice(SUBAGENT.length, -CLAUDE_TRANSCRIPT_END.length),
		);
	return undefined;
}

function transcript(
	session: string,
	subagent?: string,
): TranscriptOf | undefined {
	if (!isSessionId(session)) return undefined;
	return { session, ...(subagent === undefined ? {} : { subagent }) };
}

/**
 * A session's files between two config dirs on this Mac, for moving a
 * conversation to another account (`claudeAccounts.ts`). Copied, never moved:
 * the account the Agent leaves keeps its copy. Not `carryClaudeSession`
 * (`sessions.ts`): that one keeps the copy it finds, this one is asked only
 * once the copy there is known to be older, and replaces it.
 */
export const localSessionFiles: SessionFiles = {
	projects(configDir, session) {
		let names: string[];
		try {
			names = readdirSync(claudeProjects(configDir));
		} catch {
			return [];
		}
		return names.filter(
			(project) => this.modified(configDir, project, session) !== undefined,
		);
	},
	modified(configDir, project, session) {
		return statSync(
			claudeSessionFile(join(claudeProjects(configDir), project), session),
			{ throwIfNoEntry: false },
		)?.mtimeMs;
	},
	copy(from, to, project, session) {
		if (project.includes("/") || project.startsWith("."))
			throw new Error(`not a session to copy: ${project}/${session}`);
		const source = join(claudeProjects(from), project);
		const target = join(claudeProjects(to), project);
		mkdirSync(target, { recursive: true, mode: PRIVATE_FOLDER });
		copyFileSync(
			claudeSessionFile(source, session),
			claudeSessionFile(target, session),
		);
		const beside = claudeSessionFolder(source, session);
		if (existsSync(beside))
			cpSync(beside, claudeSessionFolder(target, session), {
				recursive: true,
				force: true,
			});
	},
};
