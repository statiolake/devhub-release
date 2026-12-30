/**
 * What the shell asks of the terminals (`main/terminal`) and of the Agents
 * (`main/agent`), which live outside this directory. Each interface is made
 * whole by its wiring (`terminalWiring.ts`, `agentWiring.ts`) and is its
 * `adapter`.
 *
 * Editors are deliberately not one of these: what a close would lose is read
 * from the Editor's host itself (`EditorHost.unsaved`).
 */

import type { PendingId } from "../../model/conversation.js";
import type { MachineId } from "../../model/machineId.js";
import type { Workspace } from "../../model/workspace.js";
import type { AgentId, WorkspaceId } from "../../model/ids.js";
import type { AgentLaunchStep } from "../../model/agentLaunch.js";
import type { AgentProfile } from "../../model/agentProfile.js";
import type { AgentReconciliation } from "../../model/agent.js";
import type { WordsToSay } from "../agent/conversation/heldRecord.js";
import {
	type CloseInspectionInputs,
	type ResourceInspection,
	type UnsavedEditorsInspection,
} from "../../model/closeInspection.js";
import type {
	AgentCloseResult,
	AgentLaunchResult,
} from "../../model/intents.js";

export interface InjectionRequest extends Omit<WordsToSay, "images"> {
	readonly agentId: AgentId;
	/** The person's pictures with the words, by path: read as the words are queued. */
	readonly pictures?: readonly string[] | undefined;
}

export interface AgentLaunchSays {
	step(step: AgentLaunchStep): void;
	/**
	 * Its machine waits for the person (a Tailscale sign-in), so it may be
	 * long: whoever waits for the Agent is not to wait for that. It goes on by
	 * itself once the machine is there.
	 */
	held(): void;
}

export interface AgentAdapter {
	/**
	 * Start an Agent the model has, in `place`: known once its Workspace is
	 * open, which the launch waits for (`workspaceOpenings.ts`). It answers once the Agent has started,
	 * its launch failed, or it was closed (`close`, its
	 * Workspace's close), which ends the launch where it is and undoes it.
	 */
	launch(
		workspaceId: WorkspaceId,
		agentId: AgentId,
		profile: AgentProfile,
		place: Promise<Workspace>,
		says: AgentLaunchSays,
	): Promise<AgentLaunchResult>;
	/** One already gone, or never started, is closed. */
	close(agentId: AgentId): Promise<AgentCloseResult>;
	reconcile(
		machine: MachineId,
		agentId?: AgentId,
	): Promise<AgentReconciliation>;
	closeWorkspaceAgents(workspaceId: WorkspaceId): Promise<void>;
	/**
	 * When the message goes, if it goes, is not the caller's to decide
	 * (`agent/conversation/heldRecord.ts`).
	 *
	 * Throws if the text is empty, which is a caller's bug rather than a state
	 * of the world, and when it cannot be held (a picture of it gone). Throws,
	 * with words for whoever asked, for an Agent whose state is never known
	 * (`turnReadable`): it would wait for good.
	 */
	queueInjection(injection: InjectionRequest): PendingId;
	/** False if it is no longer there. */
	confirmInjection(
		agentId: AgentId,
		injectionId: PendingId,
		text: string,
	): Promise<boolean>;
	cancelInjection(agentId: AgentId, injectionId: PendingId): Promise<boolean>;
}

export interface TerminalAdapter {
	/** The scratch terminals stay. */
	closeWorkspaceTerminals(workspaceId: WorkspaceId): Promise<void>;
	inspect(workspaceId: WorkspaceId): Promise<{
		readonly processes: ResourceInspection;
		/** How many are at their prompt. */
		readonly idle: number;
	}>;
}

export async function inspectWorkspaceResources(
	workspaceId: WorkspaceId,
	terminal: TerminalAdapter,
	agents: ResourceInspection,
	unsavedEditors: UnsavedEditorsInspection,
	looseCommits: ResourceInspection,
	idleAgents: number,
): Promise<CloseInspectionInputs> {
	const { processes, idle } = await terminal.inspect(workspaceId);
	return {
		agents,
		terminalProcesses: processes,
		unsavedEditors,
		looseCommits,
		idle: { agents: idleAgents, terminals: idle },
	};
}
