/**
 * What is kept of an Agent or a Workspace beside `state.json`, each in a file
 * of its own: what the person typed and has not sent (`drafts/drafts.ts`),
 * and the messages held for it (`heldMessages.ts`). It is
 * kept for as long as the state has a record of whom it is for.
 */

import { type PendingMessage } from "../../model/conversation.js";
import { join } from "node:path";
import type { AppModel } from "../../model/appModel.js";
import { locationKey } from "../../model/location.js";
import { heldAgentIds } from "../../model/snapshotKeys.js";
import type { PersistedAppState } from "../../model/stateRecord.js";
import {
	AgentRecords,
	keptIds,
	type AgentRecordsKind,
	type KeptIds,
} from "../agent/conversation/agentRecords.js";
import { HELD_RECORDS } from "../agent/conversation/heldMessages.js";
import { resumedSession } from "../agent/conversation/sessionArgs.js";
import { Drafts, type CliSession } from "../drafts/drafts.js";
import type { Notices } from "./notices.js";
import { STATE_FILES } from "../storage/recordFiles.js";

export interface KeptRecordsPorts {
	/** Where DevHub's state is: `state.json`'s folder. */
	readonly stateFolder: string;
	/** This run began from the last state saved (`LoadMetadata.setAside`). */
	readonly stateWhole: boolean;
	readonly state: () => Readonly<PersistedAppState>;
	readonly model: () => AppModel;
	/** The CLI session an Agent runs, or ran. */
	readonly sessionOf: (agentId: string) => CliSession | undefined;
	/** Where a file that would not read is said. */
	readonly notices: Pick<Notices, "fileSaid">;
}

export class KeptRecords {
	/**
	 * Every Agent the state has a record of: the model's, and those a start
	 * held (`heldSnapshot`), which a later one brings back.
	 */
	readonly agentIds: () => KeptIds;
	/** Every Workspace open, by id. */
	readonly workspaceIds: () => KeptIds;

	readonly drafts: Drafts;
	readonly heldMessages: AgentRecords<readonly PendingMessage[]>;

	/**
	 * Loaded before any page exists, so a file that would not read is said
	 * with the other startup failures. Pruned to the Agents and Workspaces
	 * there is a record of: a draft goes when what it is for does.
	 */
	constructor(ports: KeptRecordsPorts) {
		const { stateFolder, stateWhole, state, model, notices } = ports;
		this.agentIds = keptIds(
			() => new Set([...openAgentIds(model()), ...heldAgentIds(state())]),
			stateWhole,
		);
		this.workspaceIds = keptIds(() => openWorkspaceIds(model()), stateWhole);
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
	 * The Agents and Workspaces there are may have changed. A draft lives as
	 * long as what it is for: an Agent that has just gone leaves its drafts to
	 * its conversation, and one that goes on with a conversation has them. It
	 * compares before it writes.
	 */
	follow(): void {
		this.drafts.follow();
		this.heldMessages.prune();
	}
}

/** Every Agent the model has, by id. */
export function openAgentIds(model: AppModel): ReadonlySet<string> {
	return new Set(model.agents.map((agent) => agent.id));
}

/** Every Workspace the model has, by id. */
export function openWorkspaceIds(model: AppModel): ReadonlySet<string> {
	return new Set(model.workspaces.map((one) => String(one.id)));
}

/** The Agents whose launch goes on with a session of their CLI's. */
function startedOnSessions(model: AppModel): ReadonlyMap<string, CliSession> {
	return new Map(
		model.agents.flatMap((agent): [string, CliSession][] => {
			const cli = agent.profile.kind;
			const session = resumedSession(cli, agent.profile.args);
			return session === undefined ? [] : [[agent.id, { cli, session }]];
		}),
	);
}
