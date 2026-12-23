/**
 * Codex's sessions (its threads), as DevHub lists, previews and finds them.
 *
 * Codex answers `thread/list` on `app-server`, filtered to the Workspace's
 * directory. A short-lived app-server is started for the one question.
 */

import { SESSIONS_READ } from "../../../../model/verbCards.js";
import { machineScript, whyFailed } from "../../../runtime/machineScript.js";
import { codexRolloutOf, codexThreadFolders } from "./sessionFiles.js";
import type { SessionId } from "../../../../model/ids.js";
import { readText } from "../../../runtime/wholeText.js";
import { machinePrefix } from "../../../../model/machineName.js";
import {
	type PreviewLine,
	tailRecords,
	PREVIEWED,
	shortened,
	type SessionProfile,
	type SessionScope,
	type RepositoryWorktrees,
	type PastSession,
	askMachine,
	clippedLine,
} from "../sessionReading.js";
import type { Runtime } from "../../../runtime/runtime.js";
import type { ThreadSourceKind } from "./protocol/v2/ThreadSourceKind.js";
import type { ThreadListParams } from "./protocol/v2/ThreadListParams.js";
import { OperationDeadline } from "../../../terminal/command.js";
import { CancellationToken } from "../../../terminal/ports.js";
import { isWithin } from "../../../../model/pathWithin.js";
import { stripSlashes } from "../../../../model/pathNames.js";
import { Reader } from "./reader.js";
import { askAppServer } from "./askAppServer.js";
import { codexInitialize } from "./initialize.js";
import { decodeLine, threadListResponse } from "./decode.js";
import { SessionsUnreadable } from "../failures.js";
import { programWhy } from "../../../../model/programSaid.js";
import { worktreeNamedBy } from "../../../../model/worktrees.js";

/** A Codex rollout's end, as its last messages. Exported for its tests. */
export function codexPreview(text: string): readonly PreviewLine[] {
	const lines: PreviewLine[] = [];
	for (const record of tailRecords(text)) {
		if (record["type"] !== "event_msg") continue;
		const payload = record["payload"] as
			| { type?: unknown; message?: unknown }
			| undefined;
		if (typeof payload?.message !== "string") continue;
		if (payload.type === "user_message")
			lines.push({ role: "person", text: payload.message });
		if (payload.type === "agent_message")
			lines.push({ role: "agent", text: payload.message });
	}
	return lines.slice(-PREVIEWED).map(shortened);
}

/** Where Codex keeps its state: `CODEX_HOME`, the profile's before the machine's. */
export async function codexHome(
	runtime: Runtime,
	profile: SessionProfile,
): Promise<string> {
	return (
		profile.env.get("CODEX_HOME") ??
		(await runtime.environment())["CODEX_HOME"] ??
		`${await runtime.home()}/.codex`
	);
}

/**
 * The rollout Codex keeps of thread `$2` under its home `$1`: a file named
 * for it in one of the folders after them (`codexThreadFolders`), live or
 * archived. Each is one folder's listing, never a walk of the tree. Exit 0
 * with its path from there, 1 when there is none.
 */
const CODEX_ROLLOUT_SCRIPT = `cd "$1" 2>/dev/null || exit 1
id=$2
shift 2
for d in "$@"; do
	for f in $d/${codexRolloutOf('"$id"')}; do
		[ -f "$f" ] && { printf '%s\n' "$f"; exit 0; }
	done
done
exit 1
`;

/** The rollout Codex keeps of thread `session`, live or archived; undefined when there is none. */
export async function codexRollout(
	runtime: Runtime,
	profile: SessionProfile,
	session: SessionId,
): Promise<string | undefined> {
	const home = await codexHome(runtime, profile);
	const answer = await askMachine(
		runtime,
		`DevHub は Codex のスレッド ${session} を探せませんでした`,
	)({
		argv: machineScript(CODEX_ROLLOUT_SCRIPT, [
			home,
			session,
			...codexThreadFolders(session),
		]),
		deadline: OperationDeadline.in(15_000),
		cancel: new CancellationToken(),
		limits: {
			stdoutBytes: 16 * 1024,
			stderrBytes: 16 * 1024,
			overflow: { kind: "truncate" },
		},
	});
	if (answer.code === 0)
		return `${home}/${answer.stdout.toString("utf8").trim()}`;
	if (answer.code === 1) return undefined;
	throw new SessionsUnreadable(
		`DevHub は ${machinePrefix(runtime.names)}${home} で Codex のスレッド ${session} を探せませんでした: ${whyFailed(answer)}`,
	);
}

/** How many threads the listing of a repository's removed worktrees looks through. */
const LISTED_ACROSS = 200;

/** The file Codex records the sessions it imported from another agent in. */
const CODEX_IMPORT_LEDGER = "external_agent_session_imports.json";

/**
 * The threads Codex made by importing another agent's sessions — Claude
 * Code's, through its "import from another agent" migration.
 *
 * Nothing on the thread itself says so: an imported thread is written like
 * one app-server started (its `source` is `appServer`, its `threadSource`
 * none). The one record is the import ledger Codex keeps beside its state,
 * `$CODEX_HOME/external_agent_session_imports.json`, whose `records` each
 * name the `imported_thread_id` an imported session became (codex-rs
 * `external-agent-migration/src/sessions/ledger.rs`). Those are not
 * sessions anybody ran in Codex, and the same conversation is already in the
 * list as the Claude session it came from, so the listings leave them out.
 *
 * A ledger that is not there is none imported; one that cannot be read or
 * parsed is treated the same, because it is a filter on a list, not a reason
 * to refuse the list.
 */
export async function codexImportedThreads(
	runtime: Runtime,
	profile: SessionProfile,
): Promise<ReadonlySet<string>> {
	try {
		const text = await readText(
			runtime,
			`${await codexHome(runtime, profile)}/${CODEX_IMPORT_LEDGER}`,
			8 * 1024 * 1024,
		);
		return text === undefined ? new Set() : importedThreadIds(text);
	} catch {
		// Not a swallow: absent or unreadable both mean nothing to leave out.
		return new Set();
	}
}

/** The thread ids an import ledger's text names. Exported for its tests. */
export function importedThreadIds(text: string): ReadonlySet<string> {
	const ids = new Set<string>();
	const ledger: unknown = JSON.parse(text);
	const records =
		typeof ledger === "object" && ledger !== null
			? (ledger as Record<string, unknown>)["records"]
			: undefined;
	if (!Array.isArray(records)) return ids;
	for (const record of records as unknown[]) {
		const id =
			typeof record === "object" && record !== null
				? (record as Record<string, unknown>)["imported_thread_id"]
				: undefined;
		if (typeof id === "string" && id.length > 0) ids.add(id);
	}
	return ids;
}

export async function listCodexSessions(
	runtime: Runtime,
	profile: SessionProfile,
	asked: {
		readonly cwd: string;
		readonly scope: SessionScope;
		/** Only threads of these sources; absent, Codex's own default (the interactive ones). */
		readonly sourceKinds: readonly ThreadSourceKind[] | undefined;
		readonly limit?: number;
		/**
		 * The repository the directory is a checkout of: `here` then lists
		 * every checkout's threads, and looks through the newest threads of
		 * every directory for those of its worktrees that have been removed.
		 */
		readonly repository?: RepositoryWorktrees;
	},
): Promise<readonly PastSession[]> {
	const imported = await codexImportedThreads(runtime, profile);
	// Left out by the server where it can be, before its limit is applied —
	// it takes up to a hundred — and by this side always.
	const excluded =
		imported.size > 0 && imported.size <= 100
			? { excludedThreadIds: [...imported] }
			: {};
	const across = asked.scope === "here" && asked.repository !== undefined;
	const cwds = across
		? [
				...new Set([
					asked.cwd,
					...asked.repository!.worktrees.map((worktree) => worktree.path),
				]),
			]
		: asked.cwd;
	const list = (id: number, params: ThreadListParams) => ({
		id,
		method: "thread/list",
		params: {
			...params,
			sortKey: "updated_at",
			...excluded,
			...(asked.sourceKinds === undefined
				? {}
				: { sourceKinds: [...asked.sourceKinds] }),
		} satisfies ThreadListParams,
	});
	const requests = [
		{
			id: 1,
			method: "initialize",
			// A listing is made where DevHub's version is not known, and Codex
			// only puts it in its user agent.
			params: codexInitialize("0"),
		},
		{ method: "initialized" },
		list(2, {
			...(asked.scope === "here" ? { cwd: cwds } : {}),
			limit: asked.limit ?? SESSIONS_READ,
		}),
		...(across ? [list(3, { limit: LISTED_ACROSS })] : []),
	];
	const answer = await askAppServer(runtime, profile, {
		requests,
		answers: across ? [2, 3] : [2],
		what: "codex app-server がスレッドを一覧できませんでした",
		tooLong: "codex's thread list was longer than expected",
	});
	const stdout = answer.stdout.toString("utf8");
	const stderr = answer.stderr.toString("utf8");
	const listed = parseCodexListing(stdout, stderr);
	const merged = across
		? mergeListings(
				listed,
				// Only the threads under DevHub's worktree prefix: those of the
				// checkouts that are there were listed by directory already.
				parseCodexListing(stdout, stderr, 3).filter(
					(thread) =>
						thread.cwd !== undefined &&
						(worktreeNamedBy(asked.repository!.siblingPrefix, thread.cwd) !==
							undefined ||
							asked.repository!.removed.some((gone) =>
								isWithin(thread.cwd!, stripSlashes(gone.path)),
							)),
				),
			)
		: listed;
	return merged.filter((thread) => !imported.has(thread.id));
}

/** Two listings as one: each session once, newest first, as long as one listing. */
function mergeListings(
	first: readonly PastSession[],
	second: readonly PastSession[],
): readonly PastSession[] {
	const seen = new Set(first.map((session) => session.id));
	return [...first, ...second.filter((session) => !seen.has(session.id))]
		.sort(
			(a, b) =>
				(b.updatedAt ?? Number.NEGATIVE_INFINITY) -
				(a.updatedAt ?? Number.NEGATIVE_INFINITY),
		)
		.slice(0, SESSIONS_READ);
}

/** app-server's lines, as sessions. Exported for its tests. */
export function parseCodexListing(
	stdout: string,
	stderr: string,
	/** Which request's answer: the listing's own, or a second one asked beside it. */
	id = 2,
): readonly PastSession[] {
	const reader = new Reader(undefined);
	for (const line of stdout.split("\n")) {
		if (line.trim().length === 0) continue;
		const message = decodeLine(reader, line);
		if (message.kind === "error" && (message.id === 1 || message.id === id)) {
			throw new SessionsUnreadable(
				`codex がスレッドを一覧できませんでした: ${message.message} (${message.code})`,
			);
		}
		if (message.kind === "response" && message.id === id) {
			return threadListResponse(reader, message.result).map((thread) => ({
				id: thread.id,
				title: clippedLine(thread.name ?? thread.preview),
				updatedAt: thread.updatedAtMs,
				cwd: thread.cwd,
				branch: thread.branch,
				resumableHere: true,
			}));
		}
	}
	const said = programWhy(stderr);
	throw new SessionsUnreadable(
		`codex app-server がスレッドを一覧せずに終了しました${said ? `: ${said}` : "。"}`,
	);
}
