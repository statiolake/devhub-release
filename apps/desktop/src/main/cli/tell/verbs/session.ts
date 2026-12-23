/**
 * `session`: the past sessions a Workspace's folder has, and their metadata.
 * One of them running again is `agent resume` (`agentResume.ts`).
 */

import { namesOfMachine } from "../../../../model/machineId.js";
import { machineCalled } from "../../../../model/machineName.js";
import { failureText } from "../../../../model/failure.js";
import type {
	TellPorts,
	TellClock,
	TellWorkspace,
	TellAnswer,
} from "../ports.js";
import { type PastSession } from "../../../agent/conversation/sessionReading.js";
import { type VerbTable, TellCall } from "../call.js";
import {
	type SessionsWhere,
	sessionFolder,
	sessionLine,
	matchSession,
} from "../words/session.js";
import { isFollowedKind } from "../../../../model/agentProfile.js";
import { Refusal } from "../../../../model/refusal.js";
import type { TellCommand } from "../command.js";
import { iso } from "../words/time.js";
import { checkGivenMeta } from "../words/agent.js";

type Ports = Pick<
	TellPorts,
	| "folders"
	| "pastSessions"
	| "pastSessionsIn"
	| "profiles"
	| "setSessionMeta"
	| "workspaces"
>;

export function sessionVerbs(
	ports: Ports,
	clock: TellClock,
): VerbTable<"session-list" | "session-meta"> {
	return {
		"session-list": (command, call) => sessions(ports, clock, call, command),
		"session-meta": (command, call) => sessionMeta(ports, call, command),
	};
}

/**
 * The agent picker's earlier sessions where `where` says: every resumable
 * profile's (or `profileId`'s), newest first, one row per session of a
 * CLI. A profile whose listing failed is said, as the picker says it.
 */
export async function pastSessions(
	ports: Ports,
	call: TellCall,
	where: TellWorkspace | SessionsWhere,
	profileId: string | undefined,
): Promise<{
	readonly sessions: readonly {
		readonly profile: string;
		readonly session: PastSession;
	}[];
	readonly failures: readonly {
		readonly profile: string;
		readonly reason: string;
	}[];
}> {
	const place: SessionsWhere =
		"kind" in where ? where : { kind: "workspace", workspace: where };
	const profiles = ports
		.profiles()
		.filter((profile) => profileId === undefined || profile.id === profileId);
	if (profileId !== undefined) call.profile(profileId);
	const resumable = profiles.filter((profile) => isFollowedKind(profile.kind));
	if (resumable.length === 0)
		throw new Refusal(
			profileId === undefined
				? "DevHub がセッションを再開できる Claude や Codex のプロファイルがありません。"
				: `プロファイル '${profileId}' は ${profiles[0]?.kind ?? "?"} CLI で、DevHub はそのセッションを再開できません。`,
		);
	const listed = await Promise.allSettled(
		resumable.map((profile) =>
			place.kind === "workspace"
				? ports.pastSessions(place.workspace.id, profile.id)
				: ports.pastSessionsIn(
						place.root,
						place.machine,
						profile.id,
						place.kind === "all" ? "everywhere" : "here",
					),
		),
	);
	const offered = new Set<string>();
	const sessions: { profile: string; session: PastSession }[] = [];
	const failures: { profile: string; reason: string }[] = [];
	listed.forEach((result, index) => {
		const profile = resumable[index]!;
		if (result.status === "rejected") {
			failures.push({
				profile: profile.id,
				reason: failureText(result.reason),
			});
			return;
		}
		for (const session of result.value) {
			const same = `${profile.kind}\u0000${session.id}`;
			if (offered.has(same)) continue;
			offered.add(same);
			sessions.push({ profile: profile.id, session });
		}
	});
	if (sessions.length === 0 && failures.length > 0)
		throw new Refusal(
			failures.map((one) => `${one.profile}: ${one.reason}`).join("; "),
		);
	// Newest first across profiles; stable, so a CLI's own order stays.
	sessions.sort(
		(a, b) =>
			(b.session.updatedAt ?? Number.NEGATIVE_INFINITY) -
				(a.session.updatedAt ?? Number.NEGATIVE_INFINITY) || 0,
	);
	return { sessions, failures };
}

/**
 * Where `session list` / `agent resume` look: `--workspace W` (a Workspace as
 * every `--workspace` names one; else, spelled as an absolute path, a
 * folder that is not open)
 * (an open workspace's when one has it open), `--all`, or the caller's
 * own workspace — never a setting.
 */
export async function sessionsWhere(
	ports: Ports,
	call: TellCall,
	asked: {
		readonly workspace?: string;
		readonly all?: true;
	},
): Promise<SessionsWhere> {
	if (asked.all === true) {
		const machine = call.callerMachine();
		const all = ports
			.workspaces()
			.filter((workspace) => workspace.machine === machine);
		// The listing is read from somewhere: the caller's own workspace
		// (whose repository's worktrees it then places), else Scratch.
		const base =
			all.find(
				(workspace) =>
					workspace.id === (call.caller?.workspaceId ?? "") &&
					!workspace.scratch,
			) ??
			all.find((workspace) => workspace.scratch) ??
			all[0];
		if (base === undefined)
			throw new Refusal(
				`${machineCalled(namesOfMachine(machine), "に、")}セッションを一覧するワークスペースが開いていません。1 つ開くか、--workspace <path> を付けてください。`,
			);
		return { kind: "all", root: base.root, machine, base };
	}
	return call.place(call.workspaceOrCallers(asked.workspace));
}

async function sessions(
	ports: Ports,
	clock: TellClock,
	call: TellCall,
	command: Extract<TellCommand, { verb: "session-list" }>,
): Promise<TellAnswer> {
	const where = await sessionsWhere(ports, call, command);
	const listed = await pastSessions(ports, call, where, command.profile);
	const failures = listed.failures;
	const meta = command.meta ?? [];
	const sessions = listed.sessions.filter(({ session }) =>
		meta.every((pair) => session.meta?.[pair.key] === pair.value),
	);
	const shown = sessions.slice(0, command.limit);
	const now = clock.now();
	const listedRoot =
		where.kind === "workspace"
			? where.workspace.root
			: where.kind === "folder"
				? where.root
				: undefined;
	const machine =
		where.kind === "workspace" ? where.workspace.machine : where.machine;
	const rows = shown.map(({ profile, session }) => {
		const folder = sessionFolder(where, session);
		const open =
			folder === undefined ? undefined : ports.folders.openAt(folder, machine);
		return { profile, session, folder, open };
	});
	const named =
		where.kind === "all"
			? machineCalled(namesOfMachine(machine), "のどのフォルダ")
			: `${listedRoot ?? ""}${where.kind === "folder" ? " (開いていない)" : ""}`;
	return {
		message: [
			...(shown.length === 0
				? [
						meta.length > 0
							? `${named} に ${meta.map((pair) => `${pair.key}=${pair.value}`).join(" ")} を持つ以前のセッションはありません。`
							: `${named} に以前のセッションはありません。`,
					]
				: rows.map((row) =>
						sessionLine(row.profile, row.session, now, {
							listedRoot,
							folder: row.folder,
							open: row.open?.id,
						}),
					)),
			...failures.map(
				(one) =>
					`(${one.profile} のセッションを読めませんでした: ${one.reason})`,
			),
			...(sessions.length > shown.length
				? [`(ほかに ${String(sessions.length - shown.length)} 件: --limit)`]
				: []),
		].join("\n"),
		data: {
			scope: where.kind,
			workspaceId: where.kind === "workspace" ? where.workspace.id : null,
			folder: listedRoot ?? null,
			machine,
			sessions: rows.map(({ profile, session, folder, open }) => ({
				id: session.id,
				profile,
				title: session.title,
				agentName: session.agentName ?? null,
				meta: session.meta ?? {},
				managed: session.managed === true,
				liveAgentId: session.liveAgentId ?? null,
				updatedAt: iso(session.updatedAt),
				cwd: session.cwd ?? null,
				folder: folder ?? null,
				openWorkspaceId: open?.id ?? null,
				branch: session.worktree?.branch ?? session.branch ?? null,
				worktree: session.worktree ?? null,
				resumable: folder !== undefined,
			})),
			more: sessions.length - shown.length,
			failures,
		},
	};
}

/** `session meta`: a session's pairs, kept past its agent; set or unset one. */
async function sessionMeta(
	ports: Ports,
	call: TellCall,
	command: Extract<TellCommand, { verb: "session-meta" }>,
): Promise<TellAnswer> {
	const workspace = call.workspace(call.workspaceOrCallers(command.workspace));
	const { profile, session } = await findSession(
		ports,
		call,
		workspace,
		command.session,
		command.profile,
	);
	if (command.op === "set") checkGivenMeta(command.key, command.value);
	if (command.op !== "list" && session.liveAgentId !== undefined)
		throw new Refusal(
			`セッション ${session.id} はいま動いているエージェント ${session.liveAgentId} のものです。agent meta ${session.liveAgentId} を使ってください。`,
		);
	const meta =
		command.op === "list" || command.key === undefined
			? (session.meta ?? {})
			: await ports.setSessionMeta(
					profile,
					session.id,
					command.key,
					command.op === "set" ? command.value : undefined,
				);
	const entries = Object.entries(meta);
	return {
		message:
			entries.length === 0
				? `セッション ${session.id} にはメタデータがありません。`
				: entries.map(([key, value]) => `${key}=${value}`).join("\n"),
		data: {
			session: session.id,
			profile,
			liveAgentId: session.liveAgentId ?? null,
			meta,
		},
	};
}

/** The one earlier session `id` (or a unique prefix of one) names in `workspace`. */
async function findSession(
	ports: Ports,
	call: TellCall,
	workspace: TellWorkspace,
	id: string,
	profileId: string | undefined,
): Promise<{ readonly profile: string; readonly session: PastSession }> {
	const { sessions } = await pastSessions(ports, call, workspace, profileId);
	const found = matchSession(sessions, id);
	if (found === undefined)
		throw new Refusal(
			`${workspace.root} に以前のセッション ${JSON.stringify(id)} はありません。devhub --tell session list --workspace ${workspace.id} で確かめてください。`,
		);
	return found;
}
