/**
 * What the shell asks of the two subsystems that live outside this directory.
 *
 * The coordinator emits effects; something has to perform them. Those about
 * terminals and Agents are performed on DevHub's own tmux socket
 * (`main/terminal`, `main/agent`), behind these two interfaces: each is made
 * whole by its wiring (`terminalWiring.ts`, `agentWiring.ts`) and is its
 * `adapter`. Before the wiring is made there is none, and each has a *stated*
 * answer for that:
 *
 * - **Agents.** Nothing else can launch, stop or observe one: an Agent effect
 *   is refused, saying so.
 * - **Terminals.** A terminal exists only because the adapter's side created
 *   it. Without one there are no terminals, so "close the workspace's
 *   terminals" is already true and the step completes.
 *
 * Editors are deliberately not one of these: the App Controller reads what a
 * close would lose from the Editor's host itself (`EditorHost.unsaved`).
 */

import type { MachineId } from "../../model/machineId.js";
import type { InjectedOrigin } from "../../model/conversation.js";
import type { Workspace } from "../../model/workspace.js";
import type { AgentId, WorkspaceId } from "../../model/ids.js";
import type { AgentLaunchStep } from "../../model/agentLaunch.js";
import type { AgentProfile } from "../../model/agentProfile.js";
import type { AgentReconciliation } from "../../model/agent.js";
import type { WordsOutcome } from "../agent/conversation/heldRecord.js";
import {
	type CloseInspectionInputs,
	type ResourceInspection,
	type UnsavedEditorsInspection,
	CLEAN,
} from "../../model/closeInspection.js";
import type {
	AgentCloseResult,
	AgentLaunchResult,
} from "../../model/intents.js";

/** Something to say to an Agent, as its caller gives it (`AgentAdapter.queueInjection`). */
export interface InjectionRequest {
	readonly agentId: AgentId;
	readonly text: string;
	/** Who is having it said, as the conversation labels it. */
	readonly origin: InjectedOrigin;
	/** It waits on the person confirming the wording. */
	readonly review?: boolean;
	/**
	 * The person's pictures with the words (`orchestrator/personPictures.ts`),
	 * by path: read now, as the message's image blocks.
	 */
	readonly pictures?: readonly string[] | undefined;
	/** Told once what became of it (`WordsToSay.settled`). */
	readonly settled?: (outcome: WordsOutcome) => void;
}

/** What an Agent's launch says while it goes on. */
export interface AgentLaunchSays {
	/** What it does now. */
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
	/** End whatever there is of an Agent, started or not; one already gone is closed. */
	close(agentId: AgentId): Promise<AgentCloseResult>;
	/**
	 * One round against one machine.
	 *
	 * The machine is a parameter and not something the adapter works out,
	 * because a round *is* one question to one tmux server: the session list it
	 * comes back with is complete for that server and says nothing at all about
	 * any other, so an Agent on a second machine judged against it would be
	 * reported as ended.
	 */
	reconcile(
		machine: MachineId,
		agentId?: AgentId,
	): Promise<AgentReconciliation>;
	/** Close every Agent belonging to a workspace. Resolves when they are gone. */
	closeWorkspaceAgents(workspaceId: WorkspaceId): Promise<void>;
	/**
	 * Hold something to say to an Agent.
	 *
	 * It does not go now, and it may not go at all. The Agent may be mid-turn,
	 * or stopped on a question, and the words wait for its prompt; and words
	 * held for review wait additionally on the person confirming the wording.
	 * Callers build the text and say which of those two waits apply; when it is
	 * delivered is not theirs to decide. See `agent/conversation/heldRecord.ts`.
	 *
	 * Returns its id, which is what a review sheet later confirms or
	 * cancels. Throws if the text is empty, which is a caller's bug rather than
	 * a state of the world, and when it cannot be held (a picture of it gone).
	 * Throws, with words for whoever asked, for an Agent whose state is never
	 * known (`turnReadable`): it would wait for good.
	 */
	queueInjection(injection: InjectionRequest): string;
	/** The wording as the person settled on it. False if it is no longer there. */
	confirmInjection(
		agentId: AgentId,
		injectionId: string,
		text: string,
	): Promise<boolean>;
	/** Drop an intent unsent. False if it is no longer there. */
	cancelInjection(agentId: AgentId, injectionId: string): Promise<boolean>;
}

export interface TerminalAdapter {
	/** Close every terminal belonging to a workspace, scratch excluded. */
	closeWorkspaceTerminals(workspaceId: WorkspaceId): Promise<void>;
	/** What a close confirmation should say about this workspace's terminals. */
	inspect(workspaceId: WorkspaceId): Promise<{
		readonly processes: ResourceInspection;
		/** How many are at their prompt. */
		readonly idle: number;
	}>;
}

/**
 * Collect what a close confirmation needs, asking whoever owns each answer.
 *
 * `agents` comes from the model, which is the only place that knows what this
 * Workspace's Agents are doing — the adapter knows about sessions, not about
 * DevHub's Agents. Which of them count is `agentsInspection`'s rule and not a
 * second one here.
 */
export async function inspectWorkspaceResources(
	workspaceId: WorkspaceId,
	terminal: TerminalAdapter | undefined,
	agents: ResourceInspection,
	unsavedEditors: UnsavedEditorsInspection,
	looseCommits: ResourceInspection,
	idleAgents: number,
): Promise<CloseInspectionInputs> {
	const terminalInspection = terminal
		? await terminal.inspect(workspaceId)
		: { processes: CLEAN, idle: 0 };
	return {
		agents,
		terminalProcesses: terminalInspection.processes,
		unsavedEditors,
		looseCommits,
		idle: { agents: idleAgents, terminals: terminalInspection.idle },
	};
}
