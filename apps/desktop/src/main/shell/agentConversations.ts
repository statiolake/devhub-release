/**
 * The GUI Agents' conversations: each made on first ask and kept
 * (`GuiConversations`), with its messages, its past sessions and its MCP
 * servers' sign-ins; followed until its Agent is over, and ended with it.
 *
 * A conversation runs in DevHub's engine (`agentEngine/`). Its CLI is started
 * again here, in a host of its own where the running one cannot
 * (`#replaceHost`).
 */

import { turnReadable, hasConversation } from "../../model/turns.js";
import { standing } from "../standing.js";
import { HoldCounts } from "../holdCounts.js";
import type {
	PastSession,
	SessionScope,
	PreviewLine,
} from "../../model/pastSession.js";
import { isThisMachine, type AgentOnMachine } from "../../model/machineId.js";
import type { SessionId, AgentId } from "../../model/ids.js";
import { type AgentProfile, guiAgentKind } from "../../model/agentProfile.js";
import { withDeadline } from "../withDeadline.js";
import { randomUUID } from "node:crypto";
import {
	HOST_NOT_REPLACED_ADVICE,
	hostNotReplacedSummary,
} from "../../model/agentFailureWords.js";
import { acpStartModes } from "../../model/cliDefaults.js";
import type { Config } from "../../model/config.js";
import type { Transcript } from "../../model/conversation.js";
import { reasonOf, failureText } from "../../model/failure.js";
import {
	hostOn,
	openedLater,
	type ReplaceHost,
} from "../agent/conversation/conversationHost.js";
import {
	ConversationRefused,
	ConversationStopped,
} from "../agent/conversation/failures.js";
import type { ConversationHandle } from "../agent/conversation/handle.js";
import {
	adapterSpec,
	forkedAside,
} from "../agent/conversation/agentAdapter.js";
import { HostLink } from "../agent/conversation/hostLink.js";
import { HostLinkFailure } from "../agent/conversation/hostFailure.js";
import type { LimitResumeSettings } from "../agent/conversation/limitResume.js";
import { McpSignInRun } from "../agent/conversation/mcpSignIn.js";
import type { ConversationRegistry } from "../agent/conversation/registry.js";
import type { ConversationFacts } from "../agent/conversation/reading.js";
import {
	listPastSessions,
	previewPastSession,
	sessionHistory,
} from "../agent/conversation/resume.js";
import type { GoalSettings } from "../agent/conversation/goalKeeper.js";
import type { LoopCaps } from "../../model/agentLoop.js";
import type { SleepSettings } from "../agent/conversation/sleepPlan.js";
import type { AgentSessions } from "../agent/sessions.js";
import {
	ENGINE_GIVEN_UP,
	type EngineConversation,
} from "../agentEngine/client.js";
import { withoutLinks, failureWithoutLinks } from "../../model/withoutLinks.js";
import type { AgentSessionCommand } from "../terminal/ports.js";
import { type AsidePorts } from "../agent/conversation/aside.js";
import type { AgentHosts, AgentPlace } from "./agentHosts.js";
import type { AgentStarts } from "./agentStarts.js";
import type { AgentWiringOptions } from "./agentWiring.js";
import type { TerminalMoves } from "./terminalMoves.js";
import { Refusal } from "../../model/refusal.js";
import { machineWhere } from "../../model/machineName.js";
import { AgentNotOpen } from "../../model/notOpen.js";
import { openAgent } from "./openNamed.js";

/** What the rest of main asks of the GUI Agents' conversations. */
export interface GuiConversations {
	/**
	 * The conversation of a running GUI Agent, attached on first ask — by the
	 * round that finds its session, or by the page that draws it, whichever is
	 * first. The same conversation either way.
	 */
	of(agentId: AgentId): Promise<ConversationHandle>;
	/** The same, or none for an Agent that has none: it is gone, or runs in a terminal. */
	find(agentId: AgentId): Promise<ConversationHandle | undefined>;
	/** What that conversation holds now. */
	transcript(agentId: AgentId): Promise<Transcript | undefined>;
	/**
	 * The same for a page that draws it, which waits however long an Agent
	 * takes to be moved out of its terminal (`takeOver`): `of` refuses one
	 * whose move failed, and a page has its notice and its Retry meanwhile.
	 */
	forPage(agentId: AgentId): Promise<ConversationHandle>;
	/**
	 * The session a GUI Agent's CLI named. None while the CLI has not named
	 * one, which it does with its first turn: there is nothing to resume yet.
	 */
	session(agentId: AgentId): Promise<SessionId | undefined>;
	/**
	 * What main reads of the conversation once its journal has been read
	 * back: just after a start of DevHub it is still being read. Rejects when
	 * it is not read within `timeoutMs`.
	 */
	readBack(agentId: AgentId, timeoutMs: number): Promise<ConversationFacts>;
	/** The earlier sessions of a GUI Agent's CLI, as its `/resume` offers them: its Workspace's, or every directory's. */
	pastSessions(
		agentId: AgentId,
		scope: SessionScope,
	): Promise<readonly PastSession[]>;
	/** The last exchanges of one of them (`cwd` is where the listing said it ran). */
	previewSession(
		agentId: AgentId,
		session: SessionId,
		cwd: string,
	): Promise<readonly PreviewLine[]>;
	/**
	 * Have a GUI Agent go on with another session of its CLI (`/resume`):
	 * Claude's past is read from its file first, and a session that cannot be
	 * read back is refused before the running CLI is touched.
	 */
	resume(agentId: AgentId, session: SessionId): Promise<void>;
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

/** An Agent's transcript as its conversation has it now. */
export async function transcriptOf(
	conversations: Pick<GuiConversations, "of">,
	agentId: AgentId,
): Promise<Transcript> {
	return (await (await conversations.of(agentId)).snapshot()).transcript;
}

export type AgentConversationsOptions = Pick<
	AgentWiringOptions,
	| "clientVersion"
	| "engine"
	| "goalJudge"
	| "listingContext"
	| "machineRuntime"
	| "model"
	| "report"
	| "settings"
>;

/** The parts of the wiring the conversations are made with. */
export interface AgentConversationsParts {
	readonly sessions: AgentSessions;
	readonly registry: ConversationRegistry<EngineConversation>;
	readonly hosts: AgentHosts;
	readonly starts: AgentStarts;
	readonly moves: TerminalMoves;
}

/** How long a close waits for the CLI to have paused its goal. */
const GOAL_PAUSE_TIMEOUT_MS = 3_000;

const signInGoesOn = (server: string) =>
	`${server} へのサインインがまだ続いています。先に取り消してください。`;

/**
 * What `GuiConversations` asks is each instance's own function, never its
 * prototype's: whoever adds to one of them spreads the rest
 * (`conversationAnswers.ts`, `resume`).
 */
export class AgentConversations implements GuiConversations {
	readonly #options: AgentConversationsOptions;
	readonly #sessions: AgentSessions;
	readonly #hosts: AgentHosts;
	readonly #starts: AgentStarts;
	readonly #moves: TerminalMoves;
	readonly registry: ConversationRegistry<EngineConversation>;
	/**
	 * Names this DevHub in the ids of the control requests its adapters make,
	 * so a restart never reuses one a CLI may still be answering.
	 */
	readonly #bootId = randomUUID().slice(0, 8);
	/**
	 * The GUI Agents DevHub is stopping, each with how many stops of it are
	 * under way (a second Stop pressed before the first returned is its own
	 * stop, and the first one returning does not make the second's ending
	 * news). Their sessions vanish on purpose, and a round that sees one gone
	 * before the stop has returned must not report the ending as news.
	 */
	readonly #stopping = new HoldCounts<AgentId>();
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
	readonly #endings = new Map<AgentId, Promise<void>>();
	/**
	 * The GUI Agents whose ending is over: followed no more, and their host
	 * files removed by DevHub. Their ending was their one, so a later round
	 * that still finds the row — a Workspace close that has stopped its Agents
	 * and is still at its terminals or its worktree (or failed there), or a
	 * round that comes between a Stop's return and its row going — ends
	 * nothing again. It used to: outside `#endings`' window, and with the Stop
	 * no longer counted, it read the ending of the files DevHub had just
	 * removed and said "there is no host state at …" app-wide. Kept for the
	 * life of this DevHub: an Agent id is never minted twice, and a row the
	 * model puts back (a close's rollback) is the same ended Agent.
	 */
	readonly #ended = new Set<AgentId>();
	/** Each GUI Agent's MCP sign-in, running or run last. */
	readonly #signIns = new Map<AgentId, McpSignInRun>();

	constructor(
		options: AgentConversationsOptions,
		parts: AgentConversationsParts,
	) {
		this.#options = options;
		this.#sessions = parts.sessions;
		this.#hosts = parts.hosts;
		this.#starts = parts.starts;
		this.#moves = parts.moves;
		this.registry = parts.registry;
		options.engine.onGaveUp(() => {
			options.report(ENGINE_GIVEN_UP);
		});
	}

	/**
	 * The Agent's conversation, made on first ask. Nothing here can fail but
	 * DevHub's own invariants: opening the host is the conversation's first
	 * act, so a machine that cannot be asked is that Agent's failure, read on
	 * its pane, rather than a failure of whoever asked.
	 */
	on(
		at: AgentPlace,
		/** Its profile when the conversation is made: what fixes its CLI's kind. */
		opened: AgentProfile,
	): ConversationHandle {
		const { agentId, machine, root } = at;
		/**
		 * Its profile now, read at each start of its CLI: a switch of profile
		 * (`restart_agent` with one) is a restart from the profile the model
		 * holds by then. Another profile is always of the same CLI, so what
		 * was made for the kind at the start (the adapter) stays right.
		 */
		const profileNow = (): AgentProfile =>
			this.#options.model().agent(agentId)?.profile ?? opened;
		let hosted = false;
		/**
		 * Where its host is, for its conversation to be read: once it has
		 * started, whatever keeps its CLI from being started again.
		 */
		const hostDirectory = async () => {
			await this.#starts.untilStarted(agentId);
			// On another machine the skill is a file DevHub writes there, which
			// can be after this conversation is made. The adapter asks for its
			// instructions when it opens a thread, which is after that.
			await this.#hosts.skillFor(at, profileNow());
			hosted = true;
			return this.#hosts.stateDirectory(at);
		};
		const startModes = () =>
			acpStartModes(this.#options.settings.config.agents.antigravity);
		const codex = () =>
			opened.kind === "codex"
				? this.#hosts.codexNow(at, profileNow())
				: undefined;
		/** The CLI its host starts now, on the session `session` picks. */
		const cli = async (session: readonly string[]) => {
			const started = await this.#hosts.again(at, profileNow(), session);
			// Its adapter greets it by what it was composed with.
			this.#options.engine.codexChanged(agentId);
			return started;
		};
		const replace: ReplaceHost = (cli, mark, why) =>
			this.#replaceHost(at, cli, mark, why);
		const cliStarted = () => {
			this.#hosts.cliStarted(agentId);
		};
		const kind = guiAgentKind(opened.kind);
		const asides: AsidePorts = {
			fork: async (request) => {
				await this.#starts.untilStarted(agentId);
				return await forkedAside(kind, request, {
					runtime: this.#options.machineRuntime(machine),
					cwd: root,
					composed: (session, args) =>
						this.#hosts.forked(at, profileNow(), session, args),
				});
			},
		};
		/** The host as main opens it: of an Agent on another machine. */
		const mainsHost = () =>
			openedLater(async () =>
				hostOn(
					new HostLink(
						this.#options.machineRuntime(machine),
						await hostDirectory(),
					),
					cli,
					replace,
					cliStarted,
				),
			);
		const conversation = this.registry.conversation(agentId);
		if (conversation.opened) return conversation;
		const adapter = adapterSpec(kind, opened, {
			bootId: this.#bootId,
			cwd: root,
			clientVersion: this.#options.clientVersion,
			startModes: startModes(),
		});
		conversation.open(
			{
				...adapter,
				hostHere: isThisMachine(machine),
			},
			{
				prepareHost: async () => ({
					directory: await hostDirectory(),
					codex: codex(),
				}),
				cli,
				cliStarted,
				mayWrite: (runs) => this.#hosts.mayWrite(agentId, runs),
				asides,
				replaceHost: replace,
				host: mainsHost,
				journal: async () => {
					await this.#starts.untilStarted(agentId);
					return {
						runtime: this.#options.machineRuntime(machine),
						directory: await this.#hosts.stateDirectory(at),
					};
				},
				goalJudge: this.#options.goalJudge,
				codex: () => (hosted ? codex() : undefined),
			},
		);
		return conversation;
	}

	readonly pastSessions: GuiConversations["pastSessions"] = async (
		agentId,
		scope,
	) => {
		const { agent, workspace, runtime } = this.#hosts.placeOf(agentId);
		return listPastSessions(
			{ runtime, profile: agent.profile },
			workspace.root,
			scope,
			(await this.#options.listingContext?.(
				runtime,
				workspace.root,
				agent.profile.kind,
			)) ?? {},
		);
	};

	readonly previewSession: GuiConversations["previewSession"] = async (
		agentId,
		session,
		cwd,
	) => {
		const { agent, runtime } = this.#hosts.placeOf(agentId);
		return previewPastSession(
			{ runtime, profile: agent.profile },
			session,
			cwd,
		);
	};

	readonly resume: GuiConversations["resume"] = async (agentId, session) => {
		const conversation = await this.of(agentId);
		const { agent, workspace, machine, runtime } = this.#hosts.placeOf(agentId);
		await this.#starts.endEarlier({ machine, agentId }, session);
		const history = await sessionHistory(
			{ runtime, profile: agent.profile },
			workspace.root,
			session,
		);
		await conversation.resumeSession(session, history);
	};

	readonly signIn: GuiConversations["signIn"] = async (agentId, server) => {
		const conversation = await this.of(agentId);
		const { agent, workspace, machine, runtime } = this.#hosts.placeOf(agentId);
		// Its Agent open, and no other sign-in of it under way.
		const free = standing(() => {
			this.#refuseIfEnded(agentId, agent.name);
			const running = this.#signIns.get(agentId);
			if (running?.state.phase === "running")
				throw new ConversationRefused(signInGoesOn(running.server));
		});
		const listed = conversation
			.facts()
			.mcpServers?.find((each) => each.name === server);
		if (listed === undefined || !listed.actions.includes("sign-in")) {
			throw new ConversationRefused(
				`${this.#options.model().agentLabel(agentId)} はいま ${server} という MCP サーバーへのサインインを出していません。`,
			);
		}
		// Declared before it is made: the run shows itself as it starts,
		// and a run that is no longer the Agent's shows nothing.
		let run: McpSignInRun | undefined = undefined;
		const { env, secrets } = free.after(
			await this.#hosts.commandBeside({ agentId, machine }, agent.profile),
		);
		run = new McpSignInRun({
			machine: runtime,
			program: agent.profile.command,
			env,
			secrets,
			cwd: workspace.root,
			server,
			show: (signIn) => {
				if (run === undefined || this.#signIns.get(agentId) === run)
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
		this.#signIns.set(agentId, run);
	};

	readonly signInInput: GuiConversations["signInInput"] = async (
		agentId,
		text,
	) => {
		const run = this.#signIns.get(agentId);
		if (run === undefined) {
			throw new ConversationRefused("動いている MCP サインインはありません。");
		}
		run.input(text);
	};

	readonly cancelSignIn: GuiConversations["cancelSignIn"] = async (agentId) => {
		this.#signIns.get(agentId)?.cancel();
	};

	readonly dismissSignIn: GuiConversations["dismissSignIn"] = async (
		agentId,
	) => {
		const run = this.#signIns.get(agentId);
		if (run === undefined) return;
		if (run.state.phase === "running") {
			throw new ConversationRefused(signInGoesOn(run.server));
		}
		this.#signIns.delete(agentId);
		await (await this.of(agentId)).showSignIn(undefined);
	};

	readonly session: GuiConversations["session"] = async (agentId) => {
		const conversation = await this.of(agentId);
		return conversation.facts().sessionId;
	};

	readonly readBack: GuiConversations["readBack"] = async (
		agentId,
		timeoutMs,
	) => {
		const due = Date.now() + timeoutMs;
		const conversation = await withDeadline(
			this.of(agentId),
			timeoutMs,
			"会話を時間内に開けませんでした",
		);
		await this.registry.until(
			agentId,
			conversation,
			(facts) => facts.journalRead,
			due - Date.now(),
			"会話の記録を時間内に読み終えられませんでした",
		);
		return conversation.facts();
	};

	readonly of: GuiConversations["of"] = async (agentId) => {
		const agent = openAgent(this.#options.model(), agentId);
		const { name } = agent;
		if (!turnReadable(agent)) {
			throw new Refusal(
				`${name} is a terminal Agent, so it has no conversation`,
				`「${name}」はターミナルのエージェントなので、表示する会話はありません。`,
			);
		}
		this.#refuseIfEnded(agentId, name);
		const machine = this.#hosts.machineOfAgent(agentId);
		const workspace = this.#options.model().workspaceForAgent(agentId);
		if (machine === undefined || workspace === undefined) {
			throw new AgentNotOpen(agentId);
		}
		const at = { agentId, machine, root: workspace.root };
		await this.#moves.movedOver(at);
		// Read again: a move puts the session it goes on with in its profile.
		const now = this.#options.model().agent(agentId)?.profile ?? agent.profile;
		return this.on(at, now);
	};

	/**
	 * Its conversation went with its ending, and its host files with it: a
	 * new one would follow files that are gone, and nothing would end it
	 * again; nor would anything end what is started beside it.
	 */
	#refuseIfEnded(agentId: AgentId, name: string): void {
		if (this.#ended.has(agentId) || this.#endings.has(agentId))
			throw new ConversationStopped(
				`${name} は閉じられたため、表示する会話はありません。`,
			);
	}

	readonly find: GuiConversations["find"] = async (agentId) =>
		hasConversation(this.#options.model().agent(agentId))
			? this.of(agentId)
			: undefined;

	readonly transcript: GuiConversations["transcript"] = async (agentId) => {
		const conversation = await this.find(agentId);
		return (await conversation?.snapshot())?.transcript;
	};

	readonly forPage: GuiConversations["forPage"] = async (agentId) => {
		await this.#moves.untilMoved(agentId);
		return this.of(agentId);
	};

	/**
	 * DevHub is ending this GUI Agent, or has: the one way it leaves. A round
	 * that finds its PTY gone reads any other as asleep.
	 */
	leaving(agentId: AgentId): boolean {
		return (
			this.#stopping.has(agentId) ||
			this.#endings.has(agentId) ||
			this.#ended.has(agentId)
		);
	}

	/**
	 * A GUI Agent leaves (the person closed it, or the Orchestrator cleaned it
	 * up): stop following it, and take its host files away. A failure to
	 * remove them is said app-wide and does not hold the exit up: a row kept
	 * for a directory would be a row for nothing.
	 *
	 * Once per Agent: a second asker waits for the ending under way
	 * (`#endings`), and one after it is over finds it over (`#ended`).
	 */
	end(at: AgentOnMachine): Promise<void> {
		if (this.#ended.has(at.agentId)) return Promise.resolve();
		const under = this.#endings.get(at.agentId);
		if (under !== undefined) return under;
		// Over only once it got to the end: one that failed on the way (a
		// machine that cannot be asked where the files are) is tried again.
		const ending = this.#endOnce(at)
			.then(() => {
				this.#ended.add(at.agentId);
			})
			.finally(() => {
				this.#endings.delete(at.agentId);
			});
		this.#endings.set(at.agentId, ending);
		return ending;
	}

	/** The one ending of a GUI Agent (`end`, which makes sure it is one). */
	async #endOnce(at: AgentOnMachine): Promise<void> {
		const name = this.#hosts.agentName(at.agentId);
		await this.registry.close(at.agentId);
		this.#hosts.forget(at.agentId);
		this.#signIns.get(at.agentId)?.cancel();
		this.#signIns.delete(at.agentId);
		const runtime = this.#options.machineRuntime(at.machine);
		const directory = await this.#hosts.stateDirectory(at);
		try {
			await runtime.removeTree(directory);
		} catch (failure: unknown) {
			this.#options.report({
				summary: `閉じた「${name}」の作業ファイルを削除できませんでした。`,
				technical: `${directory}${machineWhere(runtime.names)}: ${failureText(failure)}`,
			});
		}
	}

	/**
	 * Start a host in the place of a GUI Agent's, which cannot start its CLI
	 * again itself, or is over (`ReplaceHost`; "Replacing a host" in
	 * `hostScript.ts`): in the same pane if it is still there
	 * (`AgentSessions.startAgain`), state directory and journal, as the
	 * launch's own session command (`AgentHosts.hosted`), running `cli`. tmux
	 * closes the old pane's terminal as it starts the new host, so the old host and its CLI
	 * are stopped by the handle DevHub has on the pane; a pid is signalled
	 * only where the system names the process as that host's (`identified`).
	 * Said in the log, with what was found and done: the person asked for a
	 * CLI started again and gets one, so there is nothing for them to do.
	 */
	async #replaceHost(
		at: AgentPlace,
		cli: AgentSessionCommand,
		mark: readonly string[],
		why: string,
	): Promise<void> {
		const { agentId, machine, root } = at;
		const workspace = this.#options.model().workspaceForAgent(agentId);
		if (workspace === undefined) throw new AgentNotOpen(agentId);
		const runtime = this.#options.machineRuntime(machine);
		const directory = await this.#hosts.stateDirectory(at);
		const command = this.#hosts.hosted(at, directory, cli);
		const link = new HostLink(runtime, directory);
		/**
		 * No host in its place: said to the person here, once, for whoever
		 * needed the CLI started, and thrown on as that sentence.
		 */
		const notReplaced = (failure: unknown): HostLinkFailure => {
			const summary = hostNotReplacedSummary(this.#hosts.agentName(agentId));
			const technical = `the Agent host in ${directory}${machineWhere(runtime.names)} cannot start its CLI again (${why}), and DevHub could not start a host in its place: ${failureText(failure)}`;
			console.warn(`[devhub] agent ${agentId}: ${withoutLinks(technical)}`);
			this.#options.report({
				summary,
				detail: HOST_NOT_REPLACED_ADVICE,
				technical,
			});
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
			throw notReplaced(failure);
		}
		if (found === "over")
			console.info(
				`[devhub] agent ${agentId}: its program is gone; a host is started in its place on the same session`,
			);
		else
			console.warn(
				`[devhub] agent ${agentId}: its host cannot start its CLI again (${withoutLinks(why)}). ${
					found === "identified"
						? "The process at its recorded pid is this Agent's host: the host started in its place stops it and what it started before it starts the CLI."
						: "The process at its recorded pid is not this Agent's host, so no process is signalled."
				} DevHub closes its pane, drops its records and starts a host in its place on the same session.`,
			);
		try {
			await this.#sessions.startAgain({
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
					`[devhub] agent ${agentId}: the replacement of its host could not be taken back: ${failureWithoutLinks(left)}`,
				);
			});
			throw notReplaced(failure);
		}
		this.#hosts.started(agentId);
		console.info(
			`[devhub] agent ${agentId}: a host was started in the place of the one before it`,
		);
	}

	/**
	 * A goal the CLI would go on with by itself as soon as its session is
	 * opened again is paused before the CLI is ended: nobody asked for that
	 * then. A CLI that does not say it is in time is closed all the same.
	 */
	async #pauseGoal(agentId: AgentId): Promise<void> {
		const conversation = this.registry.get(agentId);
		if (conversation?.facts().goalGoesOnReopened !== true) return;
		try {
			const paused = this.registry.until(
				agentId,
				conversation,
				(facts) => !facts.goalGoesOnReopened,
				GOAL_PAUSE_TIMEOUT_MS,
				"目標を時間内に一時停止できませんでした",
			);
			const asked = conversation.command({
				kind: "goal",
				request: { action: "pause" },
			});
			// Refused, it is not waited for; taken, the pause is.
			await Promise.race([paused, asked.then(() => paused)]);
		} catch (failure: unknown) {
			console.warn(
				`[devhub] the goal of Agent ${agentId} was not paused before it was closed, and goes on if it is opened again: ${reasonOf(failure).message}`,
			);
		}
	}

	/** Stop an Agent's session; a GUI Agent's conversation and host files go with it. */
	async stop(at: AgentOnMachine): Promise<void> {
		// Not moved out of its terminal yet: its PTY is ended as any other,
		// and whoever waited for its conversation finds the Agent gone.
		this.#moves.end(at.agentId);
		const gui = hasConversation(this.#options.model().agent(at.agentId));
		if (gui) this.#stopping.hold(at.agentId);
		try {
			if (gui) await this.#pauseGoal(at.agentId);
			await this.#sessions.terminate(at);
			if (gui) await this.end(at);
		} finally {
			if (gui) this.#stopping.letGo(at.agentId);
		}
	}
}

/** `[agents] resume_after_limit` and its message. */
export function limitResumeSettingsOf(config: Config): LimitResumeSettings {
	return {
		enabled: config.agents.resume_after_limit,
		message: config.agents.resume_after_limit_message,
	};
}

/** `[agents] goal_max_checks`. */
export function goalSettingsOf(config: Config): GoalSettings {
	return { maxChecks: config.agents.goal_max_checks };
}

/** `[agents] auto_compact_*` and `sleep_idle_after_seconds`. */
export function sleepSettingsOf(config: Config): SleepSettings {
	return {
		autoCompact: config.agents.auto_compact_before_cache_expiry,
		leadSeconds: config.agents.auto_compact_lead_seconds,
		minTokens: config.agents.auto_compact_min_tokens,
		sleepIdleAfterSeconds: config.agents.sleep_idle_after_seconds,
	};
}

/** `[agents] loop_max_runs` and `loop_max_days`. */
export function loopCapsOf(config: Config): LoopCaps {
	return {
		maxRuns: config.agents.loop_max_runs,
		maxDays: config.agents.loop_max_days,
	};
}
