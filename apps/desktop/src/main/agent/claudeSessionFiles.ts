/**
 * A Claude session's files in a config dir, on this Mac, for moving a
 * conversation to another account (`claudeAccounts.ts`).
 *
 * Claude keeps a session as `<config>/projects/<project>/<id>.jsonl`, and
 * what it spawned — subagents, large tool results — in the folder
 * `<config>/projects/<project>/<id>/` beside it (`resume.ts`). Both are
 * copied, never moved: the account the Agent leaves keeps its copy.
 */

import {
	copyFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	readdirSync,
	statSync,
} from "node:fs";
import { join } from "node:path";
import type { SessionFiles } from "./claudeAccounts.js";

/** A session id as Claude names its file: never a path. */
function plainId(session: string): boolean {
	return /^[A-Za-z0-9-]{1,128}$/u.test(session);
}

export const localSessionFiles: SessionFiles = {
	find(configDir, session) {
		if (!plainId(session)) return undefined;
		const projects = join(configDir, "projects");
		let names: string[];
		try {
			names = readdirSync(projects);
		} catch {
			return undefined;
		}
		let newest: { project: string; modified: number } | undefined;
		for (const project of names) {
			try {
				const modified = statSync(
					join(projects, project, `${session}.jsonl`),
				).mtimeMs;
				if (newest === undefined || modified > newest.modified)
					newest = { project, modified };
			} catch {
				// Not in this project.
			}
		}
		return newest;
	},
	copy(from, to, project, session) {
		if (!plainId(session) || project.includes("/") || project.startsWith("."))
			throw new Error(`not a session to copy: ${project}/${session}`);
		const source = join(from, "projects", project);
		const target = join(to, "projects", project);
		mkdirSync(target, { recursive: true, mode: 0o700 });
		copyFileSync(
			join(source, `${session}.jsonl`),
			join(target, `${session}.jsonl`),
		);
		const beside = join(source, session);
		if (existsSync(beside))
			cpSync(beside, join(target, session), { recursive: true, force: true });
	},
};
