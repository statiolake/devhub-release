/**
 * Where DevHub's Agents get built (`wireAgents`): the model's effects and
 * questions about Agents, answered by the machines they run on. Each part is a
 * class of its own, made over the ones before it:
 *
 * - what an Agent runs on, and its CLI is started with (`agentHosts.ts`);
 * - the launches, and what takes the place of a program that runs
 *   (`agentStarts.ts`);
 * - the move of an Agent an earlier DevHub ran in a terminal
 *   (`terminalMoves.ts`);
 * - the GUI Agents' conversations (`agentConversations.ts`);
 * - the rounds, which read them all for the model (`agentRounds.ts`).
 *
 * A stop and a restart are put together here. What is held for an Agent, what
 * DevHub says to it included, is one list (`agent/conversation/heldRecord.ts`), which its
 * conversation sends from.
 */

import type { Runs } from "../agent/conversation/conversation.js";
import type { MachineId } from "../../model/machineId.js";
import type { SessionId, AgentId, WorkspaceId } from "../../model/ids.js";
import type { AgentObservation } from "../../model/agentReading.js";
import type { AgentProfile } from "../../model/agentProfile.js";
import { type PendingMessage, pendingId } from "../../model/conversation.js";
import type { BesideAgent, ClaudeRound } from "../agent/claudeBilling.js";
import type { ApiKeyStart } from "../agent/conversation/claude/apiKeyStart.js";

import { readPersonPicture } from "../orchestrator/personPictures.js";
import { AgentSessions } from "../agent/sessions.js";
import type { AgentRecordStore } from "../agent/conversation/agentRecords.js";
import type { GoalJudge } from "../agent/conversation/goalKeeper.js";
import { workspaceFailure, reasonOf } from "../../model/failure.js";
import type { SettingsReader } from "./runningSettings.js";
import { ConversationRegistry } from "../agent/conversation/registry.js";
import type { EngineClient } from "../agentEngine/client.js";
import type { DevhubSkill } from "../agent/devhubSkill.js";
import type { OrchestratorLaunchSkill } from "../orchestrator/orchestratorSkill.js";
import type { ListingContext } from "../agent/conversation/resume.js";
import { turnReadable, unfollowedRefusal } from "../../model/turns.js";
import type { AppModel } from "../../model/appModel.js";
import type { AgentCloseResult } from "../../model/intents.js";
import type { PtyServer } from "../pty/ptyServer.js";
import type { Runtime } from "../runtime/runtime.js";
import type { FolderTrust } from "../trust/folderTrust.js";
import type { AgentAdapter, InjectionRequest } from "./adapters.js";
import { portRefusal } from "./agentFailure.js";
import { agentRefusal } from "../../model/wire.js";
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

export interface AgentWiringOptions {
	/** Each machine's PTY server: where an Agent's CLI runs. */
	readonly ptys: (machine: MachineId) => Promise<PtyServer>;
	/** The live model: the authority on which Agents exist and where they run. */
	readonly model: () => AppModel;
	/** Which machine a Workspace's Agents run on: the one its folder is on. */
	readonly machineOf: (workspaceId: WorkspaceId) => MachineId | undefined;
	/** The machine itself, for a GUI Agent's host files and journal. */
	readonly machineRuntime: (machine: MachineId) => Runtime;
	/**
	 * Say something app-wide about an Agent that is no longer there to say it
	 * on: how a GUI Agent's CLI ended, once its row is gone. The sentence
	 * names the Agent, in the person's terms; what the program said (an exit
	 * code, a tool's last words) is `technical`, the copyable detail. What is
	 * so for every Agent's conversation is said here too (`ENGINE_GIVEN_UP`).
	 */
	readonly report: (said: Wording) => void;
	/** DevHub's version, which a protocol that asks who the client is is told. */
	readonly clientVersion: string;
	/** This DevHub profile's tag, which keeps its host files apart from another profile's. */
	readonly profileTag: string;
	/**
	 * The settings DevHub runs on, asked each time a conversation needs
	 * `[agents]` — its usage-limit and cache settings — so an edit applies to
	 * the conversations already following. Always a `Config`: a settings file
	 * DevHub cannot use is the last accepted settings, or at launch the
	 * defaults with every permission at its strictest (`runningSettings.ts`:
	 * an Agent then starts in the mode that asks), never a failure a
	 * conversation could stop on.
	 */
	readonly settings: SettingsReader;
	/**
	 * Asked before a GUI Agent's host opens: the folder it starts in, and its
	 * project MCP and hook configuration, are trusted or the Agent does not start
	 * (`trust/folderTrust.ts`).
	 */
	readonly folderTrust: Pick<FolderTrust, "check">;
	/** The messages held for each GUI Agent, kept across restarts (`heldMessages.ts`). */
	readonly heldMessages: AgentRecordStore<readonly PendingMessage[]>;
	/** Who judges a goal DevHub keeps for an Agent (`goalKeeper.ts`): a `quick_text` question. */
	readonly goalJudge: Pick<GoalJudge, "ready" | "ask">;
	/**
	 * DevHub's conversation engine (`agentEngine/`), where the GUI Agents'
	 * conversations run.
	 */
	readonly engine: EngineClient;
	/**
	 * The `/devhub` skill for Agents on `machine`, or nothing where there is
	 * none (`agent/devhubSkill.ts`).
	 */
	readonly devhubSkill?: (
		machine: MachineId,
	) => Promise<DevhubSkill | undefined>;
	/**
	 * The `/devhub-orchestrator` skill when `agentId` is the
	 * orchestrator agent (or the one being started as it), and nothing for
	 * every other Agent (`orchestrator/orchestratorSkill.ts`). Asked at each
	 * launch, restart and thread start, so it follows the Orchestrator row.
	 */
	readonly orchestratorSkill?: (
		agentId: AgentId,
	) => OrchestratorLaunchSkill | undefined;
	/**
	 * What the session is for, as `DEVHUB_CONTEXT` (`sessionContext.ts`),
	 * asked at each launch and restart: told to the session, and never read
	 * back. Absent or undefined: none.
	 */
	readonly sessionContext?: (agentId: AgentId) => string | undefined;
	/**
	 * What an Agent's processes on `machine` get for ssh
	 * (`main/secrets/ssh/sshSecrets.ts`): its own agent socket and DevHub's
	 * askpass. Undefined: nothing (another machine, or no SSH secrets).
	 */
	readonly sshEnvironment?: (
		machine: MachineId,
		agentId: AgentId,
	) => Readonly<Record<string, string>> | undefined;
	/**
	 * The CLI session DevHub has on record for `agentId` (the session-meta
	 * keeper's, else its task's record: what a task's resume goes on with).
	 * An Agent moved out of a terminal whose CLI has exited goes on with it
	 * (`takeOver`). Absent or undefined: none recorded.
	 */
	readonly recordedSession?: (agentId: AgentId) => SessionId | undefined;
	/**
	 * The other ids `agentId`, going on with `session`, ran under before
	 * (`TaskStore.earlierRuns`): what still runs under one is ended before it
	 * goes on. Absent: none known.
	 */
	readonly earlierRuns?: (
		agentId: AgentId,
		session: SessionId,
	) => readonly string[];
	/**
	 * The Agent runs from `profile` from now on, in the model and written
	 * down (`set_agent_profile`). Throws where the model refuses it.
	 */
	readonly setProfile?: (agentId: AgentId, profile: AgentProfile) => void;
	/**
	 * What of DevHub's own a closed Agent left on this session of its CLI
	 * (`ConversationFacts.carries`), for the one that goes on with it.
	 */
	readonly carriedInto?: (cli: string, session: SessionId) => readonly string[];
	/**
	 * Whether a start of `agentId`'s CLI is to be on the API key
	 * (`claudeBilling.ts`): Claude's subscription window is full and the
	 * order puts the API key next. Asked at each start, before its backend.
	 */
	readonly startsOnApi?: (agentId: AgentId, profile: string) => boolean;
	/**
	 * The API key of a Claude GUI Agent on API billing now, placed on its
	 * machine (`claudeBilling.ts`); undefined: the subscription. Asked at
	 * each start of its host's CLI: launch, restart, rewind, wake.
	 */
	readonly claudeBackend?: (
		agentId: AgentId,
		machine: MachineId,
	) => Promise<ApiKeyStart | undefined>;
	/** An Agent's CLI has started as its last start was put together: what it ran on before is over. */
	readonly claudeStarted?: (agentId: AgentId) => void;
	/** Why what a Claude Agent runs on may not be asked for more now (`MayWrite`). */
	readonly claudeMayWrite?: (
		agentId: AgentId,
		runs: Runs,
	) => string | undefined;
	/**
	 * The Claude account a GUI Agent on this Mac runs on now
	 * (`ClaudeAccounts.accountOf`), when the accounts manage it; undefined:
	 * none. Read only: what a host's environment was composed from.
	 */
	readonly claudeAccount?: (
		agentId: AgentId,
		profile: string,
	) => string | undefined;
	/**
	 * What a Claude GUI Agent's CLI starts with on top of its profile's
	 * environment (`claudeAccounts.ts`: the account it is on); undefined:
	 * nothing. Asked at each start of its host's CLI, with the session it
	 * resumes.
	 */
	readonly claudeLaunchEnv?: (
		agentId: AgentId,
		profile: string,
		session: SessionId | undefined,
	) => Readonly<Record<string, string>> | undefined;
	/**
	 * The variables of the account a Claude GUI Agent on this Mac is on now
	 * (`ClaudeAccounts.currentEnv`), for a program of its CLI beside its host:
	 * nothing moves. Undefined: none managed.
	 */
	readonly claudeAccountEnv?: (
		agentId: AgentId,
		profile: string,
	) => Readonly<Record<string, string>> | undefined;
	/**
	 * What a side question of a Claude GUI Agent is answered on
	 * (`AgentBilling.claudeBeside`): what the Agent is on now, which stays as
	 * it is. Rejects, with why, where it may not be used. Absent: the CLI,
	 * as its profile says.
	 */
	readonly claudeBeside?: (
		agentId: AgentId,
		profile: string,
		machine: MachineId,
	) => Promise<BesideAgent>;
	/** Each Claude GUI Agent's reading, as it changes and every round: the billing decides on it. */
	readonly observeBilling?: (round: ClaudeRound) => void;
	/**
	 * What a listing of earlier sessions knows beyond the CLI's store: the
	 * repository the folder is in, for its other worktrees' sessions, and the
	 * names people gave the Agents that ran them. Absent lists the folder's.
	 */
	readonly listingContext?: (
		runtime: Runtime,
		root: string,
		kind: AgentProfile["kind"],
	) => Promise<ListingContext>;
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
	readonly startChanged?: (agentId: AgentId, machine: MachineId) => void;
	/**
	 * What a GUI Agent's conversation says of it, each time that changes: its
	 * turn ended, it asks something, words wait for it (`AgentRounds.changed`).
	 */
	readonly observed: (observation: AgentObservation) => void;
	/**
	 * What the machine's PTY stream has said (`MachineWatch.heard`): a value
	 * that moves whenever it says something on the machine changed, and
	 * none while main hears nothing from it. Without it every round asks.
	 */
	readonly ptysHeard?: (machine: MachineId) => number | undefined;
	/** A round listed these PTYs on `machine` (`MachineWatch.listed`). */
	readonly ptysListed?: (machine: MachineId, ids: readonly string[]) => void;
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

/** What the rest of main reaches of the Agents: their sessions, and the GUI ones' conversations. */
export interface AgentWiring {
	/** What the effects about Agents are performed with. */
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
		}: InjectionRequest): string {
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
			injectionId: string,
			text: string,
		): Promise<boolean> {
			return registry.conversation(agentId).agree(pendingId(injectionId), text);
		},

		cancelInjection(agentId: AgentId, injectionId: string): Promise<boolean> {
			return registry.conversation(agentId).withdraw(pendingId(injectionId));
		},

		/**
		 * Stop every Agent of a workspace, and say so if one did not stop.
		 *
		 * `sessions.terminate` is idempotent by design — an Agent whose tmux
		 * session somebody killed from outside is already stopped, and it
		 * returns — so "already gone" is success. Anything else throws, and the
		 * close reports *that step* as the one that failed. It used to swallow
		 * the outcome, which made a kill that did not kill look like a finished
		 * step and took the workspace out of the list with its Agent still
		 * running.
		 */
		async closeWorkspaceAgents(workspaceId: WorkspaceId): Promise<void> {
			const workspace = options.model().workspace(workspaceId);
			if (!workspace) return;
			const machine = options.machineOf(workspaceId);
			for (const agent of workspace.agents) {
				if (await starts.close(agent.id)) continue;
				if (machine !== undefined) await conversations.stop(machine, agent.id);
			}
		},
	};

	return {
		adapter,
		sessions,
		conversations,
		async restart(agentId) {
			const { agent, workspace, machine } = hosts.placeOf(agentId);
			if (agent.presentation === "gui") {
				await (await conversations.of(agentId)).restart();
				return;
			}
			try {
				await starts.startAgain(
					machine,
					workspace.id,
					agentId,
					agent.profile,
					workspace.root,
				);
			} catch (failure: unknown) {
				// In the words its launch would have failed with.
				const refusal = portRefusal(failure);
				throw agentRefusal(
					refusal.code,
					refusal.reason ?? reasonOf(failure),
					refusal.secret,
				);
			}
		},
		retryStart(agentId) {
			moves.retry(agentId);
		},
	};
}

/** The close of an Agent that has started: its CLI stopped, where it runs. */
async function stopped(
	conversations: AgentConversations,
	machine: MachineId | undefined,
	agentId: AgentId,
): Promise<AgentCloseResult> {
	// An Agent whose Workspace has gone has no machine to be stopped on, and
	// no session either: the Workspace's close killed it on the way out.
	if (machine === undefined) return { kind: "closed" };
	try {
		await conversations.stop(machine, agentId);
		return { kind: "closed" };
	} catch (error: unknown) {
		// A stop that did not stop leaves the Agent retryable rather than
		// pretending it is gone, and says what the port said.
		return { kind: "failed", ...portRefusal(error) };
	}
}
