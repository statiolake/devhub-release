/**
 * What the CLIs keep of the sessions that ran in a folder, read on its
 * machine with the command a launch there would run: listed for whoever
 * goes on with one, one of them looked into, and whether one is still kept.
 */

import { requestedOnMachine } from "../../model/location.js";
import {
	type SessionId,
	agentId as parseAgentId,
	workspaceId as parseWorkspaceId,
} from "../../model/ids.js";
import type { RequestedLocation } from "../../model/location.js";
import type { SessionNames } from "./sessionNames.js";
import type { AppModel } from "../../model/appModel.js";
import { reasonOf } from "../../model/failure.js";
import type { AgentSession, UnreadSessions } from "../pane/agentPages.js";
import type { AgentProfiles } from "./agentProfiles.js";
import {
	sessionPresent,
	listPastSessions,
	previewPastSession,
} from "../agent/conversation/resume.js";
import {
	listsSessions,
	type PastSession,
	type SessionScope,
	type PreviewLine,
} from "../agent/conversation/sessionReading.js";
import { type MachineId } from "../../model/machineId.js";

export interface PastSessionsPorts {
	readonly model: () => AppModel;
	readonly profiles: Pick<AgentProfiles, "forSessions" | "wire">;
	/** What DevHub knows of the sessions listed, beside what their CLI says. */
	readonly names: Pick<SessionNames, "listingContext">;
}

export class PastSessions {
	readonly #ports: PastSessionsPorts;

	constructor(ports: PastSessionsPorts) {
		this.#ports = ports;
	}

	/** Whether the CLI of `profileId` still keeps `session`, which ran in `folder`. */
	async kept(
		folder: string,
		machine: MachineId,
		profileId: string,
		session: SessionId,
	): Promise<boolean> {
		const { runtime, profile } = await this.#ports.profiles.forSessions(
			requestedOnMachine(machine, folder),
			profileId,
		);
		return sessionPresent(runtime, profile, folder, session);
	}

	/**
	 * The earlier sessions of every profile whose CLI keeps them, that ran
	 * in the Workspace's folder and can be gone on with there, newest first:
	 * the picker's rows that resume (`agentPages`, `resumable`). The agent
	 * picker's own listing, per profile; a profile whose listing cannot be
	 * read is among `unread`, with its reason. Profiles that share their
	 * CLI's records list the same sessions: an open Agent has one row all the
	 * same, its own profile's where there is one; and a session of the Claude
	 * accounts, which are all looked through for each of them, has the row of
	 * the account that holds it.
	 */
	async ofWorkspace(workspaceId: string): Promise<{
		readonly sessions: readonly AgentSession[];
		readonly unread: readonly UnreadSessions[];
	}> {
		const workspace = this.#ports
			.model()
			.workspace(parseWorkspaceId(workspaceId));
		if (workspace === undefined) return { sessions: [], unread: [] };
		const place = workspace.location;
		const profiles = this.#ports.profiles
			.wire()
			.profiles.filter((profile) => listsSessions(profile.kind));
		const listed = await Promise.allSettled(
			profiles.map(async (shown) => {
				const sessions = await this.listed(place, shown.id);
				return sessions
					.filter(
						(session) =>
							session.resumableHere && session.worktree === undefined,
					)
					.map((session) => ({
						at: session.updatedAt ?? 0,
						agent: session.liveAgentId,
						elsewhere:
							session.account !== undefined && session.account !== shown.id,
						one: {
							profile: shown.id,
							title: session.agentName ?? session.title,
							detail: [
								// Its row leads with its Agent's name: what the CLI
								// calls it is still said, and still found.
								...(session.agentName === undefined ? [] : [session.title]),
								shown.displayName,
								...(session.branch === undefined ? [] : [session.branch]),
							].join(" · "),
							row: {
								place,
								profileId: shown.id,
								cli: shown.displayName,
								session: session.id,
								...(session.cwd === undefined ? {} : { cwd: session.cwd }),
								...(session.updatedAt === undefined
									? {}
									: { updatedAt: session.updatedAt }),
							},
							open: session.liveAgentId !== undefined,
						} satisfies AgentSession,
					}));
			}),
		);
		const found = listed
			.flatMap((one) => (one.status === "fulfilled" ? one.value : []))
			.sort((a, b) => b.at - a.at);
		const rowOf = (agent: string) => {
			const its = found.filter((each) => each.agent === agent);
			const profile = this.#ports.model().agent(parseAgentId(agent))
				?.profile.id;
			return its.find((each) => each.one.profile === profile) ?? its[0];
		};
		return {
			sessions: found
				.filter((each) =>
					each.agent === undefined
						? !each.elsewhere
						: rowOf(each.agent) === each,
				)
				.map((each) => each.one),
			unread: listed.flatMap((one, index) =>
				one.status === "rejected"
					? [
							{
								profile: profiles[index]!.id,
								cli: profiles[index]!.displayName,
								reason: reasonOf(one.reason).shown,
							},
						]
					: [],
			),
		};
	}

	/** The sessions a profile's CLI keeps that ran in `place`, or beside it (`scope`). */
	async listed(
		place: RequestedLocation,
		profileId: string,
		scope: SessionScope = "here",
	): Promise<readonly PastSession[]> {
		const { runtime, profile } = await this.#ports.profiles.forSessions(
			place,
			profileId,
		);
		return listPastSessions(
			runtime,
			profile,
			place.path,
			scope,
			await this.#ports.names.listingContext(runtime, place.path, profile.kind),
		);
	}

	/** The last of what was said in one of them, which ran in `cwd`. */
	async preview(
		place: RequestedLocation,
		profileId: string,
		session: SessionId,
		cwd: string,
	): Promise<readonly PreviewLine[]> {
		const { runtime, profile } = await this.#ports.profiles.forSessions(
			place,
			profileId,
		);
		return previewPastSession(runtime, profile, session, cwd);
	}
}
