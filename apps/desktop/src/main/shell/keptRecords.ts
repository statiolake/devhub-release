/**
 * What is kept of an Agent or a Workspace beside `state.json`, each in a file
 * of its own: what the person typed and has not sent (`drafts/drafts.ts`), the
 * messages held for it (`heldMessages.ts`), and the pictures it took of pages
 * (`browser/agentPictures.ts`).
 */

import { openAgentIds, openWorkspaceIds } from "./openIds.js";
import type { AgentId, WorkspaceId } from "../../model/ids.js";
import { type PendingMessage } from "../../model/conversation.js";
import { join } from "node:path";
import type { AppModel } from "../../model/appModel.js";
import { locationKey } from "../../model/location.js";
import {
	AgentRecords,
	keptIds,
	type AgentRecordsKind,
	type KeptIds,
} from "../agent/conversation/agentRecords.js";
import { HELD_RECORDS } from "../agent/conversation/heldMessages.js";
import { resumedSession } from "../agent/conversation/sessionArgs.js";
import { AgentPictures } from "../browser/agentPictures.js";
import { Drafts } from "../drafts/drafts.js";
import type { Notices } from "./notices.js";
import { STATE_FILES } from "../storage/recordFiles.js";
import type { CliSession } from "../../model/draft.js";
import type { SessionMetaKeeper } from "./sessionMetaKeeper.js";

export interface KeptRecordsPorts {
	readonly stateFolder: string;
	readonly stateWhole: boolean;
	/** Those a start held (`heldSnapshot`). */
	readonly heldAgents: () => readonly AgentId[];
	readonly model: () => AppModel;
	readonly sessionOf: SessionMetaKeeper["cliSessionOf"];
	readonly notices: Pick<Notices, "fileSaid">;
}

export class KeptRecords {
	/**
	 * Every Agent the state has a record of: the model's, and those a start held,
	 * which a later one brings back.
	 */
	readonly agentIds: () => KeptIds;
	readonly workspaceIds: () => KeptIds<WorkspaceId>;

	readonly drafts: Drafts;
	readonly heldMessages: AgentRecords<readonly PendingMessage[]>;
	readonly agentPictures: AgentPictures;

	/**
	 * Loaded before any page exists, so a file that would not read is said with
	 * the other startup failures.
	 */
	constructor(ports: KeptRecordsPorts) {
		const { stateFolder, stateWhole, heldAgents, model, notices } = ports;
		this.agentIds = keptIds(
			() => new Set([...openAgentIds(model()), ...heldAgents()]),
			stateWhole,
		);
		this.workspaceIds = keptIds(() => openWorkspaceIds(model()), stateWhole);
		this.agentPictures = new AgentPictures(stateFolder, this.agentIds);
		const load = <T>(file: string, kind: AgentRecordsKind<T>) => {
			const { records, refused } = AgentRecords.load(
				join(stateFolder, file),
				kind,
				this.agentIds,
			);
			notices.fileSaid(refused);
			return records;
		};
		this.heldMessages = load(STATE_FILES.heldMessages, HELD_RECORDS);
		// After the messages: what was sent as DevHub ended is one of them, or a draft.
		const drafts = Drafts.load(stateFolder, {
			agents: this.agentIds,
			workspaces: this.workspaceIds,
			sessionOf: ports.sessionOf,
			startedOn: () => startedOnSessions(model()),
			holds: (agentId, message) =>
				this.heldMessages.get(agentId)?.some((one) => one.id === message) ===
				true,
			places: () =>
				new Map(
					model().workspaces.map((workspace) => [
						workspace.id,
						locationKey(workspace.location),
					]),
				),
		});
		this.drafts = drafts.drafts;
		for (const refused of drafts.refused) notices.fileSaid(refused);
	}

	/**
	 * The Agents and Workspaces there are may have changed. It compares before it
	 * writes.
	 */
	follow(): void {
		this.drafts.follow();
		this.heldMessages.prune();
		this.agentPictures.prune();
	}
}

function startedOnSessions(model: AppModel): ReadonlyMap<AgentId, CliSession> {
	return new Map(
		model.agents.flatMap((agent): [AgentId, CliSession][] => {
			const cli = agent.profile.kind;
			const sessionId = resumedSession({ kind: cli, args: agent.profile.args });
			return sessionId === undefined
				? []
				: [[agent.id, { cli, session: sessionId }]];
		}),
	);
}
