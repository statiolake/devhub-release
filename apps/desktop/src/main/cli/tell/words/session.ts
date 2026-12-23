/**
 * A session of a CLI's in an answer, and how one is named.
 */

import { agoWords } from "../../../../model/clockTime.js";
import type { TellWorkspace } from "../ports.js";
import { type PastSession } from "../../../agent/conversation/sessionReading.js";
import { metaWords } from "./agent.js";
import { clip } from "./conversation.js";
import type { WorkspacePlace } from "./workspace.js";
import { stripSlashes } from "../../../../model/pathNames.js";
import { Refusal } from "../../../../model/refusal.js";
import type { MachineId } from "../../../../model/machineId.js";

/** Where `session list` and `agent resume` look (`verbs/session.ts`, `sessionsWhere`). */
export type SessionsWhere =
	| WorkspacePlace
	/** Every folder's, read from `base` (whose repository's worktrees are placed). */
	| {
			readonly kind: "all";
			readonly root: string;
			readonly machine: MachineId;
			readonly base: TellWorkspace;
	  };

/**
 * The folder a listed session is gone on with in: its worktree's, the
 * listed folder's when its CLI resumes it there, else the one it ran in.
 */
export function sessionFolder(
	where: SessionsWhere,
	session: PastSession,
): string | undefined {
	if (session.worktree !== undefined) return session.worktree.root;
	if (session.resumableHere)
		return where.kind === "workspace" ? where.workspace.root : where.root;
	return session.cwd === undefined ? undefined : stripSlashes(session.cwd);
}

/** The one session `id` (or a unique prefix of one) names; undefined for none. */
export function matchSession(
	sessions: readonly {
		readonly profile: string;
		readonly session: PastSession;
	}[],
	id: string,
): { readonly profile: string; readonly session: PastSession } | undefined {
	const exact = sessions.filter(({ session }) => session.id === id);
	const matches =
		exact.length > 0
			? exact
			: sessions.filter(
					({ session }) => id.length >= 4 && session.id.startsWith(id),
				);
	if (new Set(matches.map(({ session }) => session.id)).size > 1)
		throw new Refusal(
			`${JSON.stringify(id)} で始まるセッションの id が複数あります: ${matches.map(({ session }) => session.id).join(", ")}。もっと長く指定してください。`,
		);
	return matches[0];
}

/** A session's name in a line: its title, or the agent's name it ran under. */
export function sessionTitle(session: PastSession): string {
	return session.title.length > 0 ? session.title : (session.agentName ?? "");
}

export function sessionLine(
	profile: string,
	session: PastSession,
	now: number,
	place: {
		/** The folder listed (absent for --all): rows there say nothing more. */
		readonly listedRoot: string | undefined;
		readonly folder: string | undefined;
		/** The open workspace that has `folder`, if one does. */
		readonly open: string | undefined;
	},
): string {
	const worktree = session.worktree;
	const elsewhere =
		place.folder !== undefined && place.folder !== place.listedRoot;
	return [
		session.id,
		profile,
		session.updatedAt === undefined ? "-" : agoWords(now - session.updatedAt),
		JSON.stringify(clip(session.title).slice(0, 80)),
		session.agentName === undefined ? undefined : `(${session.agentName})`,
		worktree !== undefined
			? `worktree ${worktree.root}${worktree.branch === undefined ? "" : ` (${worktree.branch})`}${worktree.present ? "" : "、なし: 再開で作り直します"}`
			: session.branch === undefined
				? undefined
				: `branch ${session.branch}`,
		place.folder === undefined
			? "フォルダ不明: --workspace <path> を付けて再開してください"
			: elsewhere && worktree === undefined
				? `in ${place.folder}`
				: undefined,
		!elsewhere || worktree?.present === false
			? undefined
			: place.open === undefined
				? "not open"
				: `open as ${place.open}`,
		session.liveAgentId === undefined
			? undefined
			: `エージェント ${session.liveAgentId} で動作中`,
		session.managed === true ? "managed" : undefined,
		metaWords(session.meta ?? {}),
	]
		.filter((part) => part !== undefined)
		.join("  ");
}
