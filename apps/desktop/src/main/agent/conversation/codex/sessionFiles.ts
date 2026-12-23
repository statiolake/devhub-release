/**
 * Where Codex keeps a thread's file, said here only: `rollout-<time>-<thread
 * id>.jsonl`, under its home's `sessions/YYYY/MM/DD`, or in
 * `archived_sessions` once archived.
 */
import { DAY_MS } from "../../../../model/clock.js";
import { isSessionId, type SessionId } from "../../../../model/ids.js";

const THREADS = "sessions";
const ARCHIVED = "archived_sessions";

/** The folder of every live thread's rollout, in Codex's home. */
export const codexThreads = (home: string) => `${home}/${THREADS}`;

/** The files a search of it takes. */
export const CODEX_ROLLOUTS = "rollout-*.jsonl";

/** The name of `thread`'s, as a shell's pattern: when it began is not known. */
export const codexRolloutOf = (thread: string) => `rollout-*-${thread}.jsonl`;

/** A path that ends in a rollout's name, as awk's pattern between slashes. */
export const CODEX_ROLLOUT_AWK = String.raw`\/rollout-[^\/]*\.jsonl$`;

/** The thread whose rollout `path` names; undefined for any other file. */
export function rolloutThread(path: string): SessionId | undefined {
	const id =
		/(?:^|\/)rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-([^/]+)\.jsonl$/u.exec(
			path,
		)?.[1];
	return id !== undefined && isSessionId(id) ? id : undefined;
}

/**
 * The folders under Codex's home that can hold thread `thread`'s rollout,
 * as a search for it lists them: `sessions/YYYY/MM/DD` of the
 * day it started, and `archived_sessions`. A thread id Codex makes is a
 * UUIDv7, whose first 48 bits are the time it was made: the day's folder
 * is named in the machine's local time, so the day before and after are
 * asked too. An id of another shape (an older Codex's) names no day: every
 * day's folder is listed, three levels down and no deeper.
 */
export function codexThreadFolders(thread: string): readonly string[] {
	const v7 = /^([0-9a-f]{8})-([0-9a-f]{4})-7[0-9a-f]{3}-/iu.exec(thread);
	if (v7 === null) return [`${THREADS}/*/*/*`, ARCHIVED];
	const made = Number.parseInt(`${v7[1]!}${v7[2]!}`, 16);
	const day = (at: number) => {
		const date = new Date(at);
		const two = (n: number) => String(n).padStart(2, "0");
		return `${THREADS}/${String(date.getUTCFullYear())}/${two(date.getUTCMonth() + 1)}/${two(date.getUTCDate())}`;
	};
	return [day(made), day(made - DAY_MS), day(made + DAY_MS), ARCHIVED];
}
