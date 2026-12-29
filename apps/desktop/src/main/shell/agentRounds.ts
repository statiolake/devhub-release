/**
 * What the model is told of the Agents: who runs, in what status, who ended.
 * What an Agent draws on a screen of its own is never read.
 *
 * - **A GUI Agent's conversation** says what it reads as each time that
 *   changes, and so does what is held for it: the model has it then
 *   (`changed`), whether anybody looks at DevHub or not.
 * - **The rounds** (`AgentAdapter.reconcile`) ask the machine, which says
 *   nothing by itself: the list of its live PTYs, who ended, whether it
 *   answers. A round reads each conversation the same way (`#read`), with
 *   its machine's health, and is the clock a lost link is followed again by
 *   (`ConversationHandle.reattach`).
 */

import { RETRY_LABEL } from "../../model/noticeWords.js";
import type { MachineId } from "../../model/machineId.js";
import type { AgentId, WorkspaceId } from "../../model/ids.js";
import type { AgentFailure } from "../../model/agentFailure.js";
import type { AgentLaunch } from "../../model/agentLaunch.js";
import {
	type AgentObservation,
	NO_INJECTION,
} from "../../model/agentReading.js";
import type { AgentProfile } from "../../model/agentProfile.js";
import type { AgentReconciliation } from "../../model/agent.js";
import {
	injectionOf,
	undeliveredOf,
} from "../agent/conversation/heldRecord.js";
import type { ConversationHandle } from "../agent/conversation/handle.js";
import type { AgentSessions, LiveAgentSession } from "../agent/sessions.js";
import {
	signInReason,
	type TailscaleSignIn,
	untilSignInStands,
} from "../runtime/tailscaleCheck.js";
import { CancellationToken } from "../terminal/ports.js";
import type { AgentConversations } from "./agentConversations.js";
import type { AgentHosts } from "./agentHosts.js";
import type { AgentWiringOptions } from "./agentWiring.js";
import type { TerminalMoves } from "./terminalMoves.js";
import { type Reason, reasonIn } from "../../model/refusal.js";

export type AgentRoundsOptions = Pick<
	AgentWiringOptions,
	| "engine"
	| "model"
	| "observeBilling"
	| "observed"
	| "ptysHeard"
	| "ptysListed"
>;

/** The parts of the wiring a round reads. */
export interface AgentRoundsParts {
	readonly sessions: AgentSessions;
	readonly hosts: AgentHosts;
	readonly moves: TerminalMoves;
	readonly conversations: AgentConversations;
}

export class AgentRounds {
	readonly #options: AgentRoundsOptions;
	readonly #sessions: AgentSessions;
	readonly #hosts: AgentHosts;
	readonly #moves: TerminalMoves;
	readonly #conversations: AgentConversations;
	/** The Agents `changed` is to read once this turn of the loop is over. */
	readonly #changed = new Set<AgentId>();
	/**
	 * Each machine's last listing, with what its PTY stream had said when it
	 * was taken (`ptysHeard`). A round reads the kept listing instead of
	 * asking tmux while the stream has said nothing since.
	 */
	readonly #keptListings = new Map<
		MachineId,
		{
			readonly heard: number | undefined;
			readonly live: readonly LiveAgentSession[];
		}
	>();

	constructor(options: AgentRoundsOptions, parts: AgentRoundsParts) {
		this.#options = options;
		this.#sessions = parts.sessions;
		this.#hosts = parts.hosts;
		this.#moves = parts.moves;
		this.#conversations = parts.conversations;
	}

	/**
	 * What `agentId`'s conversation reads as, or what is held for it, changed:
	 * the model is told, once this turn of the loop is over. Not of one a
	 * round alone can speak of: still starting, being ended, or on a machine
	 * held for a sign-in, which its pane says (`#heldRound`).
	 */
	changed(agentId: AgentId): void {
		this.#changed.add(agentId);
		if (this.#changed.size > 1) return;
		setImmediate(() => {
			const changed = [...this.#changed];
			this.#changed.clear();
			for (const id of changed) {
				const agent = this.#options.model().agent(id);
				const conversation = this.#conversations.registry.get(id);
				if (
					agent === undefined ||
					agent.launch !== undefined ||
					conversation === undefined ||
					this.#signInStands(id) ||
					this.#sessions.isLaunching(id) ||
					this.#conversations.leaving(id)
				)
					continue;
				this.#billed(id, conversation);
				this.#options.observed(this.#read(id, conversation));
			}
		});
	}

	#signInStands(agentId: AgentId): boolean {
		const machine = this.#hosts.machineOfAgent(agentId);
		return machine !== undefined && this.#hosts.signInOf(machine) !== undefined;
	}

	/** What a Claude Agent runs on is looked at with each reading of it: the account or the key may have to change. */
	#billed(agentId: AgentId, conversation: ConversationHandle): void {
		const facts = conversation.facts();
		const reading = facts.observation;
		const machine = this.#hosts.machineOfAgent(agentId);
		const agent = this.#options.model().agent(agentId);
		if (agent?.profile.kind === "claude" && machine !== undefined)
			this.#options.observeBilling?.({
				agent,
				machine,
				status: reading.status,
				session: facts.sessionId,
				stopped: reading.lastTurn?.stopped,
				unasked: facts.unasked,
			});
	}

	/** What a GUI Agent's conversation, and what is held for it, says of it now. */
	#read(agentId: AgentId, conversation: ConversationHandle): AgentObservation {
		// One reading, so what it hands on agrees.
		const facts = conversation.facts();
		// The facts may be behind the conversation: words written since are
		// on their way past what they have folded (`coming`, off the
		// receipt), so no reader takes the idle prompt they were read at for
		// a turn over (seen in simulated use: a fork closed as done in the
		// round that wrote its first message).
		return {
			...facts.observation,
			...undeliveredOf(conversation.held),
			agentId,
			injection: injectionOf(conversation.held, facts),
		};
	}

	/**
	 * One round: the socket's Agent sessions, matched against the model's.
	 *
	 * There is a single source of truth of what runs and it is
	 * `list-sessions`. An id it carries is an Agent whose command is still
	 * running, because tmux destroys the session when that command exits. One
	 * the model has and the list does not has no program: a GUI Agent is
	 * asleep then, and its conversation says so as it says everything else
	 * (`conversation.ts`, "Asleep"): it leaves only when DevHub ends it
	 * (`AgentConversations.leaving`). A terminal Agent is its program, and
	 * has ended with it. The exception is an Agent whose launch has not
	 * returned yet, which is a snapshot taken early.
	 */
	async reconcile(
		machine: MachineId,
		agentId?: AgentId,
	): Promise<AgentReconciliation> {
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
				profile: AgentProfile;
				root: string;
				launch: AgentLaunch["kind"] | undefined;
			}
		>();
		for (const workspace of this.#options.model().workspaces) {
			// One round is about one machine. A round that judged every
			// Agent against one machine's session list would report every
			// Agent on the other machine as ended — the list is complete for
			// the server it came from and says nothing about any other.
			if (workspace.machine !== machine) continue;
			for (const agent of workspace.agents) {
				if (agentId !== undefined && agent.id !== agentId) continue;
				asked.set(agent.id, {
					workspaceId: workspace.id,
					profile: agent.profile,
					root: workspace.root,
					// Read with the rest of what the round is about: one that
					// starts while the socket is asked is not this round's to
					// call ended.
					launch: agent.launch?.kind,
				});
			}
		}
		// A machine held for a Tailscale sign-in is asked nothing: each of
		// its Agents' panes says the sign-in, and where to make it.
		const standing = this.#hosts.signInOf(machine);
		if (standing !== undefined) return this.#heldRound(asked, standing);
		let listed: readonly LiveAgentSession[];
		// What the machine's PTY stream has said since the listing kept
		// for it, read before anything is asked (as the model is): a
		// listing taken after this reading is never older than it.
		const heard = this.#options.ptysHeard?.(machine);
		const kept = this.#keptListings.get(machine);
		const roundCancel = new CancellationToken();
		if (
			kept !== undefined &&
			heard !== undefined &&
			kept.heard === heard &&
			[...asked.keys()].every(
				(id) =>
					asked.get(id)?.launch !== undefined ||
					(!this.#sessions.isLaunching(id) &&
						(asked.get(id)?.profile.presentation === "gui" ||
							kept.live.some((one) => one.agentId === id))),
			)
		) {
			// Nothing on the machine can have changed since that listing:
			// the stream says every window added or closed, every program
			// that ended and every title one set (`machineStream.ts`), and
			// nothing has; every terminal Agent asked about was in it. One is
			// never called ended from a kept listing: missing from it, it is
			// asked about.
			listed = kept.live;
		} else
			try {
				// Not waited on in silence either: a machine that comes to be
				// held while the round asks it is said as held, now.
				const race = await untilSignInStands(
					machine,
					this.#hosts.signInOf,
					this.#sessions.list(machine, roundCancel),
				);
				if (race.kind === "held") {
					roundCancel.cancel();
					return this.#heldRound(asked, race.signIn);
				}
				listed = race.value;
				this.#keptListings.set(machine, { heard, live: listed });
				this.#options.ptysListed?.(
					machine,
					listed.map((one) => one.agentId),
				);
				this.#moves.takeOver(machine, listed);
			} catch (failure: unknown) {
				// A machine that failed the listing fails it for every Agent on
				// it, and the round says so on the machine. Its GUI Agents' links
				// are still followed again — the round is their clock — so that
				// each pane says what keeps it from its host (a sign-in that
				// stands, a host out of reach), is given up on as any lost link
				// is, and follows on by itself once the machine answers.
				for (const [id, about] of asked) {
					if (about.profile.presentation === "gui")
						this.#conversations.registry.get(id)?.reattach();
				}
				throw failure;
			}
		const live = new Map(listed.map((one) => [one.agentId, one] as const));
		const observations: AgentObservation[] = [];
		const exited: AgentId[] = [];
		const conversations = new Map<AgentId, ConversationHandle>();
		for (const [id, about] of asked) {
			// And read the model again at the end: an Agent that went away
			// while the machine was asked is news the model already has, and
			// reporting it back would name an Agent it cannot find.
			if (this.#options.model().workspaceForAgent(id) === undefined) continue;
			if (about.launch !== undefined) {
				// Its machine was held, and is no longer: its pane says so.
				if (
					about.launch === "under_way" &&
					this.#options.model().agent(id)?.failure !== undefined
				)
					observations.push(this.#standingObservation(id, undefined));
				continue;
			}
			const moving = this.#moves.inRound(id, live.has(id));
			if (moving !== undefined) {
				if (
					moving.failure !== undefined ||
					this.#options.model().agent(id)?.failure !== undefined
				)
					observations.push(this.#standingObservation(id, moving.failure));
				continue;
			}
			const pty = live.get(id);
			const gui = about.profile.presentation === "gui";
			if (pty === undefined && this.#sessions.isLaunching(id)) continue;
			if (gui ? this.#conversations.leaving(id) : pty === undefined) {
				// One DevHub is ending with its program still there is not gone
				// yet; its reading is no use to anybody.
				if (pty !== undefined) continue;
				if (gui) await this.#conversations.end(machine, id);
				exited.push(id);
				continue;
			}
			if (!gui) {
				// The person's own command: DevHub reads nothing of what it
				// draws, so its status is not known and nothing is ever queued
				// for it (`queueInjection`). The title it gives its terminal, which
				// starts empty (`ptySpawn`), is its own word for what it is doing.
				const title = pty!.title.trim();
				observations.push({
					agentId: id,
					status: "unknown",
					activity: title === "" ? undefined : title,
					failure: undefined,
					injection: NO_INJECTION,
				});
				continue;
			}
			const conversation = this.#conversations.on(
				machine,
				id,
				about.profile,
				about.root,
			);
			// Once a round, and only here: the round is the clock.
			conversation.reattach();
			this.#options.engine.codexChanged(id);
			conversations.set(id, conversation);
		}
		// Read once nothing more is waited for: a conversation may have said
		// more (`changed`) while another Agent was ended.
		for (const [id, conversation] of conversations)
			if (this.#options.model().agent(id) !== undefined) {
				this.#billed(id, conversation);
				observations.push(this.#read(id, conversation));
			}
		return { observations, exited };
	}

	/**
	 * A round's reading of an Agent its machine was not asked about: what it
	 * read last, and `failure` on its pane.
	 */
	#standingObservation(agentId: AgentId, failure: AgentFailure | undefined) {
		const agent = this.#options.model().agent(agentId);
		const { registry } = this.#conversations;
		const { held } = registry.conversation(agentId);
		return {
			...undeliveredOf(held),
			agentId,
			status: agent?.status ?? "unknown",
			standing: { at: "unread" } as const,
			activity: undefined,
			injection: injectionOf(held, registry.get(agentId)?.facts()),
			failure,
		};
	}

	/**
	 * The round of a machine held for a Tailscale sign-in: no Agent of it
	 * ended, and each of their panes says the sign-in. Its GUI Agents' links
	 * are followed again, as on a round the machine failed, so each
	 * conversation goes on by itself once the machine is there.
	 */
	#heldRound(
		asked: ReadonlyMap<
			AgentId,
			{
				readonly profile: AgentProfile;
				readonly launch: AgentLaunch["kind"] | undefined;
			}
		>,
		signIn: TailscaleSignIn,
	): AgentReconciliation {
		const observations = [];
		for (const [id, about] of asked) {
			if (this.#options.model().workspaceForAgent(id) === undefined) continue;
			// Its pane says why its own launch failed.
			if (about.launch === "failed") continue;
			const notStarted = about.launch !== undefined;
			if (about.profile.presentation === "gui" && !notStarted)
				this.#conversations.registry.get(id)?.reattach();
			observations.push(
				this.#standingObservation(id, machineSignInFailure(signIn, notStarted)),
			);
		}
		return { observations, exited: [] };
	}
}

/**
 * What the pane of an Agent on a held machine says: the sign-in, where
 * to make it, and — for one that has not started — that it starts once
 * the machine is there.
 */
function machineSignInFailure(
	signIn: TailscaleSignIn,
	notStarted: boolean,
): AgentFailure {
	const { host } = signIn;
	const then: Reason = notStarted
		? {
				message: `DevHub starts this Agent on ${host} once it can connect.`,
				shown: `${host} に接続できるようになったら、このエージェントを起動します。`,
			}
		: {
				message: `DevHub follows this Agent on ${host} again once it can connect.`,
				shown: `${host} に接続できるようになったら、このエージェントの会話の続きを表示します。`,
			};
	return signIn.kind === "waiting"
		? {
				code: "machine_sign_in",
				reason: {
					message: `Sign in to Tailscale for ${host}. ${then.message}`,
					shown: `お知らせから ${host} の Tailscale にサインインしてください。${then.shown}`,
				},
				signIn: {
					state: "waiting",
					host,
					...(signIn.url === undefined ? {} : { url: signIn.url }),
				},
			}
		: {
				code: "machine_sign_in",
				reason: reasonIn(
					signInReason(signIn),
					(why) => `${why} Retry signs in again. ${then.message}`,
					(why) =>
						`${why}「${RETRY_LABEL}」でもう一度サインインします。${then.shown}`,
				),
				signIn: { state: "failed", host },
			};
}
