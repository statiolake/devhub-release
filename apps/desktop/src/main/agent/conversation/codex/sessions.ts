import { briefly } from "../../../runtime/briefly.js";
import { newestFirst } from "../../../../model/pastSession.js";
import { asRecord } from "../../../../model/record.js";
import type { PastSession } from "../../../../model/pastSession.js";
import { SESSIONS_READ } from "../../../../model/verbCards.js";
import { machineScript } from "../../../runtime/machineScript.js";
import { codexRolloutOf, codexThreadFolders } from "./sessionFiles.js";
import type { SessionId } from "../../../../model/ids.js";
import { readText } from "../../../runtime/wholeText.js";
import {
	type SessionProfile,
	type SessionsAsked,
	askMachine,
	clippedLine,
	mustAnswer,
	type ProfileOnMachine,
	repositoryAsked,
} from "../sessionReading.js";
import type { Runtime } from "../../../runtime/runtime.js";
import type { ThreadSourceKind } from "./protocol/v2/ThreadSourceKind.js";
import type { ThreadListParams } from "./protocol/v2/ThreadListParams.js";
import { isWithin } from "../../../../model/pathWithin.js";
import { stripSlashes } from "../../../../model/pathNames.js";
import { Reader } from "./reader.js";
import { type AppServerAnswer, askAppServer, granted } from "./askAppServer.js";
import { threadListResponse } from "./decode.js";
import { SessionsUnreadable } from "../failures.js";
import { worktreeNamedBy } from "../../../../model/worktrees.js";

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
 * `$1`: Codex's home; `$2`: the thread; the rest: the folders to look in
 * (`codexThreadFolders`), each one folder's listing, never a walk of the tree.
 * Exit 0 with its path from there, 1 when there is none.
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

export async function codexRollout(
	at: ProfileOnMachine,
	sessionId: SessionId,
): Promise<string | undefined> {
	const { runtime } = at;
	const home = await codexHome(runtime, at.profile);
	const what = `DevHub は ${home} で Codex のスレッド ${sessionId} を探せませんでした`;
	const answer = await askMachine(
		runtime,
		what,
	)({
		argv: machineScript(CODEX_ROLLOUT_SCRIPT, [
			home,
			sessionId,
			...codexThreadFolders(sessionId),
		]),
		...briefly(15_000),
	});
	if (answer.code === 1) return undefined;
	mustAnswer(runtime, what, answer);
	return `${home}/${answer.stdout.toString("utf8").trim()}`;
}

/** How many threads the listing of a repository's removed worktrees looks through. */
const LISTED_ACROSS = 200;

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
 */
export async function codexImportedThreads(
	at: ProfileOnMachine,
): Promise<ReadonlySet<string>> {
	try {
		const text = await readText(
			at.runtime,
			`${await codexHome(at.runtime, at.profile)}/${CODEX_IMPORT_LEDGER}`,
			8 * 1024 * 1024,
		);
		return text === undefined ? new Set() : importedThreadIds(text);
	} catch {
		// Not a swallow: this is a filter on a list, not a reason to refuse the list.
		return new Set();
	}
}

export function importedThreadIds(text: string): ReadonlySet<string> {
	const ids = new Set<string>();
	const records = asRecord(JSON.parse(text))?.["records"];
	if (!Array.isArray(records)) return ids;
	for (const record of records as unknown[]) {
		const id = asRecord(record)?.["imported_thread_id"];
		if (typeof id === "string" && id.length > 0) ids.add(id);
	}
	return ids;
}

/**
 * A repository's removed worktrees are looked for among the newest threads of
 * every directory.
 */
export async function listCodexSessions(
	at: ProfileOnMachine,
	asked: SessionsAsked & {
		/** Only threads of these sources; absent, Codex's own default (the interactive ones). */
		readonly sourceKinds: readonly ThreadSourceKind[] | undefined;
		readonly limit?: number;
	},
): Promise<readonly PastSession[]> {
	const imported = await codexImportedThreads(at);
	// Left out by the server where it can be, before its limit is applied —
	// it takes up to a hundred — and by this side always.
	const excluded =
		imported.size > 0 && imported.size <= 100
			? { excludedThreadIds: [...imported] }
			: {};
	const across = repositoryAsked(asked);
	const cwds =
		across !== undefined
			? [
					...new Set([
						asked.cwd,
						...across.worktrees.map((worktree) => worktree.path),
					]),
				]
			: asked.cwd;
	const list = (params: ThreadListParams) => ({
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
	const [here, everywhere] = await askAppServer(at, {
		questions: [
			list({
				...(asked.scope === "here" ? { cwd: cwds } : {}),
				limit: asked.limit ?? SESSIONS_READ,
			}),
			...(across ? [list({ limit: LISTED_ACROSS })] : []),
		],
		what: "codex app-server がスレッドを一覧できませんでした",
		failure: SessionsUnreadable,
		tooLong: "codex's thread list was longer than expected",
	});
	const listed = listedThreads(here!);
	const merged =
		everywhere !== undefined
			? mergeListings(
					listed,
					// Only the threads under DevHub's worktree prefix: those of the
					// checkouts that are there were listed by directory already.
					listedThreads(everywhere).filter(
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
		.sort(newestFirst)
		.slice(0, SESSIONS_READ);
}

const listedThreads = (answer: AppServerAnswer): readonly PastSession[] =>
	threadListResponse(new Reader(undefined), granted(answer)).map((thread) => ({
		id: thread.id,
		title: clippedLine(thread.name ?? thread.preview),
		updatedAt: thread.updatedAtMs,
		cwd: thread.cwd,
		branch: thread.branch,
		resumableHere: true,
	}));
