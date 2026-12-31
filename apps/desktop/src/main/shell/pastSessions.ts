/**
 * What the CLIs keep of the sessions that ran in a folder, read on its machine
 * with the command a launch there would run.
 */

import {
	sessionListed,
	newestFirst,
	sessionsOfProfiles,
} from "../../model/pastSession.js";
import type {
	PastSession,
	SessionScope,
	PreviewLine,
} from "../../model/pastSession.js";
import { requestedOnMachine } from "../../model/location.js";
import {
	type SessionId,
	type AgentId,
	type WorkspaceId,
	type AgentProfileId,
} from "../../model/ids.js";
import type { RequestedLocation } from "../../model/location.js";
import type { SessionListing } from "./sessionListing.js";
import type { AppModel } from "../../model/appModel.js";
import { reasonOf } from "../../model/failure.js";
import type { WorkspaceSessions } from "../pane/agentPages.js";
import type { AgentProfiles } from "./agentProfiles.js";
import {
	sessionPresent,
	listPastSessions,
	previewPastSession,
} from "../agent/conversation/resume.js";
import { listsSessions } from "../agent/conversation/sessionReading.js";
import type { MachineFolder } from "../../model/machineId.js";

export interface PastSessionsPorts {
	readonly model: () => AppModel;
	readonly profiles: Pick<AgentProfiles, "forSessions" | "wire">;
	readonly listing: SessionListing;
}

export class PastSessions {
	readonly #ports: PastSessionsPorts;

	constructor(ports: PastSessionsPorts) {
		this.#ports = ports;
	}

	async kept(
		{ machine, root }: MachineFolder,
		profileId: AgentProfileId,
		sessionId: SessionId,
	): Promise<boolean> {
		const on = await this.#ports.profiles.forSessions(
			requestedOnMachine(machine, root),
			profileId,
		);
		return sessionPresent(on, root, sessionId);
	}

	/**
	 * The rows of a new pane that go on with an earlier session, one a session.
	 * An open Agent's is its own profile's where that lists it; a session of the
	 * Claude accounts, which are all looked through for each of them, is the
	 * account's that holds it. A profile whose listing cannot be read is among
	 * `unread`, with its reason.
	 */
	async ofWorkspace(workspaceId: WorkspaceId): Promise<WorkspaceSessions> {
		const workspace = this.#ports.model().workspace(workspaceId);
		if (workspace === undefined) return { sessions: [], unread: [] };
		const place = workspace.location;
		const profiles = this.#ports.profiles
			.wire()
			.profiles.filter((profile) => listsSessions(profile.kind));
		const listed = await Promise.allSettled(
			profiles.map(async (profile) => ({
				profile,
				sessions: (await this.listed(place, profile.id)).filter(
					(session) => session.resumableHere && session.worktree === undefined,
				),
			})),
		);
		const listings = listed.flatMap((one) =>
			one.status === "fulfilled" ? [one.value] : [],
		);
		const found = listings
			.flatMap((one) => one.sessions.map((session) => ({ ...one, session })))
			.sort((a, b) => newestFirst(a.session, b.session));
		const rowOf = (agentId: AgentId) => {
			const its = found.filter((each) => each.session.liveAgentId === agentId);
			const profileId = this.#ports.model().agent(agentId)?.profile.id;
			return its.find((each) => each.profile.id === profileId) ?? its[0];
		};
		return {
			sessions: sessionsOfProfiles(
				listings.map(({ profile, sessions }) => ({
					profile,
					sessions: sessions.filter((session) => {
						if (session.liveAgentId === undefined)
							return (session.account ?? profile.id) === profile.id;
						const row = rowOf(session.liveAgentId);
						return row?.profile === profile && row.session === session;
					}),
				})),
			).map(({ profile, session }) => ({
				profileId: profile.id,
				title: sessionListed(session),
				detail: [
					// Its row leads with its Agent's name: what the CLI calls it is
					// still said, and still found.
					...(session.agentName === undefined ? [] : [session.title]),
					profile.displayName,
					...(session.branch === undefined ? [] : [session.branch]),
				].join(" · "),
				row: {
					place,
					profileId: profile.id,
					cli: profile.displayName,
					sessionId: session.id,
					...(session.cwd === undefined ? {} : { cwd: session.cwd }),
					...(session.updatedAt === undefined
						? {}
						: { updatedAt: session.updatedAt }),
				},
				open: session.liveAgentId !== undefined,
			})),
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

	async listed(
		place: RequestedLocation,
		profileId: AgentProfileId,
		scope: SessionScope = "here",
	): Promise<readonly PastSession[]> {
		const on = await this.#ports.profiles.forSessions(place, profileId);
		return listPastSessions(
			on,
			place.path,
			scope,
			await this.#ports.listing(on.runtime, place.path, on.profile.kind),
		);
	}

	async preview(
		place: RequestedLocation,
		profileId: AgentProfileId,
		sessionId: SessionId,
		cwd: string,
	): Promise<readonly PreviewLine[]> {
		const on = await this.#ports.profiles.forSessions(place, profileId);
		return previewPastSession(on, sessionId, cwd);
	}
}
