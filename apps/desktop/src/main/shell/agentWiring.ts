/**
 * Where DevHub's Agents get built.
 *
 * An Agent is a tmux session on the same socket, with the same markers and the
 * same client, as a workspace terminal (`main/agent/sessions.ts`). So this file
 * has shrunk to what it always should have been: turning a launch effect into a
 * session command, and turning the list of live sessions into the model's
 * vocabulary.
 *
 * The two vocabularies now differ in exactly one place — a profile's
 * environment is a `Map` in the model and a record on the wire to tmux — and
 * that is converted here, once.
 */

import {
	HOST_NOT_REPLACED_ADVICE,
	hostNotReplacedSummary,
} from "../../model/agentFailureWords.js";
import { claudeStarted } from "../../model/cliDefaults.js";
import type { BillingAgent } from "../agent/claudeBilling.js";
import {
	sdkBackendCommand,
	type SdkLaunch,
} from "../agent/conversation/claude/sdkBackend.js";
import { DEVHUB_CONTEXT } from "../orchestrator/sessionContext.js";
import { randomUUID } from "node:crypto";
import type {
	InjectedOrigin,
	PermissionAsk,
	PromptCache,
	QuestionAsk,
	SessionRuns,
	TurnOutcome,
} from "../../model/conversation.js";

import { AgentActivityReader } from "../agent/activity.js";
import { AgentStatusDetector } from "../agent/detect/detector.js";
import {
	AgentInjectionQueue,
	type ConversationNow,
	type Delivered,
	type DueInjection,
	type DeliveryResult,
	type InjectionRecord,
} from "../agent/injection.js";
import { AgentScreenFreshness } from "../agent/screenFreshness.js";
import { AgentSessions } from "../agent/sessions.js";
import { ClaudeAdapter } from "../agent/conversation/claude/adapter.js";
import { CodexAdapter } from "../agent/conversation/codex/adapter.js";
import { AcpAdapter } from "../agent/conversation/acp/adapter.js";
import {
	AgentConversation,
	hostOn,
	openedLater,
	type ReplaceHost,
} from "../agent/conversation/conversation.js";
import {
	agentStateDirectory,
	guiAgentCli,
	resumedId,
	hostSessionCommand,
	seedJournal,
} from "../agent/conversation/hostCommand.js";
import {
	HostLink,
	HostLinkFailure,
	type RestartedCli,
} from "../agent/conversation/hostLink.js";
import {
	type HostStart,
	startsAnotherHost,
} from "../agent/conversation/hostStart.js";
import type { ProtocolAdapter } from "../agent/conversation/protocolAdapter.js";
import {
	ConversationRefused,
	ConversationStopped,
} from "../agent/conversation/failures.js";
import { McpSignInRun } from "../agent/conversation/mcpSignIn.js";
import type { AgentRecordStore } from "../agent/conversation/agentRecords.js";
import type { HeldRecord } from "../agent/conversation/heldMessages.js";
import type { CacheKeepSettings } from "../agent/conversation/cacheKeeper.js";
import type { Config } from "../../model/config.js";
import type { SettingsReader } from "./runningSettings.js";
import {
	REAL_CLOCK,
	type LimitResumeRecord,
	type LimitResumeSettings,
} from "../agent/conversation/limitResume.js";
import { ConversationRegistry } from "../agent/conversation/registry.js";
import {
	localHandle,
	type ConversationHandle,
} from "../agent/conversation/handle.js";
import type { EngineClient } from "../agentEngine/client.js";
import {
	codexGuiInstructions,
	withDevhubSkill,
	type DevhubSkill,
} from "../agent/devhubSkill.js";
import {
	codexOrchestratorInstructions,
	withOrchestratorSkill,
	type OrchestratorLaunchSkill,
} from "../orchestrator/orchestratorSkill.js";
import {
	claudeHistory,
	codexStructuredArgs,
	listPastSessions,
	previewPastSession,
	resumeArgs,
	resumedSession,
	terminalSession,
	withSession,
	type ListingContext,
	type PastSession,
	type PreviewLine,
	type SessionScope,
} from "../agent/conversation/resume.js";
import type { AgentScreen } from "../agent/detect/detector.js";
import type { AppModel } from "../../model/appModel.js";
import type {
	AgentId,
	AgentFailure,
	AgentInjection,
	AgentLimitStop,
	AgentStop,
	AgentProfile,
	AgentPresentation,
	AgentReconciliation,
	AgentStatus,
	RuntimeHealth,
	WorkspaceId,
} from "../../model/domain.js";
import { isGuiAgentKind } from "../../model/domain.js";
import type {
	AgentLaunchResult,
	AgentStopResult,
} from "../../model/intents.js";
import type { AgentSessionCommand } from "../terminal/ports.js";
import type { PtyServer } from "../pty/ptyServer.js";
import type { Runtime, RuntimeId } from "../runtime/runtime.js";
import {
	canStartWithout,
	describeServer,
	type FolderTrust,
	type TrustOutcome,
	withProjectTrust,
} from "../agent/folderTrust.js";
import { registerAgentAdapter } from "./adapters.js";
import {
	profileProcess,
	type ProfileProcess,
} from "../secrets/secretLaunch.js";
import { portRefusal } from "./agentFailure.js";
import { failureText } from "../../model/wire.js";
import { CancellationToken } from "../terminal/ports.js";
import {
	type TailscaleSignIn,
	untilSignInStands,
	withoutLinks,
} from "../runtime/tailscaleCheck.js";
import {
	picturesByPath,
	readPersonPicture,
} from "../orchestrator/personPictures.js";

/** What is said app-wide about an Agent (`AgentWiringOptions.report`). */
export interface AgentSaid {
	/** What happened, naming the Agent, in the person's terms. */
	readonly summary: string;
	/** What happens next, or what the person can do. */
	readonly detail?: string;
	/** The program's own words about it: never drawn, copied. */
	readonly technical?: string;
	/** `info` where nothing failed; a failure when absent. */
	readonly level?: "info";
}

export interface AgentWiringOptions {
	/** Each machine's PTY server: where an Agent's CLI runs. */
	readonly ptys: (machine: RuntimeId) => Promise<PtyServer>;
	/** The live model: the authority on which Agents exist and where they run. */
	readonly model: () => AppModel;
	/** Which machine a Workspace's Agents run on: the one its folder is on. */
	readonly machineOf: (workspaceId: WorkspaceId) => RuntimeId | undefined;
	/** The machine itself, for a GUI Agent's host files and journal. */
	readonly machineRuntime: (machine: RuntimeId) => Runtime;
	/**
	 * Say something app-wide about an Agent that is no longer there to say it
	 * on: how a GUI Agent's CLI ended, once its row is gone. The sentence
	 * names the Agent, in the person's terms; what the program said (an exit
	 * code, a tool's last words) is `technical`, the copyable detail.
	 */
	readonly report: (said: AgentSaid) => void;
	/** DevHub's version, which a protocol that asks who the client is is told. */
	readonly clientVersion: string;
	/** This DevHub profile's tag, which keeps its host files apart from another profile's. */
	readonly profileTag: string;
	/**
	 * The settings DevHub runs on, asked each time a conversation needs
	 * `[agents]` — its usage-limit and cache settings — so an edit applies to
	 * the conversations already following. Always a `Config`: a settings file
	 * DevHub cannot use is the defaults or the last accepted settings
	 * (`runningSettings.ts`), never a failure a conversation could stop on.
	 */
	readonly settings: SettingsReader;
	/**
	 * Asked before a GUI Agent's host opens: the folder it starts in, and its
	 * project MCP and hook configuration, are trusted or the Agent does not start
	 * (`agent/folderTrust.ts`).
	 */
	readonly folderTrust: Pick<FolderTrust, "check">;
	/** What each GUI Agent's conversation decided about a usage limit, kept across restarts. */
	readonly limitResumes: AgentRecordStore<LimitResumeRecord>;
	/** The person's messages each GUI Agent's conversation holds, kept across restarts (`heldMessages.ts`). */
	readonly heldMessages: AgentRecordStore<readonly HeldRecord[]>;
	/** What DevHub queued to say to each Agent and keeps across restarts (`injection.ts`). */
	readonly injections: AgentRecordStore<readonly InjectionRecord[]>;
	/**
	 * DevHub's conversation engine (`agentEngine/`), where the GUI Agents'
	 * conversations run. Without it, or once it has been given up on, they
	 * run here in main.
	 */
	readonly engine?: EngineClient;
	/**
	 * The `/devhub` skill for Agents on `machine`, or nothing where there is
	 * none (`agent/devhubSkill.ts`).
	 */
	readonly devhubSkill?: (
		machine: RuntimeId,
	) => Promise<DevhubSkill | undefined>;
	/**
	 * The `/devhub-orchestrator` skill when `agentId` on `machine` is the
	 * orchestrator agent (or the one being started as it), and nothing for
	 * every other Agent (`orchestrator/orchestratorSkill.ts`). Asked at each
	 * launch, restart and thread start, so it follows the Orchestrator row.
	 */
	readonly orchestratorSkill?: (
		machine: RuntimeId,
		agentId: AgentId,
	) => OrchestratorLaunchSkill | undefined;
	/**
	 * What the session is for, as `DEVHUB_CONTEXT` (`sessionContext.ts`),
	 * asked at each launch and restart: the start-time hint the service
	 * reads where the live state says nothing. Absent or undefined: none.
	 */
	readonly sessionContext?: (agentId: AgentId) => string | undefined;
	/**
	 * What an Agent's processes on `machine` get for ssh
	 * (`main/secrets/ssh/sshSecrets.ts`): its own agent socket and DevHub's
	 * askpass. Undefined: nothing (another machine, or no SSH secrets).
	 */
	readonly sshEnvironment?: (
		machine: RuntimeId,
		agentId: AgentId,
	) => Readonly<Record<string, string>> | undefined;
	/**
	 * The CLI session DevHub has on record for `agentId` (the session-meta
	 * keeper's, else its task's record: what a task's resume goes on with).
	 * Restart Session of a terminal Agent whose CLI has exited goes on with
	 * it. Absent or undefined: none recorded.
	 */
	readonly recordedSession?: (agentId: AgentId) => string | undefined;
	/**
	 * What a listing of earlier sessions knows beyond the CLI's store: the
	 * repository the folder is in, for its other worktrees' sessions, and the
	 * names people gave the Agents that ran them. Absent lists the folder's.
	 */
	/**
	 * Whether a new Claude session of `agentId` starts on the SDK backend
	 * (`claudeBilling.ts`): Claude's subscription window is full and the
	 * order puts the API key next. Asked once, at its launch.
	 */
	readonly startsOnApi?: (agentId: AgentId) => boolean;
	/**
	 * The SDK backend's launch for a Claude GUI Agent on API billing now
	 * (`claudeBilling.ts`); undefined: the CLI on the subscription. Asked at
	 * each start of its host's CLI: launch, restart, rewind, wake.
	 */
	readonly claudeBackend?: (agentId: AgentId) => Promise<SdkLaunch | undefined>;
	/**
	 * What a Claude GUI Agent's CLI starts with on top of its profile's
	 * environment (`claudeAccounts.ts`: the account it is on); undefined:
	 * nothing. Asked at each start of its host's CLI, with the session it
	 * resumes.
	 */
	/**
	 * The Claude account a GUI Agent on this Mac runs on now
	 * (`ClaudeAccounts.accountOf`), when the accounts manage it; undefined:
	 * none. Read only: what a host's environment was composed from.
	 */
	readonly claudeAccount?: (
		agentId: AgentId,
		profile: string,
	) => string | undefined;
	readonly claudeLaunchEnv?: (
		agentId: AgentId,
		profile: string,
		session: string | undefined,
	) => Readonly<Record<string, string>> | undefined;
	/** Each Claude GUI Agent's reading, every round: the billing decides on it. */
	readonly observeBilling?: (agent: BillingAgent) => void;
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
	readonly signInOf?: (machine: RuntimeId) => TailscaleSignIn | undefined;
	/**
	 * An Agent that was not started on `machine` has started, or its start
	 * failed or began again: a round of that machine says it on its pane.
	 */
	readonly startChanged?: (agentId: AgentId, machine: RuntimeId) => void;
	/**
	 * What the machine's PTY stream has said (`MachineWatch.heard`): a value
	 * that moves whenever it says something on the machine changed, and
	 * none while main hears nothing from it. Without it every round asks.
	 */
	readonly ptysHeard?: (machine: RuntimeId) => number | undefined;
	/** A round listed these PTYs on `machine` (`MachineWatch.listed`). */
	readonly ptysListed?: (machine: RuntimeId, ids: readonly string[]) => void;
	/**
	 * `profile` with its command looked up on `machine`, as a launch runs it
	 * (`AppController.locateProfile`, the one lookup), refused with
	 * `ProfileUnavailable` where it is not there. A command already looked up
	 * is handed back as it is.
	 */
	readonly locateProfile?: (
		machine: RuntimeId,
		profile: AgentProfile,
	) => Promise<AgentProfile>;
}

/**
 * Where the start of an Agent the person opened stands, while it has not
 * started: under way (waiting on its machine), or failed there.
 */
export type AgentStartState =
	| { readonly kind: "starting"; readonly machine: RuntimeId }
	| {
			readonly kind: "failed";
			readonly machine: RuntimeId;
			readonly failure: unknown;
	  };

/** What the rest of main reaches of the Agents: their sessions, and the GUI ones' conversations. */
export interface AgentWiring {
	readonly sessions: AgentSessions;
	readonly conversations: GuiConversations;
	/**
	 * The session a terminal Claude or Codex Agent's CLI is in, for a GUI
	 * Agent to go on with (`terminalSession` says how it is found). Refused,
	 * saying why, when it cannot be told.
	 */
	terminalSession(agentId: AgentId): Promise<string>;
	/**
	 * Restart Session for a terminal Claude or Codex Agent: its CLI started
	 * again in its own tmux pane, on the session it is in now (found as
	 * `terminalSession` finds it) or, its CLI exited, the one DevHub has on
	 * record (`recordedSession`), with the command, arguments and variables
	 * a launch of its profile runs. Refused, saying why, when the session
	 * cannot be told — never started on a new conversation instead.
	 */
	restartTerminal(agentId: AgentId): Promise<void>;
	/**
	 * An Agent the person opened that has not started (`AgentStarts`): its
	 * start under way on a machine held for a sign-in, or failed there.
	 * Undefined for every Agent that started.
	 */
	startOf(agentId: AgentId): AgentStartState | undefined;
	/**
	 * Start again an Agent whose start failed (the pane's Retry). One still
	 * starting is left to its start: it is waiting on its machine already.
	 */
	retryStart(agentId: AgentId): void;
}

export interface GuiConversations {
	/**
	 * The conversation of a running GUI Agent, attached on first ask — by the
	 * round that finds its session, or by the page that draws it, whichever is
	 * first. The same conversation either way.
	 */
	of(agentId: AgentId): Promise<ConversationHandle>;
	/**
	 * The session a GUI Agent's CLI named, for its terminal mode to resume.
	 * None while the CLI has not named one, which it does with its first turn:
	 * there is nothing to resume yet, and a terminal Agent starts afresh.
	 */
	session(agentId: AgentId): Promise<string | undefined>;
	/** The earlier sessions of a GUI Agent's CLI, as its `/resume` offers them: its Workspace's, or every directory's. */
	pastSessions(
		agentId: AgentId,
		scope: SessionScope,
	): Promise<readonly PastSession[]>;
	/** The last exchanges of one of them (`cwd` is where the listing said it ran). */
	previewSession(
		agentId: AgentId,
		session: string,
		cwd: string,
	): Promise<readonly PreviewLine[]>;
	/**
	 * Have a GUI Agent go on with another session of its CLI (`/resume`):
	 * Claude's past is read from its file first, and a session that cannot be
	 * read back is refused before the running CLI is touched.
	 */
	resume(agentId: AgentId, session: string): Promise<void>;
	/**
	 * Sign in to one of a GUI Agent's MCP servers (`mcpSignIn.ts`): the CLI's
	 * own `mcp login` run on the Agent's machine, shown in
	 * `Transcript.mcpSignIn` as it goes. Resolves once it has started; once
	 * it has succeeded the server is reconnected. Refused while another runs,
	 * or for a server the panel does not offer a sign-in for.
	 */
	signIn(agentId: AgentId, server: string): Promise<void>;
	/** A line the person typed for the running sign-in's prompt. */
	signInInput(agentId: AgentId, text: string): Promise<void>;
	/** Stop the running sign-in. */
	cancelSignIn(agentId: AgentId): Promise<void>;
	/** Put away a sign-in that has ended. */
	dismissSignIn(agentId: AgentId): Promise<void>;
	readonly registry: ConversationRegistry;
}

/** One Agent's start that did not finish before its machine was held (`starts`). */
interface AgentStart {
	readonly machine: RuntimeId;
	/** Start it (again): the launch's own steps, from the profile on. */
	readonly run: () => Promise<void>;
	/** The start under way; undefined once it failed. */
	running: Promise<void> | undefined;
	/** Why the last start failed. */
	failure: unknown;
	/** Resolves once it has started, however many starts that took. */
	readonly started: Promise<void>;
	readonly markStarted: () => void;
}

export function wireAgents(options: AgentWiringOptions): AgentWiring {
	/**
	 * A Claude CLI as the backend its Agent is on now: the CLI itself on the
	 * subscription, the SDK bridge on API billing (only ever on this Mac).
	 */
	const billed = async (
		profile: AgentProfile,
		agentId: AgentId,
		machine: RuntimeId,
		plain: AgentSessionCommand,
	): Promise<AgentSessionCommand> => {
		if (profile.kind !== "claude" || machine !== "local") return plain;
		const env = options.claudeLaunchEnv?.(
			agentId,
			profile.id,
			resumedId(plain.args),
		);
		const cli =
			env === undefined ? plain : { ...plain, env: { ...plain.env, ...env } };
		const sdk = await options.claudeBackend?.(agentId);
		return sdk === undefined ? cli : sdkBackendCommand(cli, sdk);
	};
	const sessions = new AgentSessions(options.ptys);
	const registry = new ConversationRegistry();
	/**
	 * Names this DevHub in the ids of the control requests its adapters make,
	 * so a restart never reuses one a CLI may still be answering.
	 */
	const bootId = randomUUID().slice(0, 8);
	/**
	 * The GUI Agents DevHub is stopping, each with how many stops of it are
	 * under way (a second Stop pressed before the first returned is its own
	 * stop, and the first one returning does not make the second's ending
	 * news). Their sessions vanish on purpose, and a round that sees one gone
	 * before the stop has returned must not report the ending as news.
	 */
	const stopping = new Map<AgentId, number>();
	/**
	 * Each GUI Agent's ending under way, whoever saw it first: a stop, or a
	 * round that found its session gone. There is one ending per Agent, and
	 * whoever comes second waits for it rather than ending the Agent again.
	 * Two endings of one Agent raced: the round's, which had taken the
	 * conversation and was waiting for it to stop following, outlived the
	 * stop's, which found nothing left to stop, removed the host files and
	 * stopped counting the Agent as stopping. The round then read the ending
	 * of files that were gone and said so app-wide: "DevHub could not read how
	 * “…” ended: there is no host state at …" over the Agent the person had
	 * just closed.
	 */
	const endings = new Map<AgentId, Promise<void>>();
	/**
	 * The GUI Agents whose ending is over: followed no more, and their host
	 * files removed by DevHub. Their ending was their one, so a later round
	 * that still finds the row — a Workspace close that has stopped its Agents
	 * and is still at its terminals or its worktree (or failed there), or a
	 * round that comes between a Stop's return and its row going — ends
	 * nothing again. It used to: outside `endings`' window, and with the Stop
	 * no longer counted, it read the ending of the files DevHub had just
	 * removed and said "there is no host state at …" app-wide. Kept for the
	 * life of this DevHub: an Agent id is never minted twice, and a row the
	 * model puts back (a close's rollback) is the same ended Agent.
	 */
	const ended = new Set<AgentId>();
	/**
	 * The GUI Agents whose running host this DevHub started — launched, or
	 * started in another's place — and so runs in this DevHub's environment
	 * (`hostStart.ts`). A host found running from an earlier DevHub is not
	 * here: the next start of its CLI is made in a host of this DevHub's, so
	 * a PATH fixed by starting DevHub again reaches the Agent's CLI.
	 */
	const hostsHere = new Set<AgentId>();
	/**
	 * Each GUI Agent's trust, asked once per open in this DevHub
	 * (`agent/folderTrust.ts`): its launch asks, and its conversation, which
	 * starts the CLI again on a restart, goes on with the same answer, so a
	 * server left out at the launch stays out and is not asked about twice.
	 * Forgotten when the Agent ends or the question fails.
	 */
	const trustOutcomes = new Map<AgentId, Promise<TrustOutcome>>();
	const trustFor = (
		agentId: AgentId,
		/** What the person knows it by (the trust question names it so). */
		name: string,
		machine: RuntimeId,
		root: string,
		profile: AgentProfile,
	): Promise<TrustOutcome> => {
		const known = trustOutcomes.get(agentId);
		if (known !== undefined) return known;
		const kind = profile.kind;
		if (!isGuiAgentKind(kind))
			throw new Error(`a ${kind} Agent cannot be a GUI Agent`);
		const run = options.folderTrust
			.check(options.machineRuntime(machine), machine, root, name, {
				cli: kind,
				partial: canStartWithout(profile),
			})
			.then((outcome) => {
				if (outcome.leftOut.length > 0) {
					options.report({
						level: "info",
						summary: `「${name}」は、信頼されていない MCP サーバーを使わずに起動します。`,
						detail: `${outcome.leftOut.map(describeServer).join("、")}\n開き直すと、もう一度確認します。`,
					});
				}
				return outcome;
			});
		trustOutcomes.set(agentId, run);
		run.catch(() => trustOutcomes.delete(agentId));
		return run;
	};
	/**
	 * What the person knows a running Agent by. Its conversation is made for
	 * an Agent the model has; one it does not is DevHub's own bug.
	 */
	const agentName = (agentId: AgentId): string => {
		if (options.model().agent(agentId) === undefined)
			throw new Error(`Agent ${agentId} is not in the model`);
		return options.model().agentLabel(agentId);
	};
	/** Each GUI Agent's MCP sign-in, running or run last. */
	const signIns = new Map<AgentId, McpSignInRun>();

	const stateDirectory = async (machine: RuntimeId, agentId: AgentId) =>
		agentStateDirectory(
			await options.machineRuntime(machine).home(),
			options.profileTag,
			agentId,
		);

	/**
	 * The Agent's conversation, made on first ask. Nothing here can fail but
	 * DevHub's own invariants: opening the host is the conversation's first
	 * act, so a machine that cannot be asked is that Agent's failure, read on
	 * its pane, rather than a failure of whoever asked.
	 */
	const conversationOn = (
		machine: RuntimeId,
		agentId: AgentId,
		/** Its profile when the conversation is made: what fixes its CLI's kind. */
		opened: AgentProfile,
		root: string,
	): ConversationHandle => {
		/**
		 * Its profile now, read at each start of its CLI: a switch of profile
		 * (`restart_agent` with one) is a restart from the profile the model
		 * holds by then. Another profile is always of the same CLI, so what
		 * was made for the kind at the start (the adapter) stays right.
		 */
		const profileNow = (): AgentProfile =>
			options.model().agent(agentId)?.profile ?? opened;
		// Known once the host is opened: on another machine the skill is a
		// file DevHub writes there, which can be after this conversation is
		// made. The adapter asks for its instructions when it opens a thread,
		// which is after that.
		let skill: DevhubSkill | undefined;
		let prepared = false;
		const skilledProfile = async () => {
			const profile = profileNow();
			// A bare session loads nothing of the project and is given none of
			// DevHub's additions (`bare.ts`): nothing to trust, nothing added.
			if (profile.bare) {
				prepared = true;
				return profile;
			}
			const outcome = await trustFor(
				agentId,
				agentName(agentId),
				machine,
				root,
				profile,
			);
			skill = await options.devhubSkill?.(machine);
			prepared = true;
			return withOrchestratorSkill(
				withDevhubSkill(withProjectTrust(profile, outcome), skill),
				options.orchestratorSkill?.(machine, agentId),
			);
		};
		const developerInstructions = () => {
			if (profileNow().bare) return undefined;
			const orchestrator = options.orchestratorSkill?.(machine, agentId);
			return codexGuiInstructions(
				skill,
				orchestrator === undefined
					? []
					: [codexOrchestratorInstructions(orchestrator)],
			);
		};
		/** The Claude account it runs on now (`claudeAccounts.ts`); undefined: none managed. */
		const accountNow = (profile: AgentProfile): string | undefined =>
			profile.kind === "claude" && machine === "local"
				? options.claudeAccount?.(agentId, profile.id)
				: undefined;
		const startNow = (): HostStart => {
			const profile = profileNow();
			return { profile, account: accountNow(profile) };
		};
		/**
		 * What the running host's environment was composed from: a start of
		 * the CLI in place keeps it, so one composed from another profile or
		 * account, or a host an earlier DevHub started (not in `hostsHere`),
		 * needs a host of its own (`hostStart.ts`). Asked once the start's
		 * account is decided (`claudeLaunchEnv` may move it).
		 */
		let hostStart: HostStart = startNow();
		// Read at each start, not when the conversation is made: its
		// launch may still be under way then.
		const fresh = (): { freshHost?: true } =>
			startsAnotherHost(
				hostsHere.has(agentId) ? hostStart : undefined,
				startNow(),
			)
				? { freshHost: true }
				: {};
		const replace: ReplaceHost = async (cli, mark, why) => {
			const now = startNow();
			await replaceHost(machine, agentId, now.profile, root, cli, mark, why);
			hostStart = now;
			hostsHere.add(agentId);
		};
		/** The host as main opens it: for a conversation run here, or the engine's on another machine. */
		const mainsHost = () =>
			openedLater(async () => {
				// An Agent opened on a machine held for a sign-in has no host
				// until its start is over: its conversation waits for it.
				await untilStarted(agentId);
				const skilled = await skilledProfile();
				const directory = await stateDirectory(machine, agentId);
				return hostOn(
					new HostLink(options.machineRuntime(machine), directory),
					// Made again at each start, as at the launch: a profile that
					// now gives a key as plain text is refused, and on another
					// machine each secret's copy there is written again from the
					// store, so a restart takes a key put in it since.
					async (session) => {
						// A start after a switch of profile composes the new one.
						const profile = profileNow();
						const now = profile === opened ? skilled : await skilledProfile();
						return {
							...(await billed(
								profile,
								agentId,
								machine,
								guiAgentCli(
									skill === undefined ? now : { ...now, devhubCli: skill.cli },
									await profileProcess(
										profile,
										() => options.machineRuntime(machine),
										agentId,
									),
									session,
								),
							)),
							...fresh(),
						};
					},
					replace,
				);
			});
		const existing = registry.get(agentId);
		if (existing !== undefined) return existing;
		const engine = options.engine;
		if (engine?.available === true) {
			if (!isGuiAgentKind(opened.kind))
				throw new Error(`a ${opened.kind} Agent cannot be a GUI Agent`);
			const kind = opened.kind;
			return registry.open(agentId, () =>
				engine.open(
					agentId,
					{
						kind,
						bootId,
						cwd: root,
						clientVersion: options.clientVersion,
						resumeThreadId:
							kind === "codex"
								? codexStructuredArgs(opened.args).resumeThreadId
								: kind === "opencode"
									? resumedSession(kind, opened.args)
									: undefined,
						...(kind === "codex" &&
						codexStructuredArgs(opened.args).forkThreadId !== undefined
							? {
									forkThreadId: codexStructuredArgs(opened.args).forkThreadId,
								}
							: {}),
						started: claudeStarted(opened.args),
						hostHere: machine === "local",
						...(opened.bare ? { bare: true } : {}),
					},
					{
						prepareHost: async () => {
							await untilStarted(agentId);
							await skilledProfile();
							return {
								directory: await stateDirectory(machine, agentId),
								instructions:
									kind === "codex" ? developerInstructions() : undefined,
							};
						},
						// Asked at each start: a switch of profile is a restart.
						cli: async () => {
							const skilled = await skilledProfile();
							return {
								kind,
								command: skilled.command,
								args: [...skilled.args],
								bare: skilled.bare,
								...(skill === undefined ? {} : { devhubCli: skill.cli }),
							};
						},
						freshHost: () => fresh().freshHost === true,
						replaceHost: replace,
						processEnv: async () =>
							(
								await profileProcess(
									profileNow(),
									() => options.machineRuntime(machine),
									agentId,
								)
							).env,
						host: mainsHost,
						journal: async () => {
							await untilStarted(agentId);
							return {
								runtime: options.machineRuntime(machine),
								directory: await stateDirectory(machine, agentId),
							};
						},
						record: () => options.limitResumes.get(agentId),
						setRecord: (record) => options.limitResumes.set(agentId, record),
						held: () => options.heldMessages.get(agentId) ?? [],
						keepHeld: (records) =>
							options.heldMessages.set(
								agentId,
								records.length === 0 ? undefined : records,
							),
						instructions: () =>
							kind === "codex" && prepared
								? developerInstructions()
								: undefined,
						backend: async () =>
							kind === "claude" && machine === "local"
								? await options.claudeBackend?.(agentId)
								: undefined,
						launchEnv: (session) =>
							kind === "claude" && machine === "local"
								? options.claudeLaunchEnv?.(agentId, profileNow().id, session)
								: undefined,
					},
				),
			);
		}
		return registry.open(agentId, (publish) =>
			localHandle(
				new AgentConversation(
					mainsHost(),
					adapterFor(opened, {
						bootId,
						cwd: root,
						clientVersion: options.clientVersion,
						developerInstructions,
					}),
					publish,
					{
						settings: () => limitResumeSettingsOf(options.settings.config),
						record: {
							get: () => options.limitResumes.get(agentId),
							set: (record) => options.limitResumes.set(agentId, record),
						},
						clock: REAL_CLOCK,
					},
					{ settings: () => cacheKeepSettingsOf(options.settings.config) },
					{
						kept: options.heldMessages.get(agentId) ?? [],
						keep: async (records) => {
							options.heldMessages.set(
								agentId,
								records.length === 0 ? undefined : records,
							);
						},
					},
				),
			),
		);
	};

	// An engine given up on took its conversations with it: each is made
	// again, here, the next time it is asked for.
	options.engine?.onGaveUp(() => registry.forgetAll());

	/** Where an Agent runs and what it runs: what its sessions are read with. */
	const placeOf = (agentId: AgentId) => {
		const agent = options.model().agent(agentId);
		const workspace = options.model().workspaceForAgent(agentId);
		const machine = machineOfAgent(agentId);
		if (
			agent === undefined ||
			workspace === undefined ||
			machine === undefined
		) {
			throw new Error(`there is no running Agent ${agentId}`);
		}
		return {
			agent,
			workspace,
			machine,
			runtime: options.machineRuntime(machine),
		};
	};

	const conversations: GuiConversations = {
		registry,
		async pastSessions(agentId, scope) {
			const { agent, workspace, runtime } = placeOf(agentId);
			return listPastSessions(
				runtime,
				agent.profile,
				workspace.root,
				scope,
				(await options.listingContext?.(
					runtime,
					workspace.root,
					agent.profile.kind,
				)) ?? {},
			);
		},
		async previewSession(agentId, session, cwd) {
			const { agent, runtime } = placeOf(agentId);
			return previewPastSession(runtime, agent.profile, session, cwd);
		},
		async resume(agentId, session) {
			const conversation = await conversations.of(agentId);
			const { agent, workspace, runtime } = placeOf(agentId);
			const history =
				agent.profile.kind === "claude"
					? await claudeHistory(runtime, agent.profile, workspace.root, session)
					: [];
			await conversation.resumeSession(session, history);
		},
		async signIn(agentId, server) {
			const conversation = await conversations.of(agentId);
			const { agent, workspace, runtime } = placeOf(agentId);
			const running = signIns.get(agentId);
			if (running?.state.phase === "running") {
				throw new ConversationRefused(
					`${running.server} へのサインインがまだ続いています。先に取り消してください。`,
				);
			}
			const listed = conversation
				.facts()
				.mcpServers?.find((each) => each.name === server);
			if (listed === undefined || !listed.actions.includes("sign-in")) {
				throw new ConversationRefused(
					`${agent.displayName} はいま ${server} という MCP サーバーへのサインインを出していません。`,
				);
			}
			// Declared before it is made: the run shows itself as it starts,
			// and a run that is no longer the Agent's shows nothing.
			let run: McpSignInRun | undefined = undefined;
			const started = await profileProcess(agent.profile, () => runtime);
			run = new McpSignInRun({
				machine: runtime,
				program: agent.profile.command,
				env: {
					...(await agentShellEnvironment(agent.profile.kind, () => runtime)),
					...started.env,
				},
				secrets: started.secrets,
				cwd: workspace.root,
				server,
				show: (signIn) => {
					if (run === undefined || signIns.get(agentId) === run)
						void conversation.showSignIn(signIn);
				},
				// Signed in: the server is connected again with the new
				// credentials, and asked about afresh once it is.
				signedIn: async () => {
					await conversation.command({
						kind: "mcp",
						request: { action: "reconnect", server },
					});
				},
			});
			signIns.set(agentId, run);
		},
		async signInInput(agentId, text) {
			const run = signIns.get(agentId);
			if (run === undefined) {
				throw new ConversationRefused(
					"動いている MCP サインインはありません。",
				);
			}
			run.input(text);
		},
		async cancelSignIn(agentId) {
			signIns.get(agentId)?.cancel();
		},
		async dismissSignIn(agentId) {
			const run = signIns.get(agentId);
			if (run === undefined) return;
			if (run.state.phase === "running") {
				throw new ConversationRefused(
					`${run.server} へのサインインがまだ続いています。先に取り消してください。`,
				);
			}
			signIns.delete(agentId);
			await (await conversations.of(agentId)).showSignIn(undefined);
		},
		async session(agentId) {
			const conversation = await conversations.of(agentId);
			return conversation.facts().sessionId;
		},
		async of(agentId) {
			const agent = options.model().agent(agentId);
			if (agent === undefined) throw new Error(`there is no Agent ${agentId}`);
			if (agent.presentation !== "gui") {
				throw new Error(
					`${agent.displayName} is a terminal Agent, so it has no conversation`,
				);
			}
			// Its conversation went with its ending, and its host files with
			// it: a new one would follow files that are gone, and nothing
			// would end it again.
			if (ended.has(agentId) || endings.has(agentId)) {
				throw new ConversationStopped(
					`${agent.displayName} は終了したため、表示する会話はありません。`,
				);
			}
			const machine = machineOfAgent(agentId);
			const workspace = options.model().workspaceForAgent(agentId);
			if (machine === undefined || workspace === undefined) {
				throw new Error(
					`the Workspace ${agent.displayName} belongs to is no longer open`,
				);
			}
			return conversationOn(machine, agentId, agent.profile, workspace.root);
		},
	};

	/**
	 * A GUI Agent is over: stop following it, say how it ended unless DevHub
	 * ended it, and take its host files away.
	 *
	 * What is said goes app-wide, because the Agent's row is on its way out and
	 * there is nowhere else to say it. A failure to read the ending, or to
	 * remove the files, is said the same way and does not hold the exit up: the
	 * Agent is gone either way, and a row kept for a directory would be a row
	 * for nothing. The one exception is the machine not answering the read
	 * (`read_failed`): its ending is still there to tell, so the files are
	 * kept and the next round ends it again. Files already gone are not such a failure: there is no
	 * ending to read and nothing new to say (`endOnce`).
	 *
	 * Once per Agent: a second asker waits for the ending under way
	 * (`endings`), and one after it is over finds it over (`ended`).
	 */
	const endConversation = (
		machine: RuntimeId,
		agentId: AgentId,
		name: string,
		kind: string,
	): Promise<void> => {
		if (ended.has(agentId)) return Promise.resolve();
		const under = endings.get(agentId);
		if (under !== undefined) return under;
		// Over only once it got to the end: one that failed on the way (a
		// machine that did not answer the read) is tried again next time.
		const ending = endOnce(machine, agentId, name, kind)
			.then(() => {
				ended.add(agentId);
			})
			.finally(() => {
				endings.delete(agentId);
			});
		endings.set(agentId, ending);
		return ending;
	};

	/** The one ending of a GUI Agent (`endConversation`, which makes sure it is one). */
	const endOnce = async (
		machine: RuntimeId,
		agentId: AgentId,
		name: string,
		kind: string,
	): Promise<void> => {
		await registry.close(agentId);
		trustOutcomes.delete(agentId);
		hostsHere.delete(agentId);
		signIns.get(agentId)?.cancel();
		signIns.delete(agentId);
		const runtime = options.machineRuntime(machine);
		const directory = await stateDirectory(machine, agentId);
		if (!stopping.has(agentId)) {
			try {
				const ending = await new HostLink(runtime, directory).ending();
				if (wantedTerminal(ending)) {
					// The GUI host runs its CLI with no terminal, by design: a
					// CLI that asked for one was started the wrong way, which is
					// DevHub's own bug, not the Agent's ending.
					const bug = `DevHub started the ${kind} of “${name}” without a terminal, on its interactive path, which needs one. This is a bug in DevHub, not in the Agent${said(ending.stderrTail)}`;
					console.error(`[devhub] ${agentId}: ${bug}`);
					options.report({
						summary: `「${name}」を正しく起動できませんでした。`,
						technical: bug,
					});
				} else {
					const ended = endingSaid(name, kind, ending);
					if (ended !== undefined) options.report(ended);
				}
			} catch (failure: unknown) {
				// The machine not answering the read, or refusing it while its
				// sign-in stands, is tried again next time, files and all
				// (`endConversation`): it has an ending to tell.
				if (
					!(failure instanceof HostLinkFailure) ||
					failure.code === "read_failed" ||
					failure.code === "sign_in_failed"
				)
					throw failure;
				// No files to read is no ending to tell, and not news: DevHub
				// removes them as an ending's last step, so files gone with the
				// session are, all but always, an ending that was over before —
				// a DevHub that quit between its Stop removing them and the Stop
				// being written down. Files that went under a running Agent (a
				// host that cleaned them, a path that moved) were said on its
				// pane while it ran (`stateMissing` in `hostLink.ts`).
				if (failure.code === "state_missing") {
					console.info(
						`[devhub] the host files of GUI Agent ${agentId} were already gone when it ended: ${failure.message}`,
					);
				} else if (failure.code === "host_running") {
					// Its host runs on: whatever read the Agent as ended was
					// wrong, and the files are the running host's, never removed
					// under it.
					options.report({
						summary: `「${name}」は終了したと判定されましたが、まだ動いているため、そのままにしました。`,
						technical: failure.message,
					});
					return;
				} else {
					options.report({
						summary: `「${name}」が終了した理由を読み取れませんでした。`,
						technical: failure.message,
					});
				}
			}
		}
		try {
			await runtime.removeTree(directory);
		} catch (failure: unknown) {
			options.report({
				summary: `終了した「${name}」の作業ファイルを削除できませんでした。`,
				technical: `${directory}${runtime.where}: ${failureText(failure)}`,
			});
		}
	};

	/**
	 * Start a host in the place of a GUI Agent's, which cannot start its CLI
	 * again itself (`ReplaceHost`; "Replacing a host" in `hostScript.ts`): in
	 * the same pane, state directory and journal, under the launch's own
	 * composition of the session command, running `cli`. tmux closes the old
	 * pane's terminal as it starts the new host, so the old host and its CLI
	 * are stopped by the handle DevHub has on the pane; a pid is signalled
	 * only where the system names the process as that host's (`identified`).
	 * Said in the log, with what was found and done: the person asked for a
	 * CLI started again and gets one, so there is nothing for them to do.
	 */
	const replaceHost = async (
		machine: RuntimeId,
		agentId: AgentId,
		profile: AgentProfile,
		root: string,
		cli: RestartedCli,
		mark: readonly string[],
		why: string,
	): Promise<void> => {
		const workspace = options.model().workspaceForAgent(agentId);
		if (workspace === undefined)
			throw new Error(`there is no running Agent ${agentId}`);
		const runtime = options.machineRuntime(machine);
		const directory = await stateDirectory(machine, agentId);
		// Composed before anything is touched: a profile that is refused now
		// (a key given as plain text) leaves the running host as it is.
		const started = await profileProcess(profile, () => runtime, agentId);
		const shell = await agentShellEnvironment(profile.kind, () => runtime);
		const command = withContext(
			withEnvironment(
				hostSessionCommand(
					directory,
					underShell(
						{ file: cli.file, args: cli.args, env: cli.env ?? started.env },
						shell,
					),
					started.secrets,
				),
				options.sshEnvironment?.(machine, agentId),
			),
			options.sessionContext?.(agentId),
		);
		const link = new HostLink(runtime, directory);
		/**
		 * No host in its place: said to the person here, once, for whoever
		 * needed the CLI started, and thrown on as that sentence.
		 */
		const notReplaced = (failure: unknown): HostLinkFailure => {
			const summary = hostNotReplacedSummary(agentName(agentId));
			const technical = `the Agent host in ${directory}${runtime.where} cannot start its CLI again (${why}), and DevHub could not start a host in its place: ${failureText(failure)}`;
			console.warn(`[devhub] agent ${agentId}: ${withoutLinks(technical)}`);
			options.report({ summary, detail: HOST_NOT_REPLACED_ADVICE, technical });
			return new HostLinkFailure(
				"not_replaced",
				`${summary}${HOST_NOT_REPLACED_ADVICE}`,
				undefined,
				{ cause: failure },
			);
		};
		let found: Awaited<ReturnType<HostLink["beginReplacement"]>>;
		try {
			found = await link.beginReplacement(mark);
		} catch (failure: unknown) {
			// A host that ended meanwhile is the Agent's ending, as it is for
			// a restart in place.
			if (failure instanceof HostLinkFailure && failure.code === "host_gone")
				throw failure;
			throw notReplaced(failure);
		}
		console.warn(
			`[devhub] agent ${agentId}: its host cannot start its CLI again (${withoutLinks(why)}). ${
				found === "identified"
					? "The process at its recorded pid is this Agent's host: the host started in its place stops it and what it started before it starts the CLI."
					: "The process at its recorded pid is not this Agent's host, so no process is signalled."
			} DevHub closes its pane, drops its records and starts a host in its place on the same session.`,
		);
		try {
			await sessions.respawn({
				machine,
				agentId,
				workspaceId: workspace.id,
				root,
				command,
				runs: "host",
			});
		} catch (failure: unknown) {
			await link.abandonReplacement().catch((left: unknown) => {
				console.warn(
					`[devhub] agent ${agentId}: the replacement of its host could not be taken back: ${withoutLinks(failureText(left))}`,
				);
			});
			throw notReplaced(failure);
		}
		console.info(
			`[devhub] agent ${agentId}: a host was started in the place of the one that could not start its CLI again`,
		);
	};

	/** Stop an Agent's session; a GUI Agent's conversation and host files go with it. */
	const stopAgent = async (
		machine: RuntimeId,
		agentId: AgentId,
	): Promise<void> => {
		// Not started: there is no session to stop, and its machine — held
		// for a sign-in, as like as not — is not asked. The session its start
		// may still make is stopped once made (`follow`).
		if (starts.delete(agentId)) {
			await registry.close(agentId);
			return;
		}
		const agent = options.model().agent(agentId);
		const gui = agent?.presentation === "gui";
		if (gui) stopping.set(agentId, (stopping.get(agentId) ?? 0) + 1);
		try {
			await sessions.terminate(machine, agentId);
			if (gui) {
				await endConversation(
					machine,
					agentId,
					agent!.displayName,
					agent!.profile.kind,
				);
			}
		} finally {
			if (gui) {
				const left = (stopping.get(agentId) ?? 1) - 1;
				if (left > 0) stopping.set(agentId, left);
				else stopping.delete(agentId);
			}
		}
	};
	/**
	 * The machine an Agent is on, from the model.
	 *
	 * Never remembered beside the Agent: a Workspace can be relocated, and a
	 * cached machine would be a second answer to "where does this run" with no
	 * way to tell which of the two had gone stale.
	 */
	const machineOfAgent = (agentId: AgentId): RuntimeId | undefined => {
		const workspace = options.model().workspaceForAgent(agentId);
		return workspace ? options.machineOf(workspace.id) : undefined;
	};
	const signInOf = options.signInOf ?? (() => undefined);
	/**
	 * The Agents the person opened whose start did not finish before their
	 * machine came to be held for a Tailscale sign-in — or that failed after
	 * that. Each is in the model from the moment it was opened, so its pane is
	 * on screen at once and says what it waits on (`startObservation`); its
	 * start goes on underneath, and is over once its session is there. A
	 * round leaves each out of its exits: there is no session to find yet.
	 */
	const starts = new Map<AgentId, AgentStart>();
	/** Run `entry`'s start, and keep what became of it. */
	const follow = (
		agentId: AgentId,
		entry: AgentStart,
		running: Promise<void>,
	): void => {
		entry.running = running;
		entry.failure = undefined;
		running.then(
			() => {
				if (starts.get(agentId) !== entry) {
					// Closed while it started: the session it made is nobody's.
					void sessions
						.terminate(entry.machine, agentId)
						.catch((failure: unknown) => {
							options.report({
								summary:
									"起動中に閉じたエージェントのセッションを停止できませんでした。",
								technical: failureText(failure),
							});
						});
					return;
				}
				starts.delete(agentId);
				entry.markStarted();
				options.startChanged?.(agentId, entry.machine);
			},
			(failure: unknown) => {
				if (starts.get(agentId) !== entry) return;
				entry.running = undefined;
				entry.failure = failure;
				console.warn(
					`[devhub] agent ${agentId} did not start on ${entry.machine}: ${withoutLinks(failureText(failure))}`,
				);
				options.startChanged?.(agentId, entry.machine);
			},
		);
	};
	/** Resolves once `agentId` has started; at once for one that has. */
	const untilStarted = (agentId: AgentId): Promise<void> =>
		starts.get(agentId)?.started ?? Promise.resolve();
	/**
	 * What the pane of an Agent on a held machine says: the sign-in, where
	 * to make it, and — for one that has not started — that it starts once
	 * the machine is there.
	 */
	const machineSignInFailure = (
		signIn: TailscaleSignIn,
		notStarted: boolean,
	): AgentFailure => {
		const then = notStarted
			? `DevHub starts this Agent on ${signIn.host} once it can connect.`
			: `DevHub follows this Agent on ${signIn.host} again once it can connect.`;
		return signIn.kind === "waiting"
			? {
					code: "machine_sign_in",
					detail: `Sign in to Tailscale for ${signIn.host}. ${then}`,
					signIn: {
						state: "waiting",
						host: signIn.host,
						...(signIn.url === undefined ? {} : { url: signIn.url }),
					},
					...(notStarted ? { notStarted: true as const } : {}),
				}
			: {
					code: "machine_sign_in",
					detail: `The Tailscale sign-in for ${signIn.host} did not finish (${withoutLinks(signIn.reason)}). Retry signs in again. ${then}`,
					signIn: {
						state: "failed",
						host: signIn.host,
						reason: withoutLinks(signIn.reason),
					},
					...(notStarted ? { notStarted: true as const } : {}),
				};
	};
	/**
	 * What a round reads of an Agent that has not started, without asking
	 * its machine for anything: its machine's sign-in, or why its start
	 * failed. Nothing while it starts on a machine that is not held.
	 */
	const startObservation = (
		agentId: AgentId,
		machine: RuntimeId,
	): AgentFailure | undefined => {
		const entry = starts.get(agentId);
		const signIn = signInOf(machine);
		if (signIn !== undefined)
			return machineSignInFailure(signIn, entry !== undefined);
		if (entry === undefined || entry.running !== undefined) return undefined;
		const refusal = portRefusal(entry.failure);
		return {
			code: refusal.code,
			detail: refusal.detail ?? failureText(entry.failure),
			notStarted: true,
		};
	};
	const detector = new AgentStatusDetector();
	const activity = new AgentActivityReader();
	const injections = new AgentInjectionQueue(options.injections);
	// Which Agents have written something since the last round. Without it
	// every round read every Agent's screen, whether or not there was anything
	// new on it — see `agent/screenFreshness.ts`.
	const freshness = new AgentScreenFreshness();
	/**
	 * Each Agent's activity marker as the last round found it.
	 *
	 * A round is one tmux invocation now, so the screens it reads have to be
	 * named before it runs, and the only markers that exist by then are the
	 * previous round's. An Agent that writes is therefore read one round late —
	 * 300 ms — which is the whole price of the batch. An Agent with no entry
	 * here has never been listed, and is not asked about until it has been:
	 * capturing a session that does not exist yet would end tmux's queue and
	 * cost every Agent behind it in the batch its screen.
	 */
	const lastMarkers = new Map<string, string | undefined>();

	/**
	 * Each machine's last listing, with what its PTY stream had said when it
	 * was taken (`ptysHeard`), and whether its terminal Agents were still:
	 * their activity the same as in the listing before it. A round reads the
	 * kept listing instead of asking tmux while the stream has said nothing
	 * since and nothing was writing; a terminal Agent that writes is asked
	 * about every round, as before, until a listing finds it still.
	 */
	const keptListings = new Map<
		RuntimeId,
		{
			readonly heard: number | undefined;
			readonly round: Awaited<ReturnType<typeof sessions.round>>;
			readonly still: boolean;
		}
	>();
	const keepListing = (
		machine: RuntimeId,
		heard: number | undefined,
		round: Awaited<ReturnType<typeof sessions.round>>,
		asked: ReadonlyMap<AgentId, { readonly presentation: AgentPresentation }>,
	) => {
		const before = keptListings.get(machine)?.round.live;
		const activityOf = (
			live: readonly { readonly agentId: string; readonly activity?: string }[],
			id: string,
		) => live.find((one) => one.agentId === id)?.activity;
		const still =
			before !== undefined &&
			[...asked].every(
				([id, about]) =>
					about.presentation !== "tui" ||
					activityOf(round.live, id) === activityOf(before, id),
			);
		keptListings.set(machine, { heard, round, still });
		options.ptysListed?.(
			machine,
			round.live.map((one) => one.agentId),
		);
	};

	/**
	 * A round's reading of an Agent its machine was not asked about: what it
	 * read last, and `failure` on its pane.
	 */
	const standingObservation = (agentId: AgentId, failure: AgentFailure) => {
		const status = options.model().agent(agentId)?.status ?? "unknown";
		return {
			agentId,
			status,
			activity: undefined,
			runtimeHealth: "unavailable" as const,
			injection: injections.state(agentId, status, undefined),
			failure,
		};
	};
	/**
	 * The round of a machine held for a Tailscale sign-in: no Agent of it
	 * ended, and each of their panes says the sign-in. Its GUI Agents' links
	 * are followed again, as on a round the machine failed, so each
	 * conversation goes on by itself once the machine is there.
	 */
	const heldRound = (
		asked: ReadonlyMap<AgentId, { readonly presentation: AgentPresentation }>,
		signIn: TailscaleSignIn,
	): AgentReconciliation => {
		const observations = [];
		for (const [id, about] of asked) {
			if (options.model().workspaceForAgent(id) === undefined) continue;
			if (about.presentation === "gui" && !starts.has(id))
				registry.get(id)?.reattach();
			observations.push(
				standingObservation(id, machineSignInFailure(signIn, starts.has(id))),
			);
		}
		return { observations, exited: [] };
	};
	/**
	 * The launch's own steps, from the profile on: what a start that waited
	 * on its machine runs again when the person asks (`retryStart`).
	 *
	 * A profile resolved while its machine was held for a sign-in is the
	 * configured command, not yet looked up there (`AppController.profileOn`):
	 * it is looked up here, on the machine, as the launch would have.
	 */
	const startAgent = async (
		machine: RuntimeId,
		workspaceId: WorkspaceId,
		agentId: AgentId,
		configured: AgentProfile,
		presentation: AgentPresentation,
		workspaceRoot: string,
		name: string,
	): Promise<void> => {
		const profile =
			options.locateProfile === undefined
				? configured
				: await options.locateProfile(machine, configured);
		// The profile as its program's environment, its secrets where
		// the machine's reader finds them — refused here, in DevHub's
		// words, before anything is made for it.
		const started = await profileProcess(
			profile,
			() => options.machineRuntime(machine),
			agentId,
		);
		if (profile.bare && presentation !== "gui")
			throw new Error(
				`${profile.displayName} is a bare profile: its Agents run in DevHub's conversation view (GUI) only`,
			);
		const devhubSkill = profile.bare
			? undefined
			: await options.devhubSkill?.(machine);
		const skilled = profile.bare
			? profile
			: withOrchestratorSkill(
					withDevhubSkill(profile, devhubSkill),
					options.orchestratorSkill?.(machine, agentId),
				);
		// Claude Code's shell, decided on the Agent's machine before
		// anything is made for it: a host with no bash or zsh refuses here,
		// in DevHub's words, rather than in the CLI's inside the session.
		const shell = await agentShellEnvironment(profile.kind, () =>
			options.machineRuntime(machine),
		);
		const cli = underShell(
			terminalCommand(profile, started, skilled.args),
			shell,
		);
		// The one place the two presentations differ at launch: a GUI
		// Agent's session runs its CLI under the host, in structured mode.
		// Everything else about the session — its markers, its tmux, its
		// Stop — is the same session.
		let command = cli;
		if (presentation === "gui") {
			// Trust before anything of the CLI runs: the session starts it,
			// and it connects the project's servers as it starts.
			const trusted = profile.bare
				? skilled
				: withProjectTrust(
						skilled,
						await trustFor(agentId, name, machine, workspaceRoot, profile),
					);
			const runtime = options.machineRuntime(machine);
			const directory = await stateDirectory(machine, agentId);
			await runtime.makeDirectory(directory);
			// Claude prints nothing of a resumed session's past, so DevHub
			// reads it from the session's file and puts it first in the
			// journal (`resume.ts`); Codex answers `thread/resume` with it.
			const resumed = resumedSession(profile.kind, profile.args);
			if (profile.kind === "claude" && resumed !== undefined) {
				await seedJournal(
					runtime,
					directory,
					await claudeHistory(runtime, profile, workspaceRoot, resumed),
				);
			}
			// A new Claude session starts on the SDK backend while the
			// subscription's window is full (`claudeBilling.ts`).
			if (profile.kind === "claude" && machine === "local")
				options.startsOnApi?.(agentId);
			command = hostSessionCommand(
				directory,
				underShell(
					await billed(
						profile,
						agentId,
						machine,
						guiAgentCli(
							devhubSkill === undefined
								? trusted
								: { ...trusted, devhubCli: devhubSkill.cli },
							started,
						),
					),
					shell,
				),
				started.secrets,
			);
		}
		await sessions.launch({
			machine,
			agentId,
			workspaceId,
			root: workspaceRoot,
			command: withContext(
				withEnvironment(command, options.sshEnvironment?.(machine, agentId)),
				options.sessionContext?.(agentId),
			),
			runs: presentation === "gui" ? "host" : "cli",
		});
		if (presentation === "gui") hostsHere.add(agentId);
	};

	registerAgentAdapter({
		async launch(
			workspaceId: WorkspaceId,
			agentId: AgentId,
			profile: AgentProfile,
			presentation: AgentPresentation,
			workspaceRoot: string,
			name: string,
		): Promise<AgentLaunchResult> {
			try {
				const machine = options.machineOf(workspaceId);
				if (machine === undefined) {
					throw new Error(
						"the Workspace this Agent belongs to is no longer open",
					);
				}
				const run = () =>
					startAgent(
						machine,
						workspaceId,
						agentId,
						profile,
						presentation,
						workspaceRoot,
						name,
					);
				const running = run();
				// The person opened it: its pane is on screen at once, whatever
				// its machine is waiting on. A machine held for a Tailscale
				// sign-in has the Agent in the model now, its pane saying the
				// sign-in, and its start going on underneath.
				const race = await untilSignInStands(machine, signInOf, running);
				if (race.kind === "held") {
					let markStarted = () => {};
					const started = new Promise<void>((resolve) => {
						markStarted = resolve;
					});
					const entry: AgentStart = {
						machine,
						run,
						running: undefined,
						failure: undefined,
						started,
						markStarted,
					};
					starts.set(agentId, entry);
					follow(agentId, entry, running);
				}
				return { kind: "started" };
			} catch (failure: unknown) {
				// The model needs to know no Agent is running, so this stays a
				// `failed` result rather than a throw — the row has to be
				// retryable rather than pretending.
				//
				// What it says is `portRefusal`'s answer, the same translation
				// every other Agent operation's failure goes through. It used to
				// be a flat "runtime_unavailable" plus a stringified message, so
				// a session conflict, a timeout and a tmux that is genuinely not
				// there all reached the person as "the agent runtime is
				// unavailable" — which sent every one of them to look at a tmux
				// that was answering.
				const refusal = portRefusal(failure);
				return {
					kind: "failed",
					code: refusal.code,
					...(refusal.detail === undefined
						? {
								detail: failureText(failure),
							}
						: { detail: refusal.detail }),
				};
			}
		},

		stop: (agentId) => terminate(stopAgent, machineOfAgent(agentId), agentId),
		terminate: (agentId) =>
			terminate(stopAgent, machineOfAgent(agentId), agentId),

		/**
		 * One round: the socket's Agent sessions, matched against the model's.
		 *
		 * There is a single source of truth and it is `list-sessions`. An id it
		 * carries is an Agent whose command is still running, because tmux
		 * destroys the session when that command exits; an id the model has and
		 * the list does not is an Agent that ended. The only exception is an
		 * Agent whose launch has not returned yet, which is a snapshot taken
		 * early rather than a process that is gone.
		 */
		async reconcile(
			machine: RuntimeId,
			agentId?: AgentId,
		): Promise<AgentReconciliation> {
			const health: RuntimeHealth = (await sessions.availableOn(machine))
				? "healthy"
				: "unavailable";
			// The Agents this round is *about*, read before the socket is asked.
			//
			// This order is the whole of the exit rule's correctness. A round
			// that listed sessions first and then read the model would judge an
			// Agent launched in between against a list taken before it existed,
			// and report a running Agent as ended — which is exactly what it did
			// until this line moved. An Agent that appears after the list is
			// simply not this round's business.
			const asked = new Map<
				AgentId,
				{
					workspaceId: WorkspaceId;
					kind: AgentProfile["kind"];
					profile: AgentProfile;
					presentation: AgentPresentation;
					name: string;
					root: string;
				}
			>();
			for (const workspace of options.model().workspaces) {
				// One round is about one machine. A round that judged every
				// Agent against one machine's session list would report every
				// Agent on the other machine as ended — the list is complete for
				// the server it came from and says nothing about any other.
				if (options.machineOf(workspace.id) !== machine) continue;
				for (const agent of workspace.agents) {
					if (agentId !== undefined && agent.id !== agentId) continue;
					asked.set(agent.id, {
						workspaceId: workspace.id,
						kind: agent.profile.kind,
						profile: agent.profile,
						presentation: agent.presentation,
						name: agent.displayName,
						root: workspace.root,
					});
				}
			}
			// The Agents not started yet, read with the rest of what the round
			// is about: one that starts while the socket is asked is not this
			// round's to call ended.
			const notStarted = new Set(
				[...asked.keys()].filter((id) => starts.has(id)),
			);
			// A machine held for a Tailscale sign-in is asked nothing: each of
			// its Agents' panes says the sign-in, and where to make it.
			const standing = signInOf(machine);
			if (standing !== undefined) return heldRound(asked, standing);
			// Which screens this round will read, decided before it runs.
			//
			// The listing and the captures are one tmux invocation, so the
			// question "has this Agent written since its screen was last read"
			// has to be answered from what the last round saw. `shouldCapture`
			// is unchanged and does the deciding; all that is new is which
			// round's markers it is given.
			// A GUI Agent has no screen to read: its pane is its host's.
			const captureIds = [...asked]
				.filter(([, about]) => about.presentation === "tui")
				.map(([id]) => id)
				.filter(
					(id) =>
						lastMarkers.has(id) &&
						freshness.shouldCapture(id, lastMarkers.get(id)),
				);
			// The listing carries each Agent's activity marker, so this is both
			// "which Agents are alive" and "which of them have written
			// anything" — one answer, from one command, as it has to be: two
			// listings would be two moments, and an Agent could be alive in one
			// and gone in the other.
			let round: Awaited<ReturnType<typeof sessions.round>>;
			// What the machine's PTY stream has said since the listing kept
			// for it, read before anything is asked (as the model is): a
			// listing taken after this reading is never older than it.
			const heard = options.ptysHeard?.(machine);
			const kept = keptListings.get(machine);
			const roundCancel = new CancellationToken();
			if (
				kept !== undefined &&
				heard !== undefined &&
				kept.heard === heard &&
				kept.still &&
				captureIds.length === 0 &&
				[...asked.keys()].every(
					(id) =>
						notStarted.has(id) ||
						(!sessions.isLaunching(id) &&
							kept.round.live.some((one) => one.agentId === id)),
				)
			) {
				// Nothing on the machine can have changed since that listing:
				// the stream says every window added or closed, every program
				// that ended and every pane that wrote (`machineStream.ts`),
				// and nothing has; no screen is due; every Agent asked about
				// was in it. An Agent is never called ended from a kept
				// listing — one missing from it is asked about. No screen is
				// read again from it either.
				round = { live: kept.round.live, screens: new Map() };
			} else
				try {
					// Not waited on in silence either: a machine that comes to be
					// held while the round asks it is said as held, now.
					const race = await untilSignInStands(
						machine,
						signInOf,
						sessions.round(machine, captureIds, roundCancel),
					);
					if (race.kind === "held") {
						roundCancel.cancel();
						return heldRound(asked, race.signIn);
					}
					round = race.value;
					keepListing(machine, heard, round, asked);
				} catch (failure: unknown) {
					// A machine that failed the listing fails it for every Agent on
					// it, and the round says so on the machine. Its GUI Agents' links
					// are still followed again — the round is their clock — so that
					// each pane says what keeps it from its host (a sign-in that
					// stands, a host out of reach), is given up on as any lost link
					// is, and follows on by itself once the machine answers.
					for (const [id, about] of asked) {
						if (about.presentation === "gui") registry.get(id)?.reattach();
					}
					throw failure;
				}
			const listed = round.live;
			const live = new Set(listed.map((one) => one.agentId));
			const markers = new Map(
				listed.map((one) => [one.agentId, one.activity] as const),
			);
			lastMarkers.clear();
			for (const [id, marker] of markers) lastMarkers.set(id, marker);
			const observations: {
				agentId: AgentId;
				status: AgentStatus;
				runtimeHealth: RuntimeHealth;
				activity: string | undefined;
				promptCache?: PromptCache | undefined;
				maintenance?: boolean;
				groupTurn?: true;
				asleep?: true;
				contextKey?: string;
				runs?: SessionRuns;
				permission?: PermissionAsk;
				question?: QuestionAsk;
				injection: AgentInjection;
				failure: AgentFailure | undefined;
			}[] = [];
			const exited: AgentId[] = [];
			for (const [id, about] of asked) {
				// And read the model again at the end: an Agent that went away
				// while the screens were being captured is news the model already
				// has, and reporting it back would name an Agent it cannot find.
				if (options.model().workspaceForAgent(id) === undefined) continue;
				if (notStarted.has(id)) {
					const failure = startObservation(id, machine);
					if (failure !== undefined)
						observations.push(standingObservation(id, failure));
					continue;
				}
				if (!live.has(id)) {
					if (sessions.isLaunching(id)) continue;
					detector.forget(id);
					activity.forget(id);
					freshness.forget(id);
					// An Agent that ended takes with it anything it was never
					// told. That is the one delivery failure nothing can retry,
					// so it is said out loud rather than dropped in silence.
					for (const undelivered of injections.forget(id)) {
						console.error(
							`[devhub] agent ${id} ended with text never delivered (${undelivered.state}): ${undelivered.text.slice(0, 120)}`,
						);
					}
					if (about.presentation === "gui") {
						await endConversation(machine, id, about.name, about.kind);
					}
					exited.push(id);
					continue;
				}
				// The two presentations are read from two places — a screen, a
				// conversation — into the one reading the round reports, and
				// deliver to two places through the one queue and gate.
				let reading: {
					readonly status: AgentStatus;
					readonly activity: string | undefined;
					readonly promptCache?: PromptCache | undefined;
					readonly maintenance?: boolean;
					readonly groupTurn?: true;
					readonly asleep?: true;
					readonly contextKey?: string;
					readonly runs?: SessionRuns;
					readonly permission?: PermissionAsk;
					readonly question?: QuestionAsk;
					readonly limitStop?: AgentLimitStop;
					readonly stop?: AgentStop;
					readonly lastTurn?: TurnOutcome;
					readonly failure: AgentFailure | undefined;
				};
				let send: (due: DueInjection) => Promise<Delivered>;
				/** What the conversation says of DevHub's words, read with `reading`. */
				let conversationNow: ConversationNow | undefined;
				if (about.presentation === "gui") {
					const conversation = conversationOn(
						machine,
						id,
						about.profile,
						about.root,
					);
					// Once a round, and only here: the round is the clock.
					conversation.reattach();
					if (about.kind === "codex") options.engine?.instructionsChanged(id);
					// One reading for the round, so what it hands on agrees.
					const facts = conversation.facts();
					reading = facts.observation;
					conversationNow = {
						written: facts.written,
						sending: facts.sending,
						...(facts.silentSince === undefined
							? {}
							: { silentSince: facts.silentSince }),
					};
					if (about.kind === "claude")
						options.observeBilling?.({
							agentId: id,
							name: about.name,
							status: reading.status,
							machine,
							session: facts.sessionId,
							limitStop: facts.observation.limitStop,
							creditStop: facts.observation.creditStop === true,
							profile: about.profile.id,
						});
					send = async ({ text, origin, interrupts, pictures }) => {
						// The person's pictures, read now: one gone fails the send,
						// which keeps it queued and says why on the row.
						const images = pictures.map(readPersonPicture);
						if (interrupts) await conversation.command({ kind: "interrupt" });
						const receipt = await conversation.command({
							kind: "send",
							text,
							images,
							origin,
						});
						return { kind: "written", written: receipt.written };
					};
				} else {
					reading = {
						...observe(
							detector,
							activity,
							freshness,
							markers.get(id),
							round.screens.get(id),
							id,
							about.kind,
						),
						failure: undefined,
					};
					// A terminal Agent's prompt has no place to say who sent it, nor
					// image blocks: the person's pictures are named by their paths
					// on this Mac, for it to open — which only one on this Mac can.
					send = async ({ text, interrupts, pictures }) => {
						if (pictures.length > 0 && machine !== "local")
							throw new Error(
								`a terminal agent on ${machine} cannot be shown the person's pictures: they are kept on this Mac (${pictures.join(", ")}). Continue it in the GUI to send them.`,
							);
						await sessions.inject(
							machine,
							id,
							picturesByPath(text, pictures),
							interrupts,
						);
						return { kind: "terminal" };
					};
				}
				// The send happens here, on the reading this round settled on,
				// because this is the only place that knows the Agent is idle
				// *now*. A queue that decided on its own clock would be acting
				// on a status that was true when it was last told about it.
				await deliver(injections, id, reading.status, send);
				// The reading was taken before the send: the words just written
				// are in flight past what it read (`inFlight`, off the receipt),
				// so no reader takes the idle prompt it was read at for a turn
				// over (seen in simulated use: a fork closed as done in the round
				// that typed its first message; stalled right after the nag).
				const status = reading.status;
				observations.push({
					agentId: id,
					status,
					activity: reading.activity,
					...(reading.promptCache === undefined
						? {}
						: { promptCache: reading.promptCache }),
					...(reading.maintenance === true ? { maintenance: true } : {}),
					...(reading.groupTurn === true ? { groupTurn: true as const } : {}),
					...(reading.asleep === true ? { asleep: true as const } : {}),
					...(reading.contextKey === undefined
						? {}
						: { contextKey: reading.contextKey }),
					...(reading.runs === undefined ? {} : { runs: reading.runs }),
					...(reading.permission === undefined
						? {}
						: { permission: reading.permission }),
					...(reading.question === undefined
						? {}
						: { question: reading.question }),
					...(reading.limitStop === undefined
						? {}
						: { limitStop: reading.limitStop }),
					...(reading.stop === undefined ? {} : { stop: reading.stop }),
					...(reading.lastTurn === undefined
						? {}
						: { lastTurn: reading.lastTurn }),
					runtimeHealth: health,
					injection: injections.state(id, status, conversationNow),
					failure: reading.failure,
				});
			}
			return { observations, exited };
		},

		queueInjection(
			agentId: AgentId,
			text: string,
			origin: InjectedOrigin,
			review: boolean,
			interrupts = false,
			settled?: (sent: boolean) => void,
			pictures?: readonly string[],
			delivered?: (result: DeliveryResult) => void,
		): string {
			const id = randomUUID();
			// Which state it starts in is the whole of what a caller varies. There
			// is no second path for "send this one straight away": both kinds of
			// intent go into the same queue and through the same gate, and one of
			// them has already cleared the first half of it.
			injections.queue(agentId, {
				id,
				text,
				origin,
				state: review ? "pending-review" : "confirmed",
				interrupts,
				...(settled === undefined ? {} : { settled }),
				...(delivered === undefined ? {} : { delivered }),
				...(pictures === undefined || pictures.length === 0
					? {}
					: { pictures }),
			});
			return id;
		},

		confirmInjection(
			agentId: AgentId,
			injectionId: string,
			text: string,
		): boolean {
			return injections.confirm(agentId, injectionId, text);
		},

		cancelInjection(agentId: AgentId, injectionId: string): boolean {
			return injections.cancel(agentId, injectionId);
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
			if (machine === undefined) return;
			for (const agent of workspace.agents) {
				await stopAgent(machine, agent.id);
			}
		},
	});

	const terminalSessionOf = async (agentId: AgentId): Promise<string> => {
		const { agent, workspace, machine, runtime } = placeOf(agentId);
		if (agent.presentation !== "tui") {
			throw new Error(`${agent.displayName} is not a terminal Agent`);
		}
		// Found from the Agent's own processes, so another terminal of the same
		// CLI in the Workspace is never taken for it. Looked for again on every
		// ask; a refusal says what was in the pane, and is logged too, so a
		// "Continue in GUI" that once could not tell says why afterwards.
		try {
			return await terminalSession(
				runtime,
				agent.profile,
				await sessions.panePid(machine, agentId),
				"auto",
				workspace.root,
			);
		} catch (failure: unknown) {
			console.warn(
				`[devhub] the session of terminal Agent ${agentId} (${agent.profile.kind}) could not be told: ${failureText(failure)}`,
			);
			throw failure;
		}
	};

	const restartTerminal = async (agentId: AgentId): Promise<void> => {
		const { agent, workspace, machine } = placeOf(agentId);
		if (agent.presentation !== "tui") {
			throw new Error(`${agent.displayName} is not a terminal Agent`);
		}
		// The session its CLI is in, read from the pane while the CLI runs
		// (it follows `/clear` and `/resume`); once the CLI has exited the
		// pane has none to read, and the session DevHub has on record is the
		// one to go on with, as a task's resume does. Neither: refused,
		// saying what was in the pane.
		const session = await terminalSessionOf(agentId).catch(
			(failure: unknown) => {
				const recorded = options.recordedSession?.(agentId);
				if (recorded === undefined) throw failure;
				return recorded;
			},
		);
		const profile = agent.profile;
		// The launch's own argv with the session it is in now put where a
		// resumed launch puts one (`withSession`), so a profile's own
		// `--continue`, or the session it was first launched on, is never a
		// second session for the CLI to choose between.
		const skilled = withOrchestratorSkill(
			withDevhubSkill(
				{
					kind: profile.kind,
					args: withSession(
						profile.kind,
						profile.args,
						resumeArgs(profile.kind, session),
					),
				},
				await options.devhubSkill?.(machine),
			),
			options.orchestratorSkill?.(machine, agentId),
		);
		const shell = await agentShellEnvironment(profile.kind, () =>
			options.machineRuntime(machine),
		);
		// Read again for each start: a key put in the store since is the one
		// the restarted program gets.
		const started = await profileProcess(
			profile,
			() => options.machineRuntime(machine),
			agentId,
		);
		await sessions.respawn({
			machine,
			agentId,
			workspaceId: workspace.id,
			root: workspace.root,
			command: withContext(
				withEnvironment(
					underShell(terminalCommand(profile, started, skilled.args), shell),
					options.sshEnvironment?.(machine, agentId),
				),
				options.sessionContext?.(agentId),
			),
			runs: "cli",
		});
	};

	return {
		sessions,
		conversations,
		terminalSession: terminalSessionOf,
		restartTerminal,
		startOf(agentId) {
			const entry = starts.get(agentId);
			if (entry === undefined) return undefined;
			return entry.running === undefined
				? { kind: "failed", machine: entry.machine, failure: entry.failure }
				: { kind: "starting", machine: entry.machine };
		},
		retryStart(agentId) {
			const entry = starts.get(agentId);
			if (entry === undefined || entry.running !== undefined) return;
			follow(agentId, entry, entry.run());
			options.startChanged?.(agentId, entry.machine);
		},
	};
}

/**
 * What an Agent's process adds to its environment for its shell: Claude
 * Code's bash or zsh where the machine has neither (`Runtime.claudeShell`),
 * and nothing for any other kind of Agent, which asks for no particular shell.
 */
export function agentShellEnvironment(
	kind: AgentProfile["kind"],
	/** Asked for only for a Claude Agent. */
	runtime: () => Pick<Runtime, "claudeShell">,
): Promise<Readonly<Record<string, string>>> {
	return kind === "claude" ? runtime().claudeShell() : Promise.resolve({});
}

/**
 * `cli` with `shell`'s variables under its own: a profile that states
 * `SHELL` or `CLAUDE_CODE_SHELL` itself has said which it wants, and keeps it.
 */
export function underShell(
	cli: AgentSessionCommand,
	shell: Readonly<Record<string, string>>,
): AgentSessionCommand {
	return { ...cli, env: { ...shell, ...cli.env } };
}

/**
 * What a terminal Agent's pane runs: the profile's program, `args`, and its
 * own variables — one shape for a launch and a terminal Agent's restart.
 */
function terminalCommand(
	profile: Pick<AgentProfile, "command">,
	started: ProfileProcess,
	args: readonly string[],
): AgentSessionCommand {
	return {
		file: profile.command,
		args: [...args],
		env: started.env,
		...(Object.keys(started.secrets).length === 0
			? {}
			: { secrets: started.secrets }),
	};
}

function adapterFor(
	profile: AgentProfile,
	context: {
		readonly bootId: string;
		readonly cwd: string;
		readonly clientVersion: string;
		readonly developerInstructions?:
			| string
			| (() => string | undefined)
			| undefined;
	},
): ProtocolAdapter {
	switch (profile.kind) {
		case "claude":
			return new ClaudeAdapter(context.bootId, claudeStarted(profile.args));
		case "codex":
			return new CodexAdapter({
				clientVersion: context.clientVersion,
				cwd: context.cwd,
				resumeThreadId: codexStructuredArgs(profile.args).resumeThreadId,
				forkThreadId: codexStructuredArgs(profile.args).forkThreadId,
				developerInstructions: context.developerInstructions,
				...(profile.bare ? { bare: true } : {}),
			});
		case "opencode":
		case "cursor":
		case "acp":
			return new AcpAdapter({
				clientVersion: context.clientVersion,
				cwd: context.cwd,
				resumeSessionId:
					profile.kind === "opencode"
						? resumedSession("opencode", profile.args)
						: undefined,
				kind: profile.kind,
			});
		default:
			throw new Error(`a ${profile.kind} Agent cannot be a GUI Agent`);
	}
}

/** A CLI's last words, after a colon — or nothing, when it said nothing. */
function said(tail: string): string {
	const trimmed = tail.trim();
	return trimmed.length === 0 ? "" : `: ${trimmed}`;
}

/**
 * A GUI Agent's CLI that ended because it wanted a terminal: `stdin is not a
 * terminal` and the like. Under the GUI host it never has one (its input is
 * the host's pipe), so this is a CLI started on its interactive path.
 */
export function wantedTerminal(
	ending: Awaited<ReturnType<HostLink["ending"]>>,
): boolean {
	return (
		ending.kind === "exited" &&
		ending.code !== 0 &&
		/\b(?:is )?not an? (?:terminal|tty)\b/i.test(ending.stderrTail)
	);
}

/**
 * How a GUI Agent's CLI ended, as what is said of it — or nothing, when it
 * ended the way a conversation is meant to. The exit code and the CLI's
 * last words are the program's: the copyable detail.
 */
function endingSaid(
	name: string,
	kind: string,
	ending: Awaited<ReturnType<HostLink["ending"]>>,
): AgentSaid | undefined {
	switch (ending.kind) {
		case "exited":
			return ending.code === 0
				? undefined
				: {
						summary: `「${name}」が異常終了しました。`,
						technical: `${kind} exited with code ${String(ending.code)}${said(ending.stderrTail)}`,
					};
		case "host_failed":
			return {
				summary: `「${name}」を起動できませんでした。`,
				technical: `${kind} could not be started${said(ending.stderrTail)}`,
			};
		case "vanished":
			return {
				summary: `「${name}」のセッションが DevHub の外で終了されました。`,
				...(ending.stderrTail.trim() === ""
					? {}
					: { technical: ending.stderrTail.trim() }),
			};
	}
}

/**
 * One Agent's status this round, and what it says it is doing.
 *
 * Both come off the same capture, because they are two readings of one moment:
 * `capture-pane` returns the screen and the pane title in a single tmux
 * command, and asking for them separately would let a row show a status from
 * one instant beside a sentence from another.
 *
 * There are three cases and they are not the same. The screen this round did
 * not *ask* for is an Agent that has written nothing since it was last read:
 * the reading DevHub has is still the reading, and the detector is told so.
 * The screen it asked for and did not get is a capture that failed — the
 * Agent's session is there, it was in the same answer's listing, and DevHub
 * could not read its pane. Claiming `error` would report the Agent as broken
 * for a failure of DevHub's own, so the reading is simply not taken and the row
 * keeps what it had until the next round. Only the third case, a screen that
 * arrived, is a new status.
 */
function observe(
	detector: AgentStatusDetector,
	activity: AgentActivityReader,
	freshness: AgentScreenFreshness,
	marker: string | undefined,
	screen: AgentScreen | undefined,
	agentId: AgentId,
	kind: string,
): {
	readonly status: AgentStatus;
	readonly activity: string | undefined;
} {
	// It is told to the detector rather than answered around it, because "the
	// screen has not changed" is news: it is what finishes a reading the
	// debounce has only counted once, and without it an Agent that fell quiet
	// straight after DevHub first read it stayed `unknown` for ever. A capture
	// that *failed*, below, is not that news — nobody knows what that screen
	// says — so it keeps answering with what was last shown.
	if (screen === undefined && !freshness.shouldCapture(agentId, marker)) {
		return {
			status: detector.unchanged(agentId),
			activity: activity.showing(agentId),
		};
	}
	if (screen === undefined) {
		return {
			status: detector.showing(agentId),
			activity: activity.showing(agentId),
		};
	}
	// Only a capture that arrived counts. One that failed left the reading
	// where it was, and marking it settled would stop the next round retrying.
	freshness.captured(agentId, marker);
	return {
		status: detector.status(kind, screen),
		activity: activity.activity(screen),
	};
}

/**
 * Send one Agent whatever is due for it, if anything is.
 *
 * A failure here is kept on the queue rather than thrown: the text is still
 * undelivered, the Agent is still there, and the next round will try again —
 * so the round that failed reports the Agent normally and the reason travels
 * with the queue for the row to show.
 */
async function deliver(
	injections: AgentInjectionQueue,
	agentId: AgentId,
	status: AgentStatus,
	send: (due: DueInjection) => Promise<Delivered>,
): Promise<void> {
	const due = injections.due(agentId, status);
	if (due === undefined) return;
	try {
		const how = await send(due);
		injections.sent(agentId, how);
	} catch (failure: unknown) {
		injections.failed(agentId, failureText(failure));
	}
}

async function terminate(
	stopAgent: (machine: RuntimeId, agentId: AgentId) => Promise<void>,
	machine: RuntimeId | undefined,
	agentId: AgentId,
): Promise<AgentStopResult> {
	// An Agent whose Workspace has gone has no machine to be stopped on, and
	// no session either: the Workspace's close killed it on the way out.
	if (machine === undefined) return { kind: "stopped" };
	try {
		await stopAgent(machine, agentId);
		return { kind: "stopped" };
	} catch (error: unknown) {
		// A stop that did not stop leaves the Agent retryable rather than
		// pretending it is gone, and says what the port said.
		return { kind: "failed", ...portRefusal(error) };
	}
}

/** `[agents] resume_after_limit` and its message. */
export function limitResumeSettingsOf(config: Config): LimitResumeSettings {
	return {
		enabled: config.agents.resume_after_limit,
		message: config.agents.resume_after_limit_message,
	};
}

/** `[agents] auto_compact_*` and `sleep_idle_after_seconds`. */
export function cacheKeepSettingsOf(config: Config): CacheKeepSettings {
	return {
		enabled: config.agents.auto_compact_before_cache_expiry,
		leadSeconds: config.agents.auto_compact_lead_seconds,
		minTokens: config.agents.auto_compact_min_tokens,
		sleepIdleAfterSeconds: config.agents.sleep_idle_after_seconds,
	};
}

/** `command` with `env` over its own (an Agent's ssh variables); the same object for none. */
export function withEnvironment(
	command: AgentSessionCommand,
	env: Readonly<Record<string, string>> | undefined,
): AgentSessionCommand {
	return env === undefined || Object.keys(env).length === 0
		? command
		: { ...command, env: { ...command.env, ...env } };
}

/** `command` with `DEVHUB_CONTEXT` set to `context`, when there is one. */
export function withContext(
	command: AgentSessionCommand,
	context: string | undefined,
): AgentSessionCommand {
	return context === undefined
		? command
		: { ...command, env: { ...command.env, [DEVHUB_CONTEXT]: context } };
}
