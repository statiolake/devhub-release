/**
 * The Agents an earlier DevHub ran in a terminal, each started again as a
 * conversation (`takeOver`).
 *
 * All of that move is in this file, for the day no such Agent is left: its
 * callers are the launch (`launched`), the stop (`end`), the round (`takeOver`,
 * `inRound`), whoever asks for the conversation first (`movedOver`,
 * `untilMoved`) and the page's Retry (`retry`).
 */

import { RETRY_LABEL } from "../../model/noticeWords.js";
import type { MachineId } from "../../model/machineId.js";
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

/** The parts of the wiring a move is made with. */
export interface TerminalMovesParts {
	readonly sessions: AgentSessions;
	readonly hosts: AgentHosts;
	readonly starts: AgentStarts;
}

/** One Agent being moved out of the terminal an earlier DevHub ran it in (`takeOver`). */
interface AgentMove {
	readonly machine: MachineId;
	/** The try under way; undefined once it failed. */
	running: Promise<void> | undefined;
	/** Why the last try failed. */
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
	 * The Agents an earlier DevHub ran in a terminal, while each is moved into
	 * a conversation, or could not be (`takeOver`): it runs, as its CLI's own
	 * screen, and has no conversation to follow yet.
	 */
	readonly #moves = new Map<AgentId, AgentMove>();
	/**
	 * The GUI Agents whose program is known to be a host, or being made one:
	 * launched in this run, or in a listing `takeOver` has read.
	 */
	readonly #known = new Set<AgentId>();

	constructor(options: TerminalMovesOptions, parts: TerminalMovesParts) {
		this.#options = options;
		this.#sessions = parts.sessions;
		this.#hosts = parts.hosts;
		this.#starts = parts.starts;
	}

	/** This DevHub launches `agentId`: nothing of an earlier one's to move. */
	launched(agentId: AgentId): void {
		this.#known.add(agentId);
	}

	/**
	 * What a listing says each GUI Agent of `machine` runs, read once per
	 * Agent: one whose PTY was marked as its CLI's own screen was started by
	 * an earlier DevHub in a terminal, and is started again as a conversation
	 * now (`moves`). A failure stands on its page with Retry, its CLI running
	 * on as it was. One that has not started is its launch's.
	 */
	takeOver(machine: MachineId, live: readonly LiveAgentSession[]): void {
		for (const workspace of this.#options.model().workspaces) {
			if (workspace.machine !== machine) continue;
			for (const agent of workspace.agents) {
				if (
					agent.presentation !== "gui" ||
					agent.launch !== undefined ||
					this.#known.has(agent.id)
				)
					continue;
				this.#known.add(agent.id);
				const pty = live.find((one) => one.agentId === agent.id);
				if (pty?.runs !== "cli") continue;
				this.#move(machine, agent.id);
			}
		}
	}

	/**
	 * What a round says of `agentId` while it is moved: the failure to put on
	 * its page, or none while a try is under way. Undefined for one the round
	 * reads as any other, which one whose CLI ended before it could be moved is.
	 */
	inRound(
		agentId: AgentId,
		/** Its PTY is in the round's listing. */
		alive: boolean,
	): { readonly failure: AgentFailure | undefined } | undefined {
		const move = this.#moves.get(agentId);
		if (move === undefined) return undefined;
		if (!alive) {
			if (!this.#sessions.isLaunching(agentId)) this.end(agentId);
			return undefined;
		}
		// Its PTY runs the CLI's own screen: there is nothing of a
		// conversation to read, and its page says why not.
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

	/** It is over, or being stopped: whoever waits for its conversation finds it gone. */
	end(agentId: AgentId): void {
		const move = this.#moves.get(agentId);
		if (move === undefined) return;
		this.#moves.delete(agentId);
		move.markMoved();
	}

	/** Try a move that failed again; nothing for any other. */
	retry(agentId: AgentId): void {
		const entry = this.#moves.get(agentId);
		if (entry === undefined || entry.running !== undefined) return;
		this.#tryMove(agentId, entry);
		this.#options.startChanged?.(agentId, entry.machine);
	}

	/** Resolves once `agentId` has a conversation to follow; refused where its move failed. */
	async movedOver(machine: MachineId, agentId: AgentId) {
		await this.#lookAt(machine, agentId);
		const entry = this.#moves.get(agentId);
		if (entry === undefined) return;
		await entry.running;
		if (entry.failure !== undefined)
			throw new ConversationRefused(
				`「${this.#hosts.agentName(agentId)}」はまだ会話の表示に移せていません: ${failureLine(errorWire(entry.failure))} エージェントのページの通知にある「${RETRY_LABEL}」で、もう一度移せます。`,
			);
	}

	/** Resolves once `agentId` is not being moved, however many tries that takes. */
	async untilMoved(agentId: AgentId): Promise<void> {
		const machine = this.#hosts.machineOfAgent(agentId);
		if (machine !== undefined) await this.#lookAt(machine, agentId);
		await this.#moves.get(agentId)?.moved;
	}

	/**
	 * `takeOver` before the first round has come to it, for whoever asks for
	 * the Agent's conversation first: its host's files answer it with no
	 * program started, and only without any is the machine's listing asked. A
	 * machine that does not answer is left to the round, which says so.
	 */
	async #lookAt(machine: MachineId, agentId: AgentId) {
		if (
			this.#known.has(agentId) ||
			this.#options.model().agent(agentId)?.launch !== undefined
		)
			return;
		try {
			const race = await untilSignInStands(
				machine,
				this.#hosts.signInOf,
				this.#hasHost(machine, agentId).then((host) =>
					host ? undefined : this.#sessions.list(machine),
				),
			);
			if (race.kind === "held") return;
			if (race.value === undefined) this.#known.add(agentId);
			else this.takeOver(machine, race.value);
		} catch (failure: unknown) {
			console.warn(
				`[devhub] what agent ${agentId} runs on ${machine} could not be read yet: ${failureWithoutLinks(failure)}`,
			);
		}
	}

	/** A host has run for it, as its state directory tells: it is a conversation already. */
	async #hasHost(machine: MachineId, agentId: AgentId): Promise<boolean> {
		const { runtime } = this.#hosts.placeOf(agentId);
		const directory = await this.#hosts.stateDirectory(machine, agentId);
		return (await runtime.stat(posix.join(directory, "pid"))) === "file";
	}

	#move(machine: MachineId, agentId: AgentId): void {
		let markMoved = () => {};
		const moved = new Promise<void>((resolve) => {
			markMoved = resolve;
		});
		const entry: AgentMove = {
			machine,
			running: undefined,
			failure: undefined,
			moved,
			markMoved,
		};
		this.#moves.set(agentId, entry);
		this.#tryMove(agentId, entry);
	}

	#tryMove(agentId: AgentId, entry: AgentMove): void {
		const { machine } = entry;
		entry.failure = undefined;
		entry.running = this.#moveToConversation(machine, agentId).then(
			async () => {
				if (this.#moves.get(agentId) !== entry) {
					// Closed while it was moved: what took its PTY goes with it.
					await this.#sessions
						.terminate(machine, agentId)
						.catch((failure: unknown) => {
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
				this.#options.startChanged?.(agentId, machine);
			},
			(failure: unknown) => {
				if (this.#moves.get(agentId) !== entry) return;
				entry.running = undefined;
				entry.failure = failure;
				console.warn(
					`[devhub] agent ${agentId} on ${machine} was not moved out of its terminal: ${failureWithoutLinks(failure)}`,
				);
				this.#options.startChanged?.(agentId, machine);
			},
		);
	}

	/**
	 * Start the CLI of an Agent an earlier DevHub ran in a terminal again, as
	 * a conversation in the same PTY, on the session it is in: read from the
	 * CLI's own processes while it runs, else the one DevHub has on record.
	 * Neither: refused, saying what was in the PTY — never a new conversation
	 * in the old one's place. The CLI is ended only by the host that takes its
	 * PTY, so whatever fails before leaves it running.
	 */
	async #moveToConversation(
		machine: MachineId,
		agentId: AgentId,
	): Promise<void> {
		const { agent, workspace } = this.#hosts.placeOf(agentId);
		const { profile } = agent;
		// A host's PTY from before PTYs said what they run is marked as a
		// CLI's: there is nothing to do.
		if (await this.#hasHost(machine, agentId)) return;
		if (!isFollowedKind(profile.kind))
			throw new Refusal(
				`${profile.displayName} の CLI（${profile.kind}）には、ターミナルでしていた会話を引き継ぐ方法がありません。このエージェントを閉じると CLI は終わります。続きは新しいエージェントに頼んでください。`,
			);
		const session = await this.#sessionInTerminal(agentId);
		// The Agent's own from here on, as one launched on that session has
		// it: its adapter names the session to the CLI, at a later start too.
		// Its command is looked up first, so what the model has is what runs.
		const resuming = profile.withArgs(
			withSession(
				profile.kind,
				profile.args,
				resumeArgs(profile.kind, session),
			),
		);
		const onSession =
			(await this.#options.locateProfile?.(machine, resuming)) ?? resuming;
		this.#options.setProfile?.(agentId, onSession);
		await this.#starts.startAgain(
			machine,
			workspace.id,
			agentId,
			onSession,
			workspace.root,
		);
		console.info(
			`[devhub] agent ${agentId}: its ${profile.kind}, which an earlier DevHub ran in a terminal, was started again as a conversation on session ${session}`,
		);
	}

	/**
	 * The session the CLI in `agentId`'s PTY is in, for the conversation that
	 * takes its place (`takeOver`). Read from the PTY's own processes while
	 * the CLI runs (it follows `/clear` and `/resume`), so another terminal of
	 * the same CLI in the Workspace is never taken for it; once the CLI has
	 * exited there is none to read, and the session DevHub has on record is
	 * the one to go on with, as a task's resume does. Neither: refused, saying
	 * what was in the PTY.
	 */
	async #sessionInTerminal(agentId: AgentId): Promise<SessionId> {
		const { agent, workspace, machine, runtime } = this.#hosts.placeOf(agentId);
		try {
			return await terminalSession(
				runtime,
				agent.profile,
				await this.#sessions.panePid(machine, agentId),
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
