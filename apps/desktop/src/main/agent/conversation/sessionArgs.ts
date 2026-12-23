/**
 * Which session an argv goes on with, and how one is put there.
 *
 * A resumed Agent is an ordinary launch whose profile snapshot ends with what
 * the CLI's terminal mode is told — `--resume <id>` for Claude, `resume <id>`
 * for Codex. The same arguments go on with it in a terminal by hand
 * (`main/shell/agentCliTerminal.ts`). They are in the snapshot, so an Agent's
 * record says what it resumed, and a restart of DevHub reads the same answer
 * back from it.
 *
 * Structured mode reads that spelling where it has to differ: Claude's
 * stream-json takes `--resume` as it is, and Codex's `app-server` has no such
 * argument — it resumes by `thread/resume` — so `resumedSession` is the one
 * inverse, and the Codex launch takes the pair off its argv and hands the id
 * to its adapter.
 */

import { type SessionId, isSessionId } from "../../../model/ids.js";
import type { AgentProfile } from "../../../model/agentProfile.js";
import { listsSessions } from "./sessionReading.js";
import { appServerArgs } from "./codex/argv.js";

/** The word before a session's id, where each CLI's terminal mode is told to go on with one. */
function resumeWord(kind: AgentProfile["kind"]): string {
	switch (kind) {
		case "claude":
			return "--resume";
		case "codex":
			return "resume";
		case "opencode":
			// The TUI's own `--session`; a GUI Agent's host takes it out of
			// `acp`'s argv, and the adapter names the session in the handshake.
			return "--session";
		default:
			throw new Error(`a ${kind} Agent has no sessions to resume`);
	}
}

/** How each CLI's terminal mode is told to go on with a session. */
export function resumeArgs(
	kind: AgentProfile["kind"],
	session: SessionId,
): readonly string[] {
	return [resumeWord(kind), session];
}

/**
 * The CLI's argv for a session: `args` with every argument that picks a
 * session taken out, and `session` — the arguments that pick this one
 * (`resumeArgs`, a rewind's cut), or none for a new session — at the end.
 *
 * The one place a session is put into an argv: a launch that resumes, a
 * `/resume` and a rewind all compose theirs here, so an argv
 * that already picked a session (a resumed launch's record, a profile's own
 * `--continue`) never carries two for the CLI to choose between.
 */
export function withSession(
	kind: AgentProfile["kind"],
	args: readonly string[],
	session: readonly string[],
): readonly string[] {
	const kept: string[] = [];
	for (let at = 0; at < args.length; at += 1) {
		const taken = sessionArgumentsAt(kind, args, at);
		if (taken === 0) kept.push(args[at]!);
		else at += taken - 1;
	}
	return [...kept, ...session];
}

/** How many of `args` from `at` on pick a session: 0 when `args[at]` does not. */
function sessionArgumentsAt(
	kind: AgentProfile["kind"],
	args: readonly string[],
	at: number,
): number {
	const arg = args[at]!;
	const next = args[at + 1];
	const withValue = next !== undefined && !next.startsWith("-") ? 2 : 1;
	switch (kind) {
		case "claude":
			// `--fork-session` picks a new session off the one resumed: a fork
			// going on with its own session (a restart, a rewind) no longer forks.
			if (
				["--continue", "-c", "--resume-drops-turn", FORK_SESSION].includes(arg)
			)
				return 1;
			if (arg.startsWith("--resume=") || arg.startsWith("--resume-session-at="))
				return 1;
			if (arg === "--resume" || arg === "-r") return withValue;
			if (arg === "--resume-session-at") return 2;
			return 0;
		case "codex":
			// `fork <thread>` (`CODEX_FORK_ARG`) picks a new thread off that
			// one: a fork going on with its own thread no longer forks.
			if (arg === CODEX_FORK_ARG) return withValue;
			if (arg !== "resume") return 0;
			if (next === "--last") return 2;
			return withValue;
		case "opencode":
			// The TUI's `--session <id>`, `--continue` and `--fork`, and the
			// cut a rewind starts a GUI Agent's host on (`OPENCODE_FORK_ARG`).
			if (["--continue", "-c", "--fork"].includes(arg)) return 1;
			if (arg.startsWith("--session=")) return 1;
			if (arg === "--session" || arg === "-s") return withValue;
			if (arg === OPENCODE_FORK_ARG) return 3;
			return 0;
		default:
			throw new Error(`a ${kind} Agent has no sessions to pick`);
	}
}

/** What `args` end by resuming, as they say it: a profile's own may name no session's id. */
export function resumedWord(
	kind: AgentProfile["kind"],
	args: readonly string[],
): string | undefined {
	if (!listsSessions(kind)) return undefined;
	const session = args.at(-1);
	if (args.length < 2 || session === undefined) return undefined;
	return args.at(-2) === resumeWord(kind) ? session : undefined;
}

/**
 * The session `resumeArgs` put at the end of `args`, if it put one there. A
 * GUI launch whose arguments name something that is no id is refused where it
 * starts (`AgentStarts`), so nothing here says it again.
 */
export function resumedSession(
	kind: AgentProfile["kind"],
	args: readonly string[],
): SessionId | undefined {
	const session = resumedWord(kind, args);
	return session !== undefined && isSessionId(session) ? session : undefined;
}

/**
 * The session `args` go on with, wherever in them it is named: the one resumed
 * or forked, with a rewind's cut after it or not. `resumedSession` is of a
 * launch that ends by resuming.
 */
export function pickedSession(
	kind: AgentProfile["kind"],
	args: readonly string[],
): SessionId | undefined {
	const at = args.lastIndexOf(resumeWord(kind));
	const session = at === -1 ? undefined : args[at + 1];
	return session !== undefined && isSessionId(session) ? session : undefined;
}

/**
 * The argument a rewind of an OpenCode GUI Agent starts its host on, before
 * the session and the message to cut it at: `guiAgentCli` forks the session
 * there before `opencode acp` starts.
 */
export const OPENCODE_FORK_ARG = "--devhub-fork-at";

/**
 * The argument that makes a Codex launch a fork of a thread, before the
 * thread's id: `codex fork <thread>`, as the CLI spells it. A GUI Agent's
 * host takes it out of `app-server`'s argv, and the adapter forks the
 * thread in the handshake (`thread/fork`).
 */
export const CODEX_FORK_ARG = "fork";

const FORK_SESSION = "--fork-session";

/**
 * Claude's arguments that fork `session` rather than resume it: a new session id
 * (`--fork-session`), the original's conversation. `--fork-session` comes
 * last, so nothing reading the argv takes the fork for a launch that resumed
 * the original (`resumedSession`).
 */
export function forkArgs(session: SessionId): readonly string[] {
	return [...resumeArgs("claude", session), FORK_SESSION];
}

/** Whether Claude's `args` fork a session (`forkArgs`), whatever follows them. */
export function forksClaudeSession(args: readonly string[]): boolean {
	return (
		pickedSession("claude", args) !== undefined && args.includes(FORK_SESSION)
	);
}

/** The arguments that fork Codex `thread` (`CODEX_FORK_ARG`), last in an argv. */
export function codexForkArgs(thread: SessionId): readonly string[] {
	return [CODEX_FORK_ARG, thread];
}

/** The thread `codexForkArgs` put at the end of `args`, if it put one there. */
export function forkedCodexThread(args: readonly string[]): string | undefined {
	const thread = args.at(-1);
	if (args.length < 2 || thread === undefined) return undefined;
	return args.at(-2) === CODEX_FORK_ARG ? thread : undefined;
}

/**
 * A Codex launch's argv in `app-server` mode, and the thread it resumes or
 * forks (`codexForkArgs`): the one place a GUI Codex argv is made from a
 * profile's, for the host's CLI, its restarts and a listing alike.
 *
 * The session's arguments are taken out wherever they are, not only at the
 * end: what is put after them at a launch (the project's trust,
 * `withProjectTrust`) left `resume <thread>` in the argv before
 * `app-server`, and `codex resume <thread> … app-server` is Codex's terminal
 * UI resuming the thread with "app-server" as its prompt, which on a host's
 * pipe says "stdin is not a terminal" and exits.
 */
export function codexStructuredArgs(args: readonly string[]): {
	readonly args: readonly string[];
	readonly resumeThreadId: string | undefined;
	readonly forkThreadId: string | undefined;
} {
	const picked: (readonly string[])[] = [];
	for (let at = 0; at < args.length; at += 1) {
		const taken = sessionArgumentsAt("codex", args, at);
		if (taken === 0) continue;
		picked.push(args.slice(at, at + taken));
		at += taken - 1;
	}
	if (picked.length > 1)
		throw new Error(
			`DevHub bug: the Codex argv ${JSON.stringify(args)} picks ${String(picked.length)} threads (${picked.map((one) => one.join(" ")).join(", ")}); one argv picks at most one (withSession)`,
		);
	const [word, thread] = picked[0] ?? [];
	if (word !== undefined && (thread === undefined || thread.startsWith("-")))
		throw new Error(
			`a GUI Codex Agent goes on with a thread by its id, and ${JSON.stringify(args)} has \`${picked[0]!.join(" ")}\`: app-server has no such argument`,
		);
	return {
		args: appServerArgs(withSession("codex", args, [])),
		resumeThreadId: word === "resume" ? thread : undefined,
		forkThreadId: word === CODEX_FORK_ARG ? thread : undefined,
	};
}
