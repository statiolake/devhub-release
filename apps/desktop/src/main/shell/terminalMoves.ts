/**
 * The Agents an earlier DevHub ran in a terminal, each started again as a
 * conversation. All of that move is in this file, for the day no such Agent is
 * left.
 */

import { turnReadable } from "../../model/turns.js";
import { RETRY_LABEL } from "../../model/noticeWords.js";
import type { MachineId, AgentOnMachine } from "../../model/machineId.js";
import { posix } from "node:path";
import type { AgentFailure } from "../../model/agentFailure.js";
import type { AgentId, SessionId } from "../../model/ids.js";
import { isFollowedKind } from "../../model/agentProfile.js";
import {
	errorWire,
	failureLine,
	failureText,
	reasonOf,
} from "../../model/failure.js";
import {
	ConversationRefused,
	SessionNotResumable,
} from "../agent/conversation/failures.js";
import { resumeArgs, withSession } from "../agent/conversation/sessionArgs.js";
import { terminalSession } from "../agent/conversation/terminalSession.js";
import type { AgentSessions, LiveAgentSession } from "../agent/sessions.js";
import { untilSignInStands } from "../runtime/tailscaleCheck.js";
import { failureWithoutLinks } from "../../model/withoutLinks.js";
import type { AgentHosts } from "./agentHosts.js";
import type { AgentStarts } from "./agentStarts.js";
import type { AgentWiringOptions } from "./agentWiring.js";
import { Refusal } from "../../model/refusal.js";

export type TerminalMovesOptions = Pick<
	AgentWiringOptions,
	| "locateProfile"
	| "model"
	| "recordedSession"
	| "report"
	| "setProfile"
	| "startChanged"
>;

export interface TerminalMovesParts {
	readonly sessions: AgentSessions;
	readonly hosts: AgentHosts;
	readonly starts: AgentStarts;
}

interface AgentMove {
	readonly machine: MachineId;
	/** The try under way; undefined once it failed. */
	running: Promise<void> | undefined;
	failure: unknown;
	/** Resolves once it is a conversation, or closed, however many tries that took. */
	readonly moved: Promise<void>;
	readonly markMoved: () => void;
}

export class TerminalMoves {
	readonly #options: TerminalMovesOptions;
	readonly #sessions: AgentSessions;
	readonly #hosts: AgentHosts;
	readonly #starts: AgentStarts;
	/**
	 * While each is moved, or could not be: it runs as its CLI's own screen, and
	 * has no conversation to follow yet.
	 */
	readonly #moves = new Map<AgentId, AgentMove>();
	/** The GUI Agents whose program is known to be a host, or being made one. */
	readonly #known = new Set<AgentId>();

	constructor(options: TerminalMovesOptions, parts: TerminalMovesParts) {
		this.#options = options;
		this.#sessions = parts.sessions;
		this.#hosts = parts.hosts;
		this.#starts = parts.starts;
	}

	launched(agentId: AgentId): void {
		this.#known.add(agentId);
	}

	/**
	 * What a listing says each GUI Agent of `machine` runs, read once per Agent:
	 * one whose PTY was marked as its CLI's own screen was started by an earlier
	 * DevHub. A failure stands on its page with Retry, its CLI running on as it
	 * was. One that has not started is its launch's.
	 */
	takeOver(machine: MachineId, live: readonly LiveAgentSession[]): void {
		for (const workspace of this.#options.model().workspaces) {
			if (workspace.machine !== machine) continue;
			for (const agent of workspace.agents) {
				if (
					!turnReadable(agent) ||
					agent.launch !== undefined ||
					this.#known.has(agent.id)
				)
					continue;
				this.#known.add(agent.id);
				const pty = live.find((one) => one.agentId === agent.id);
				if (pty?.runs !== "cli") continue;
				this.#move({ machine, agentId: agent.id });
			}
		}
	}

	/**
	 * What a round says of `agentId` while it is moved: the failure to put on its
	 * page, or none while a try is under way. Undefined for one the round reads as
	 * any other, which one whose CLI ended before it could be moved is.
	 */
	inRound(
		agentId: AgentId,
		alive: boolean,
	): { readonly failure: AgentFailure | undefined } | undefined {
		const move = this.#moves.get(agentId);
		if (move === undefined) return undefined;
		if (!alive) {
			if (!this.#sessions.isLaunching(agentId)) this.end(agentId);
			return undefined;
		}
		// Its PTY runs the CLI's own screen: there is nothing of a conversation to
		// read.
		return {
			failure:
				move.running === undefined
					? {
							code: "conversation_not_moved",
							reason: reasonOf(move.failure),
						}
					: undefined,
		};
	}

	/**
	 * It is over, or being stopped: whoever waits for its conversation finds it
	 * gone.
	 */
	end(agentId: AgentId): void {
		const move = this.#moves.get(agentId);
		if (move === undefined) return;
		this.#moves.delete(agentId);
		move.markMoved();
	}

	retry(agentId: AgentId): void {
		const entry = this.#moves.get(agentId);
		if (entry === undefined || entry.running !== undefined) return;
		this.#tryMove(agentId, entry);
		this.#options.startChanged?.({ agentId, machine: entry.machine });
	}

	async movedOver(at: AgentOnMachine) {
		await this.#lookAt(at);
		const entry = this.#moves.get(at.agentId);
		if (entry === undefined) return;
		await entry.running;
		if (entry.failure !== undefined)
			throw new ConversationRefused(
				`「${this.#hosts.agentName(at.agentId)}」はまだ会話の表示に移せていません: ${failureLine(errorWire(entry.failure))} エージェントのページの通知にある「${RETRY_LABEL}」で、もう一度移せます。`,
			);
	}

	async untilMoved(agentId: AgentId): Promise<void> {
		const machine = this.#hosts.machineOfAgent(agentId);
		if (machine !== undefined) await this.#lookAt({ machine, agentId });
		await this.#moves.get(agentId)?.moved;
	}

	/**
	 * `takeOver` for whoever asks for the Agent's conversation before the first
	 * round has come to it: its host's files answer with no program started, and
	 * only without any is the machine's listing asked. A machine that does not
	 * answer is left to the round, which says so.
	 */
	async #lookAt(at: AgentOnMachine) {
		if (
			this.#known.has(at.agentId) ||
			this.#options.model().agent(at.agentId)?.launch !== undefined
		)
			return;
		try {
			const race = await untilSignInStands(
				at.machine,
				this.#hosts.signInOf,
				this.#hasHost(at).then((host) =>
					host ? undefined : this.#sessions.list(at.machine),
				),
			);
			if (race.kind === "held") return;
			if (race.value === undefined) this.#known.add(at.agentId);
			else this.takeOver(at.machine, race.value);
		} catch (failure: unknown) {
			console.warn(
				`[devhub] what agent ${at.agentId} runs on ${at.machine} could not be read yet: ${failureWithoutLinks(failure)}`,
			);
		}
	}

	/** A host has run for it, as its state directory tells. */
	async #hasHost(at: AgentOnMachine): Promise<boolean> {
		const { runtime } = this.#hosts.placeOf(at.agentId);
		const directory = await this.#hosts.stateDirectory(at);
		return (await runtime.stat(posix.join(directory, "pid"))) === "file";
	}

	#move(at: AgentOnMachine): void {
		const { promise: moved, resolve: markMoved } =
			Promise.withResolvers<void>();
		const entry: AgentMove = {
			machine: at.machine,
			running: undefined,
			failure: undefined,
			moved,
			markMoved,
		};
		this.#moves.set(at.agentId, entry);
		this.#tryMove(at.agentId, entry);
	}

	#tryMove(agentId: AgentId, entry: AgentMove): void {
		const at = { agentId, machine: entry.machine };
		entry.failure = undefined;
		entry.running = this.#moveToConversation(at).then(
			async () => {
				if (this.#moves.get(agentId) !== entry) {
					// Closed while it was moved: what took its PTY goes with it.
					await this.#sessions.terminate(at).catch((failure: unknown) => {
						this.#options.report({
							summary:
								"会話の表示に移している間に閉じたエージェントのセッションを停止できませんでした。",
							technical: failureText(failure),
						});
					});
					return;
				}
				this.#moves.delete(agentId);
				entry.markMoved();
				this.#options.startChanged?.(at);
			},
			(failure: unknown) => {
				if (this.#moves.get(agentId) !== entry) return;
				entry.running = undefined;
				entry.failure = failure;
				console.warn(
					`[devhub] agent ${agentId} on ${at.machine} was not moved out of its terminal: ${failureWithoutLinks(failure)}`,
				);
				this.#options.startChanged?.(at);
			},
		);
	}

	/**
	 * In the same PTY, on the session it is in, never a new conversation in the
	 * old one's place. The CLI is ended only by the host that takes its PTY, so
	 * whatever fails before leaves it running.
	 */
	async #moveToConversation(at: AgentOnMachine): Promise<void> {
		const { agent, workspace } = this.#hosts.placeOf(at.agentId);
		const { profile } = agent;
		// A host's PTY from before PTYs said what they run is marked as a CLI's.
		if (await this.#hasHost(at)) return;
		if (!isFollowedKind(profile.kind))
			throw new Refusal(
				`${profile.displayName} の CLI（${profile.kind}）には、ターミナルでしていた会話を引き継ぐ方法がありません。このエージェントを閉じると CLI は終わります。続きは新しいエージェントに頼んでください。`,
			);
		const sessionId = await this.#sessionInTerminal(at.agentId);
		// The Agent's own from here on: its adapter names the session to the CLI at a
		// later start too. Its command is looked up first, so what the model has is
		// what runs.
		const resuming = profile.withArgs(
			withSession(profile, resumeArgs(profile.kind, sessionId)),
		);
		const onSession =
			(await this.#options.locateProfile?.(at.machine, resuming)) ?? resuming;
		this.#options.setProfile?.(at.agentId, onSession);
		await this.#starts.startAgain(
			{ ...at, workspaceId: workspace.id, root: workspace.root },
			onSession,
		);
		console.info(
			`[devhub] agent ${at.agentId}: its ${profile.kind}, which an earlier DevHub ran in a terminal, was started again as a conversation on session ${sessionId}`,
		);
	}

	/**
	 * Read from the PTY's own processes while the CLI runs. Once it has exited
	 * there is none to read, and the session DevHub has on record is the one to go
	 * on with. Neither: refused, saying what was in the PTY.
	 */
	async #sessionInTerminal(agentId: AgentId): Promise<SessionId> {
		const { agent, workspace, machine, runtime } = this.#hosts.placeOf(agentId);
		try {
			return await terminalSession(
				{ runtime, profile: agent.profile },
				await this.#sessions.panePid({ machine, agentId }),
				"auto",
				workspace.root,
			);
		} catch (failure: unknown) {
			console.warn(
				`[devhub] the session of the ${agent.profile.kind} CLI in agent ${agentId}'s terminal could not be told: ${failureText(failure)}`,
			);
			// A machine that could not be asked is not a CLI that has exited.
			if (!(failure instanceof SessionNotResumable)) throw failure;
			const recorded = this.#options.recordedSession?.(agentId);
			if (recorded === undefined) throw failure;
			return recorded;
		}
	}
}
