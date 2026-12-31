/**
 * The earlier sessions of an Agent's CLI: listed, previewed, and asked for by
 * id, one question for the three CLIs that keep them.
 */

import { keptOf } from "../../../model/pastSession.js";
import type {
	PastSession,
	SessionScope,
	PreviewLine,
	KnownSession,
} from "../../../model/pastSession.js";
import { type SessionNameKind } from "../../../model/agentProfile.js";
import type { SessionId } from "../../../model/ids.js";
import { SESSIONS_READ } from "../../../model/verbCards.js";
import { machineScript, whyFailed } from "../../runtime/machineScript.js";
import { claudeSessionFile } from "./claude/sessionFiles.js";
import {
	type RepositoryWorktrees,
	type SessionsAsked,
	resumableKind,
	askMachine,
	type ProfileOnMachine,
} from "./sessionReading.js";
import {
	listClaudeSessions,
	claudeSessionProject,
	claudePreview,
	claudeSessionPresent,
} from "./claude/sessions.js";
import { claudeHistory } from "./claude/history.js";
import {
	opencodePastSessions,
	listOpencode,
	opencodePreview,
	opencodeCommand,
} from "./opencode/sessions.js";
import { listCodexSessions, codexRollout } from "./codex/sessions.js";
import { codexPreview } from "./codex/rollout.js";
import { isWithin } from "../../../model/pathWithin.js";
import { stripSlashes } from "../../../model/pathNames.js";
import { OperationDeadline } from "../../terminal/command.js";
import { CancellationToken } from "../../terminal/ports.js";
import { SessionsUnreadable } from "./failures.js";
import { machinePrefix } from "../../../model/machineName.js";
import { joined } from "../../../model/japaneseSpacing.js";
import {
	worktreeNamedBy,
	type WorktreeOnBranch,
} from "../../../model/worktrees.js";
import { STDERR_KEPT } from "../../../model/programSaid.js";
import { succeeded } from "../../../model/endedWords.js";

/** What a listing knows beyond the CLI's own store. */
export interface ListingContext {
	readonly repository?: RepositoryWorktrees;
	readonly known?: (sessionId: SessionId) => KnownSession | undefined;
}

/**
 * Newest first: those that ran in the directory `root`, or (`everywhere`) in
 * any directory.
 */
export async function listPastSessions(
	at: ProfileOnMachine,
	root: string,
	scope: SessionScope = "here",
	context: ListingContext = {},
): Promise<readonly PastSession[]> {
	const kind = resumableKind(at.profile.kind);
	const cwd = await at.runtime.realpath(root);
	const { repository } = context;
	const asked: SessionsAsked = { cwd, scope, repository };
	const listed =
		kind === "claude"
			? await listClaudeSessions(at, asked)
			: kind === "opencode"
				? opencodePastSessions(
						await listOpencode(at, cwd),
						cwd,
						repository?.worktrees.map((worktree) => worktree.path) ?? [],
						SESSIONS_READ,
					)
				: await listCodexSessions(at, {
						...asked,
						sourceKinds: undefined,
					});
	const placed = placeSessions(kind, listed, asked);
	if (context.known === undefined) return placed;
	return placed.map((session) => {
		const known = context.known?.(session.id);
		return {
			...session,
			...(known?.name === undefined ? {} : { agentName: known.name }),
			...keptOf(known),
			...(known?.model === undefined ? {} : { model: known.model }),
			...(known?.liveAgentId === undefined
				? {}
				: { liveAgentId: known.liveAgentId }),
		};
	});
}

/**
 * Sessions of a repository's checkouts, each said to be the Workspace's own or
 * another worktree's.
 *
 * Which checkout a session ran in is the deepest worktree its directory is in,
 * so a worktree nested inside the repository's folder is its own. For Claude, a
 * session kept under the Workspace's own directory is the Workspace's whatever
 * its lines say, since that is where Claude finds it.
 */
export function placeSessions(
	kind: SessionNameKind,
	sessions: readonly PastSession[],
	{ cwd: root, scope, repository }: SessionsAsked,
): readonly PastSession[] {
	if (repository === undefined) return sessions;
	const placed: PastSession[] = [];
	for (const session of sessions) {
		const cwd = session.cwd;
		const ranIn = ({ path }: { readonly path: string }): boolean =>
			cwd !== undefined && isWithin(cwd, stripSlashes(path));
		const owner = repository.worktrees
			.filter(ranIn)
			.reduce<
				RepositoryWorktrees["worktrees"][number] | undefined
			>((deepest, worktree) => (deepest === undefined || worktree.path.length > deepest.path.length ? worktree : deepest), undefined);
		const here =
			kind === "claude"
				? session.resumableHere
				: owner !== undefined
					? owner.path === root
					: cwd !== undefined && isWithin(cwd, root);
		if (here) {
			placed.push({ ...session, resumableHere: true });
			continue;
		}
		if (owner !== undefined) {
			placed.push(ofWorktree(session, owner, true));
			continue;
		}
		// The folder and the branch it was on are DevHub's own record, over what the
		// CLI last wrote.
		const gone = repository.removed.find(ranIn);
		if (gone !== undefined) {
			placed.push(ofWorktree(session, gone, false));
			continue;
		}
		const named =
			cwd === undefined
				? undefined
				: worktreeNamedBy(repository.siblingPrefix, cwd);
		if (named !== undefined) {
			placed.push(ofWorktree(session, { path: named }, false));
			continue;
		}
		if (scope === "everywhere") placed.push(session);
	}
	return placed;
}

/**
 * The last few messages of session `id`, read on demand from the end of its
 * file, so a preview costs the same whatever the session's length. `cwd` is the
 * directory the listing said it ran in.
 */
export async function previewPastSession(
	at: ProfileOnMachine,
	id: SessionId,
	cwd: string,
): Promise<readonly PreviewLine[]> {
	const kind = resumableKind(at.profile.kind);
	if (kind === "opencode") {
		return opencodePreview(
			await opencodeCommand(
				at,
				cwd,
				["export", id],
				`DevHub は OpenCode のセッション ${id} を書き出せませんでした`,
			),
		);
	}
	const file =
		kind === "claude"
			? claudeSessionFile(await claudeSessionProject(at, cwd, id), id)
			: await codexRollout(at, id);
	const unread = (why: string) =>
		new SessionsUnreadable(
			`${joined("DevHub は", machinePrefix(at.runtime.names), "セッション")} ${id} の末尾を読めませんでした: ${why}`,
		);
	if (file === undefined)
		throw unread(`Codex のスレッド ${id} のファイルがありません。`);
	const answer = await askMachine(
		at.runtime,
		`DevHub はセッション ${id} の末尾を読めませんでした`,
	)({
		argv: machineScript(TAIL_SCRIPT, [file]),
		deadline: OperationDeadline.in(10_000),
		cancel: new CancellationToken(),
		limits: {
			stdoutBytes: PREVIEW_BYTES + 1024,
			stderrBytes: STDERR_KEPT,
			overflow: {
				kind: "fail",
				failure: () =>
					new Error(`the end of session ${id} was longer than read`),
			},
		},
	});
	if (!succeeded(answer)) throw unread(whyFailed(answer));
	const text = answer.stdout.toString("utf8");
	return kind === "claude" ? claudePreview(text) : codexPreview(text);
}

/**
 * As `devhub_history` lines: for a CLI that prints nothing of its past as it
 * goes on with a session (Claude). None for one that hands its past over
 * itself.
 */
export async function sessionHistory(
	at: ProfileOnMachine,
	folder: string,
	sessionId: SessionId,
): Promise<readonly string[]> {
	return at.profile.kind === "claude"
		? claudeHistory(at, folder, sessionId)
		: [];
}

const PREVIEW_BYTES = 256 * 1024;

/** Whole lines only. */
const TAIL_SCRIPT = `[ -f "$1" ] || { echo "there is no $1" >&2; exit 66; }
tail -c ${PREVIEW_BYTES} -- "$1"
`;

/**
 * Asked by its id, of the CLI's own store, never by looking for it in a
 * listing: that offers the newest few (`SESSIONS_READ`), and an older session
 * is still there for the CLI to go on with.
 *
 * OpenCode in a folder that is gone has no project to ask, and the launch says
 * what OpenCode answers.
 */
export async function sessionPresent(
	at: ProfileOnMachine,
	folder: string,
	sessionId: SessionId,
): Promise<boolean> {
	const kind = resumableKind(at.profile.kind);
	if (kind === "claude") return claudeSessionPresent(at, folder, sessionId);
	if (kind === "opencode") {
		if ((await at.runtime.stat(folder)) !== "directory") return true;
		const cwd = await at.runtime.realpath(folder);
		return (await listOpencode(at, cwd)).some((one) => one.id === sessionId);
	}
	return (await codexRollout(at, sessionId)) !== undefined;
}

/** On the branch `of` is known to have, else the one the CLI last wrote. */
export function ofWorktree(
	session: PastSession,
	of: WorktreeOnBranch,
	present: boolean,
): PastSession {
	const branch = of.branch ?? session.branch;
	return {
		...session,
		resumableHere: false,
		worktree: {
			path: of.path,
			...(branch === undefined ? {} : { branch }),
			present,
		},
	};
}
