/**
 * Where DevHub's Agents get built (`wireAgents`): the model's effects and
 * questions about Agents, answered by the machines they run on.
 */

import { agentRefusal } from "../../model/requestRefusals.js";
import type { MachineId, AgentOnMachine } from "../../model/machineId.js";
import type { AgentId, WorkspaceId } from "../../model/ids.js";
import type { AgentObservation } from "../../model/agentReading.js";
import type { AgentProfile } from "../../model/agentProfile.js";
import {
	type PendingMessage,
	type PendingId,
} from "../../model/conversation.js";

import { readPersonPicture } from "../orchestrator/personPictures.js";
import { AgentSessions } from "../agent/sessions.js";
import type { AgentRecordStore } from "../agent/conversation/agentRecords.js";
import type { GoalJudge } from "../agent/conversation/goalKeeper.js";
import { workspaceFailure } from "../../model/failure.js";
import type { SettingsReader } from "./runningSettings.js";
import { ConversationRegistry } from "../agent/conversation/registry.js";
import type { EngineClient } from "../agentEngine/client.js";
import { turnReadable, unfollowedRefusal } from "../../model/turns.js";
import type { AppModel } from "../../model/appModel.js";
import type { AgentCloseResult } from "../../model/intents.js";
import type { PtyServer } from "../pty/ptyServer.js";
import type { FolderTrust } from "../trust/folderTrust.js";
import type { AgentAdapter, InjectionRequest } from "./adapters.js";
import { portRefusal, startFailed } from "./agentFailure.js";
import type { TailscaleSignIn } from "../runtime/tailscaleCheck.js";
import {
	AgentConversations,
	type GuiConversations,
} from "./agentConversations.js";
import { AgentHosts } from "./agentHosts.js";
import { TerminalMoves } from "./terminalMoves.js";
import { AgentStarts } from "./agentStarts.js";
import { AgentRounds } from "./agentRounds.js";
import type { Wording } from "../../model/notice.js";
import type { runtimeById } from "../runtime/registry.js";
import type { AgentSkills } from "./agentSkills.js";
import type { OpenSessions } from "./openSessions.js";
import type { TaskStore } from "../orchestrator/taskStore.js";
import type { RecentlyClosed } from "./recentlyClosed.js";
import type { AgentBilling } from "./agentBilling.js";
import type { SessionListing } from "./sessionListing.js";
import type { MachineWatch } from "../terminal/machineWatch.js";

export interface AgentWiringOptions {
	readonly ptys: (machine: MachineId) => Promise<PtyServer>;
	readonly model: () => AppModel;
	readonly machineRuntime: typeof runtimeById;
	/**
	 * Say something app-wide about an Agent that is no longer there to say it
	 * on: how a GUI Agent's CLI ended, once its row is gone. The sentence
	 * names the Agent, in the person's terms; what the program said (an exit
	 * code, a tool's last words) is `technical`, the copyable detail. What is
	 * so for every Agent's conversation is said here too (`ENGINE_GIVEN_UP`).
	 */
	readonly report: (said: Wording) => void;
	readonly clientVersion: string;
	/** This DevHub profile's tag, which keeps its host files apart from another profile's. */
	readonly profileTag: string;
	/** This DevHub's id (`terminal/owner.ts`), which its host files say they are of. */
	readonly owner: string;
	/**
	 * Asked each time a conversation needs `[agents]`, so an edit applies to the
	 * conversations already following.
	 */
	readonly settings: SettingsReader;
	readonly folderTrust: Pick<FolderTrust, "check">;
	readonly heldMessages: AgentRecordStore<readonly PendingMessage[]>;
	readonly goalJudge: Pick<GoalJudge, "ready" | "ask">;
	readonly engine: EngineClient;
	readonly devhubSkill?: AgentSkills["devhub"];
	/**
	 * Nothing for an Agent that is neither the orchestrator nor its fork. Asked
	 * at each launch, restart and thread start, so it follows the Orchestrator
	 * row.
	 */
	readonly orchestratorSkill?: AgentSkills["orchestrator"];
	/** Asked at each launch and restart. Absent or undefined: none. */
	readonly sessionContext?: (agentId: AgentId) => string | undefined;
	/** Undefined: nothing (another machine, or no SSH secrets). */
	readonly sshEnvironment?: (
		at: AgentOnMachine,
	) => Readonly<Record<string, string>> | undefined;
	/**
	 * An Agent moved out of a terminal whose CLI has exited goes on with it
	 * (`takeOver`). Absent: none recorded.
	 */
	readonly recordedSession?: OpenSessions["recorded"];
	/**
	 * What still runs under one is ended before it goes on. Absent: none known.
	 */
	readonly earlierRuns?: TaskStore["earlierRuns"];
	/**
	 * In the model and written down (`set_agent_profile`). Throws where the model
	 * refuses it.
	 */
	readonly setProfile?: (agentId: AgentId, profile: AgentProfile) => void;
	readonly carriedInto?: RecentlyClosed["carriedInto"];
	readonly startsOnApi?: AgentBilling["startsOnApi"];
	readonly claudeBackend?: AgentBilling["claudeBackend"];
	readonly claudeStarted?: AgentBilling["claudeStarted"];
	readonly claudeMayWrite?: AgentBilling["mayWrite"];
	readonly claudeAccount?: AgentBilling["claudeAccount"];
	readonly claudeLaunchEnv?: AgentBilling["claudeLaunchEnv"];
	readonly claudeAccountEnv?: AgentBilling["claudeAccountEnv"];
	/** Absent: the CLI, as its profile says. */
	readonly claudeBeside?: AgentBilling["claudeBeside"];
	readonly observeBilling?: AgentBilling["observeBilling"];
	/** Absent lists the folder's. */
	readonly listingContext?: SessionListing;
	/**
	 * The machine's Tailscale sign-in while one stands (`SshRuntime`), and
	 * none for a machine that has none. What an Agent's start and a round
	 * race (`untilSignInStands`), and what the panes of the Agents on that
	 * machine say meanwhile.
	 */
	readonly signInOf?: (machine: MachineId) => TailscaleSignIn | undefined;
	/**
	 * An Agent on `machine` was moved out of its terminal (`takeOver`), could
	 * not be, or is tried again: a round says it on its page.
	 */
	readonly startChanged?: (at: AgentOnMachine) => void;
	readonly observed: (observation: AgentObservation) => void;
	readonly ptysHeard?: MachineWatch["heard"];
	readonly ptysListed?: MachineWatch["listed"];
	/**
	 * `profile` with its command looked up on `machine`, as a launch runs it,
	 * refused with `ProfileUnavailable` where it is not there. The same
	 * profile where its command is that already.
	 */
	readonly locateProfile?: (
		machine: MachineId,
		profile: AgentProfile,
	) => Promise<AgentProfile>;
}

export interface AgentWiring {
	readonly adapter: AgentAdapter;
	readonly sessions: AgentSessions;
	readonly conversations: GuiConversations;
	/**
	 * Start what an Agent runs again, in the PTY it has (Restart Session): its
	 * CLI on its session, resolved once the new CLI is ready; or the person's
	 * own command, which has no session, from the beginning.
	 */
	restart(agentId: AgentId): Promise<void>;
	/**
	 * Move an Agent an earlier DevHub ran in a terminal into a conversation
	 * again, where that failed (its page's Retry); nothing for any other.
	 */
	retryStart(agentId: AgentId): void;
}

export function wireAgents(options: AgentWiringOptions): AgentWiring {
	const sessions = new AgentSessions(options.ptys);
	const registry = new ConversationRegistry((agentId) =>
		options.engine.conversation(agentId, options.heldMessages, () =>
			registry.factsChanged(agentId),
		),
	);
	const hosts = new AgentHosts(options);
	const starts = new AgentStarts(options, {
		sessions,
		registry,
		hosts,
	});
	const moves = new TerminalMoves(options, { sessions, hosts, starts });
	const conversations = new AgentConversations(options, {
		sessions,
		registry,
		hosts,
		starts,
		moves,
	});
	const rounds = new AgentRounds(options, {
		sessions,
		hosts,
		moves,
		conversations,
	});
	registry.onFacts((agentId) => rounds.changed(agentId));
	const adapter: AgentAdapter = {
		launch(workspaceId, agentId, profile, place, says) {
			moves.launched(agentId);
			return starts.launch(workspaceId, agentId, profile, place, says);
		},
		close: async (agentId) =>
			(await starts.close(agentId))
				? { kind: "closed" }
				: stopped(conversations, hosts.machineOfAgent(agentId), agentId),

		reconcile: (machine, agentId) => rounds.reconcile(machine, agentId),

		queueInjection({
			agentId,
			text,
			origin,
			review = false,
			pictures = [],
			settled,
		}: InjectionRequest): PendingId {
			// Nothing would ever be sent to it: said to whoever asks, and nothing
			// is kept.
			const agent = options.model().agent(agentId);
			if (agent !== undefined && !turnReadable(agent))
				throw workspaceFailure(
					`${unfollowedRefusal(`「${agent.name}」には送れません`)}何も送っていません。`,
				);
			return registry.conversation(agentId).say({
				text,
				origin,
				review,
				images: pictures.map(readPersonPicture),
				...(settled === undefined ? {} : { settled }),
			});
		},

		confirmInjection(
			agentId: AgentId,
			injectionId: PendingId,
			text: string,
		): Promise<boolean> {
			return registry.conversation(agentId).agree(injectionId, text);
		},

		cancelInjection(
			agentId: AgentId,
			injectionId: PendingId,
		): Promise<boolean> {
			return registry.conversation(agentId).withdraw(injectionId);
		},

		/**
		 * One that did not stop throws, and the Workspace's close says that step
		 * failed.
		 */
		async closeWorkspaceAgents(workspaceId: WorkspaceId): Promise<void> {
			const workspace = options.model().workspace(workspaceId);
			if (!workspace) return;
			for (const agent of workspace.agents) {
				if (await starts.close(agent.id)) continue;
				await conversations.stop({
					machine: workspace.machine,
					agentId: agent.id,
				});
			}
		},
	};

	return {
		adapter,
		sessions,
		conversations,
		async restart(agentId) {
			const { agent, workspace, machine } = hosts.placeOf(agentId);
			if (turnReadable(agent)) {
				await (await conversations.of(agentId)).restart();
				return;
			}
			try {
				await starts.startAgain(
					{
						machine,
						agentId,
						workspaceId: workspace.id,
						root: workspace.root,
					},
					agent.profile,
				);
			} catch (failure: unknown) {
				// In the words its launch would have failed with.
				throw agentRefusal(startFailed(failure));
			}
		},
		retryStart(agentId) {
			moves.retry(agentId);
		},
	};
}

async function stopped(
	conversations: AgentConversations,
	machine: MachineId | undefined,
	agentId: AgentId,
): Promise<AgentCloseResult> {
	if (machine === undefined) return { kind: "closed" };
	try {
		await conversations.stop({ machine, agentId });
		return { kind: "closed" };
	} catch (error: unknown) {
		// A stop that did not stop leaves the Agent retryable rather than
		// pretending it is gone, and says what the port said.
		return { kind: "failed", ...portRefusal(error) };
	}
}
