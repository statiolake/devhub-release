/**
 * The earlier sessions of an Agent's CLI: listed, previewed, and asked for by
 * id, one question for the three CLIs that keep them, read on the machine the
 * Workspace is on. How each CLI's own are read is beside it
 * (`claude/sessions.ts`, `codex/sessions.ts`, `opencode/sessions.ts`); how a
 * launch is told to go on with one is `sessionArgs.ts`.
 */

import type { AgentId, SessionId } from "../../../model/ids.js";
import { SESSIONS_READ } from "../../../model/verbCards.js";
import { machineScript, whyFailed } from "../../runtime/machineScript.js";
import { claudeSessionFile } from "./claude/sessionFiles.js";
import {
	type RepositoryWorktrees,
	type SessionProfile,
	type SessionScope,
	type PastSession,
	resumableKind,
	type ResumableKind,
	type PreviewLine,
	PREVIEWED,
	shortened,
	askMachine,
} from "./sessionReading.js";
import type { Runtime } from "../../runtime/runtime.js";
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
import { worktreeNamedBy } from "../../../model/worktrees.js";

/**
 * What a listing knows beyond the CLI's own store: the repository the
 * Workspace is a checkout of, the names people gave the Agents, and their
 * metadata.
 */
export interface ListingContext {
	readonly repository?: RepositoryWorktrees;
	/** What the Agent on this CLI's `session` is called, or was named by a person. */
	readonly nameOf?: (session: SessionId) => string | undefined;
	/** Its metadata and the Agent running it now, if either is known. */
	readonly metaOf?: (session: SessionId) =>
		| {
				readonly meta?: Readonly<Record<string, string>>;
				readonly managed?: boolean;
				readonly model?: string;
				readonly liveAgentId?: AgentId;
		  }
		| undefined;
}

/**
 * The sessions of `profile`'s CLI on `runtime`, newest first: those that ran
 * in the directory `root`, or (`everywhere`) in any directory, each saying
 * whether an Agent in `root` can go on with it.
 */
export async function listPastSessions(
	runtime: Runtime,
	profile: SessionProfile,
	root: string,
	scope: SessionScope = "here",
	context: ListingContext = {},
): Promise<readonly PastSession[]> {
	const kind = resumableKind(profile.kind);
	const cwd = await runtime.realpath(root);
	const repository = context.repository;
	const listed =
		kind === "claude"
			? await listClaudeSessions(runtime, profile, cwd, scope, repository)
			: kind === "opencode"
				? opencodePastSessions(
						await listOpencode(runtime, profile, cwd),
						cwd,
						repository?.worktrees.map((worktree) => worktree.path) ?? [],
						SESSIONS_READ,
					)
				: await listCodexSessions(runtime, profile, {
						cwd,
						scope,
						sourceKinds: undefined,
						repository,
					});
	const placed =
		repository === undefined
			? listed
			: placeSessions(kind, listed, cwd, repository, scope);
	const { nameOf, metaOf } = context;
	if (nameOf === undefined && metaOf === undefined) return placed;
	return placed.map((session) => {
		const agentName = nameOf?.(session.id);
		const known = metaOf?.(session.id);
		return {
			...session,
			...(agentName === undefined ? {} : { agentName }),
			...(known?.meta === undefined || Object.keys(known.meta).length === 0
				? {}
				: { meta: known.meta }),
			...(known?.managed === true ? { managed: true as const } : {}),
			...(known?.model === undefined ? {} : { model: known.model }),
			...(known?.liveAgentId === undefined
				? {}
				: { liveAgentId: known.liveAgentId }),
		};
	});
}

/**
 * Sessions of a repository's checkouts, each said to be the Workspace's own
 * or another worktree's. Exported for its tests.
 *
 * Which checkout a session ran in is the deepest worktree its directory is
 * in, so a worktree nested inside the repository's folder is its own. One in
 * none of them that ran under DevHub's worktree prefix ran in a worktree that
 * has since been removed: the folder under the prefix it ran in is that
 * worktree's. For Claude, a session kept under the Workspace's own directory
 * is the Workspace's whatever its lines say, since that is where Claude finds
 * it. Listing `here`, a session of none of the repository's checkouts is not
 * offered; listing `everywhere`, it is, as it was.
 */
export function placeSessions(
	kind: ResumableKind,
	sessions: readonly PastSession[],
	root: string,
	repository: RepositoryWorktrees,
	scope: SessionScope,
): readonly PastSession[] {
	const placed: PastSession[] = [];
	for (const session of sessions) {
		const cwd = session.cwd;
		const owner =
			cwd === undefined
				? undefined
				: repository.worktrees
						.filter((worktree) => isWithin(cwd, stripSlashes(worktree.path)))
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
			const branch = owner.branch ?? session.branch;
			placed.push({
				...session,
				resumableHere: false,
				worktree: {
					root: owner.path,
					...(branch === undefined ? {} : { branch }),
					present: true,
				},
			});
			continue;
		}
		// A worktree DevHub removed: the folder and the branch it was on are
		// DevHub's own record, over what the CLI last wrote.
		const gone =
			cwd === undefined
				? undefined
				: repository.removed.find((one) =>
						isWithin(cwd, stripSlashes(one.path)),
					);
		if (gone !== undefined) {
			const branch = gone.branch ?? session.branch;
			placed.push({
				...session,
				resumableHere: false,
				worktree: {
					root: gone.path,
					...(branch === undefined ? {} : { branch }),
					present: false,
				},
			});
			continue;
		}
		const named =
			cwd === undefined
				? undefined
				: worktreeNamedBy(repository.siblingPrefix, cwd);
		if (named !== undefined) {
			placed.push({
				...session,
				resumableHere: false,
				worktree: {
					root: named,
					...(session.branch === undefined ? {} : { branch: session.branch }),
					present: false,
				},
			});
			continue;
		}
		if (scope === "everywhere") placed.push(session);
	}
	return placed;
}

/**
 * The last few messages of session `id` — the person's words and the
 * Agent's answers, not tools — read on demand from the end of its file, so a
 * preview costs the same whatever the session's length. `cwd` is the
 * directory the listing said it ran in (Claude keeps a session under it).
 */
export async function previewPastSession(
	runtime: Runtime,
	profile: SessionProfile,
	id: SessionId,
	cwd: string,
): Promise<readonly PreviewLine[]> {
	const kind = resumableKind(profile.kind);
	if (kind === "opencode") {
		return opencodePreview(
			await opencodeCommand(
				runtime,
				profile,
				cwd,
				["export", id],
				`DevHub は OpenCode のセッション ${id} を書き出せませんでした`,
			),
			PREVIEWED,
		).map(shortened);
	}
	const file =
		kind === "claude"
			? claudeSessionFile(
					await claudeSessionProject(runtime, profile, cwd, id),
					id,
				)
			: await codexRollout(runtime, profile, id);
	if (file === undefined)
		throw new SessionsUnreadable(
			`${joined("DevHub は", machinePrefix(runtime.names), "セッション")} ${id} の末尾を読めませんでした: Codex のスレッド ${id} のファイルがありません。`,
		);
	const answer = await askMachine(
		runtime,
		`DevHub はセッション ${id} の末尾を読めませんでした`,
	)({
		argv: machineScript(TAIL_SCRIPT, [file]),
		deadline: OperationDeadline.in(10_000),
		cancel: new CancellationToken(),
		limits: {
			stdoutBytes: PREVIEW_BYTES + 1024,
			stderrBytes: 16 * 1024,
			overflow: {
				kind: "fail",
				failure: () =>
					new Error(`the end of session ${id} was longer than read`),
			},
		},
	});
	if (answer.code !== 0) {
		throw new SessionsUnreadable(
			`${joined("DevHub は", machinePrefix(runtime.names), "セッション")} ${id} の末尾を読めませんでした: ${whyFailed(answer)}`,
		);
	}
	const text = answer.stdout.toString("utf8");
	return kind === "claude" ? claudePreview(text) : codexPreview(text);
}

/**
 * The past of `session`, which ran in `folder`, as `devhub_history` lines: for a
 * CLI that prints nothing of it as it goes on with the session (Claude). None for
 * one that hands its past over itself.
 */
export async function sessionHistory(
	runtime: Runtime,
	profile: SessionProfile,
	folder: string,
	session: SessionId,
): Promise<readonly string[]> {
	return profile.kind === "claude"
		? claudeHistory(runtime, profile, folder, session)
		: [];
}

/** How much of a session's end a preview reads. */
const PREVIEW_BYTES = 256 * 1024;

/** The last `PREVIEW_BYTES` of the file `$1`, whole lines only. */
const TAIL_SCRIPT = `[ -f "$1" ] || { echo "there is no $1" >&2; exit 66; }
tail -c ${PREVIEW_BYTES} -- "$1"
`;

/**
 * Whether `profile`'s CLI still keeps `session`, which ran in `folder`:
 * asked by its id, of the CLI's own store, never by looking for it in a
 * listing — a listing offers the newest few (`SESSIONS_READ`), so a session
 * older than those is still there for the CLI to go on with.
 *
 *
 * - Claude: its file under `folder`'s project directory
 *   (`claudeSessionPresent`; a folder that is gone keeps its path's).
 * - Codex: a rollout named for the thread, in the day's folder under its
 *   home's `sessions` its id names, or in `archived_sessions`
 *   (`codexThreadFolders`).
 * - OpenCode: `opencode session list` in `folder` names it; a folder that is
 *   gone has no project to ask, and the launch says what OpenCode answers.
 */
export async function sessionPresent(
	runtime: Runtime,
	profile: SessionProfile,
	folder: string,
	session: SessionId,
): Promise<boolean> {
	const kind = resumableKind(profile.kind);
	if (kind === "claude")
		return claudeSessionPresent(runtime, profile, folder, session);
	if (kind === "opencode") {
		if ((await runtime.stat(folder)) !== "directory") return true;
		const cwd = await runtime.realpath(folder);
		return (await listOpencode(runtime, profile, cwd)).some(
			(one) => one.id === session,
		);
	}
	return (await codexRollout(runtime, profile, session)) !== undefined;
}
