/**
 * A session of a CLI's in an answer, and how one is named.
 */

import { lineTo } from "../../../../model/cutText.js";
import type { WorkspaceId, AgentProfileId } from "../../../../model/ids.js";
import { joined } from "../../../../model/japaneseSpacing.js";
import type {
	SessionWorktree,
	PastSession,
} from "../../../../model/pastSession.js";
import { named } from "../../../../model/idNames.js";
import { agoWords } from "../../../../model/clockTime.js";
import type { TellWorkspace } from "../ports.js";
import { metaWords } from "./agent.js";
import type { WorkspacePlace } from "./workspace.js";
import { stripSlashes } from "../../../../model/pathNames.js";
import { Refusal } from "../../../../model/refusal.js";
import type { MachineFolder } from "../../../../model/machineId.js";

/** Where `session list` and `agent resume` look (`sessionsWhere`). */
export type SessionsWhere =
	| WorkspacePlace
	/** Every folder's, read from `base` (whose repository's worktrees are placed). */
	| (MachineFolder & {
			readonly kind: "all";
			readonly base: TellWorkspace;
	  });

export function rootOf(where: SessionsWhere): MachineFolder {
	const { root, machine } =
		where.kind === "workspace" ? where.workspace : where;
	return { root, machine };
}

/**
 * The folder a listed session is gone on with in: its worktree's, the
 * listed folder's when its CLI resumes it there, else the one it ran in.
 */
export function sessionFolder(
	where: SessionsWhere,
	session: PastSession,
): string | undefined {
	if (session.worktree !== undefined) return session.worktree.path;
	if (session.resumableHere) return rootOf(where).root;
	return session.cwd === undefined ? undefined : stripSlashes(session.cwd);
}

export interface SessionOfProfile {
	readonly profile: AgentProfileId;
	readonly session: PastSession;
}

export function matchSession(
	sessions: readonly SessionOfProfile[],
	id: string,
): SessionOfProfile | undefined {
	const matches = named(sessions, id, ({ session }) => session.id);
	if (new Set(matches.map(({ session }) => session.id)).size > 1)
		throw new Refusal(
			`${JSON.stringify(id)} で始まるセッションの id が複数あります: ${matches.map(({ session }) => session.id).join(", ")}。もっと長く指定してください。`,
		);
	return matches[0];
}

/**
 * `places` as a person reads them; `find`: the command that shows which
 * sessions there are.
 */
export function noSuchSession(
	id: string,
	places: readonly string[],
	find: string,
	orElse = "確かめてください",
): string {
	const where =
		places.length === 1
			? joined(places[0]!, "に")
			: places.map((place) => joined(place, "にも、")).join("");
	return `${where}以前のセッション ${JSON.stringify(id)} はありません。${find} で${orElse}。`;
}

export function sessionLine(
	{ profile, session }: SessionOfProfile,
	now: number,
	place: {
		/** The folder listed, which its own rows do not say; absent for --all. */
		readonly listedRoot: string | undefined;
		readonly folder: string | undefined;
		readonly open: WorkspaceId | undefined;
	},
): string {
	const worktree = session.worktree;
	const elsewhere =
		place.folder !== undefined && place.folder !== place.listedRoot;
	return [
		session.id,
		profile,
		session.updatedAt === undefined ? "-" : agoWords(now - session.updatedAt),
		JSON.stringify(lineTo(session.title, 80)),
		session.agentName === undefined ? undefined : `(${session.agentName})`,
		worktree !== undefined
			? `worktree ${worktree.path}${worktree.branch === undefined ? "" : ` (${worktree.branch})`}${worktree.present ? "" : "、なし: 再開で作り直します"}`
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

export function worktreeJson(worktree: SessionWorktree | undefined) {
	if (worktree === undefined) return null;
	const { path: root, ...rest } = worktree;
	return { root, ...rest };
}

export const sessionListOf = (workspace: string): string =>
	`devhub --tell session list --workspace ${workspace}`;
