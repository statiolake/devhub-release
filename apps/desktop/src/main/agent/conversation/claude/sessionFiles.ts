/**
 * Where Claude keeps a session's files, said here only: `<config>/projects/`,
 * a folder per directory it ran in, in it the session as `<id>.jsonl`, and
 * what the session spawned (subagents, large tool results) in the folder
 * `<id>/` beside it.
 */

import { isSessionId, type SessionId } from "../../../../model/ids.js";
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
export const claudeSessionFile = (project: string, session: SessionId) =>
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
 * The config dir: `CLAUDE_CONFIG_DIR`, the profile's before the machine's,
 * else the one in the home directory.
 */
export const claudeConfigDir = (
	profile: string | undefined,
	machine: string | undefined,
	home: string,
) => profile ?? machine ?? `${home}/.claude`;

/** What `path`, under config dir `configDir`, is the transcript of: a session, or a subagent of one. */
export function claudeTranscriptOf(
	configDir: string,
	path: string,
): { readonly session: SessionId; readonly subagent?: string } | undefined {
	const parts = pathBelow(path, claudeProjects(configDir))?.split("/") ?? [];
	if (parts.length === 2 && parts[1]!.endsWith(CLAUDE_TRANSCRIPT_END))
		return transcript(parts[1]!.slice(0, -CLAUDE_TRANSCRIPT_END.length));
	const sub = /^agent-(.+)\.jsonl$/u.exec(parts[3] ?? "");
	if (parts.length === 4 && parts[2] === "subagents" && sub)
		return transcript(parts[1]!, sub[1]!);
	return undefined;
}

function transcript(session: string, subagent?: string) {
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
		mkdirSync(target, { recursive: true, mode: 0o700 });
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
