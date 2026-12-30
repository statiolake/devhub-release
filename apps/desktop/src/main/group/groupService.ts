/**
 * The Workspaces' group chats (`docs/group-chat.md`): the rules are the model's
 * (`model/group.ts`); this holds each Workspace's group, keeps it
 * (`groupStore.ts`), feeds the reducer the agents' facts, and carries its one
 * output, a member's group turn, as words held for it.
 */

import { contextText } from "../../model/modelContext.js";
import { timeLength } from "../../model/amounts.js";
import { AGENT_ENDED } from "../../model/failureCatalogue.js";
import { commandTitle } from "../../model/commands.js";
import type { AgentId, WorkspaceId } from "../../model/ids.js";
import { failureText } from "../../model/failure.js";
import type { Wording } from "../../model/notice.js";
import {
	catchUp,
	drawnOrder,
	emptyGroup,
	groupStep,
	GroupRefused,
	handleFor,
	headerRange,
	mentionsIn,
	type GroupFloor,
	type GroupInput,
	type GroupState,
	type GroupStep,
	handleOf,
	GROUP_IS_EMPTY,
	NOT_A_MEMBER,
	maySkip,
} from "../../model/group.js";
import {
	type Transcript,
	isTold,
	type PendingId,
	originOf,
} from "../../model/conversation.js";
import { readBack } from "../../model/agentReading.js";
import {
	turnReadable,
	turnWordsAfter,
	noAnswer,
	TURNS_UNREAD,
} from "../../model/turns.js";
import { silentTooLong, type NetworkRead } from "../../model/memberState.js";
import type { WordsOutcome } from "../agent/conversation/heldRecord.js";
import type { GroupStore } from "./groupStore.js";
import type { GroupWire } from "../../ipc/group.js";
import type { Agent } from "../../model/agent.js";
import { agentAtWork } from "../../model/agentStatus.js";
import type { GroupChatPages } from "../shell/groupChatPages.js";

export interface GroupPorts {
	readonly agents: () => readonly Agent[];
	/** `orchestratorOwns`. */
	readonly orchestrators: (agent: Agent) => boolean;
	readonly network: NetworkRead;
	/** Undefined: the Workspace is not open. */
	readonly workspaceName: (workspaceId: WorkspaceId) => string | undefined;
	readonly transcript: (agentId: AgentId) => Promise<Transcript>;
	/** Never interrupting. `delivered` is told once what became of it. */
	readonly queue: (
		agentId: AgentId,
		text: string,
		delivered: (result: WordsOutcome) => void,
	) => PendingId;
	/** Take a queued message back. */
	readonly withdraw: (agentId: AgentId, injectionId: PendingId) => void;
	readonly failed: (said: Wording) => void;
	readonly changed: GroupChatPages["publish"];
	/** `[agents] group_budget`: what a new group starts with. */
	readonly budget: () => number;
	/** The draw of a `@全員`'s order: in [0, 1). */
	readonly random?: () => number;
	readonly now?: () => number;
	/** Runs `run` every `ms`, until the function returned is called. */
	readonly every?: (ms: number, run: () => void) => () => void;
}

/**
 * Agents who joined together (`GroupService.joinTogether`), while the group is
 * as that left it.
 */
export interface Joining {
	/**
	 * Take them out as if they had never joined, the log without a line of it, so
	 * no member is ever told. Only while nothing else has happened in the group
	 * since; it answers whether it did.
	 */
	readonly takeOut: () => boolean;
	/**
	 * Their being taken out moves it on too. At once if the group has moved on
	 * already.
	 */
	readonly onceMoved: (run: () => void) => void;
}

/** While nothing else moves. */
export const GROUP_TURN_EVERY_MS = 2_000;

/** In a group's list of who may join and on the Orchestrator's row alike. */
const NOT_THE_ORCHESTRATORS =
	"Orchestrator のエージェント (Orchestrator とそのワークスペースのエージェント、管理下のエージェント) はグループに入れません。";

export const NO_GROUP_ON_THE_ORCHESTRATORS_ROW = `Orchestrator の行ではグループを開けません: ${NOT_THE_ORCHESTRATORS}サイドバーでほかのワークスペースの行を右クリックして「${commandTitle("show_group")}」を選ぶか、そのワークスペースを選んでから「${commandTitle("show_group")}」を実行してください。`;

/** Undefined: it can. */
function joinRefusal(agent: Agent, orchestrators: boolean): string | undefined {
	if (!turnReadable(agent))
		return `ターミナル (TUI) のエージェントはグループに入れません: ${TURNS_UNREAD}、発言を受け取れません。GUI エージェントとして開いてください。`;
	if (orchestrators) return NOT_THE_ORCHESTRATORS;
	return undefined;
}

/** A turn in flight: its message as it is held for the agent, by id. */
interface Flight {
	readonly floor: GroupFloor;
	readonly injection: PendingId;
}

export class GroupService {
	/** Written by `#put` alone. */
	readonly #groups = new Map<WorkspaceId, GroupState>();
	/** `Joining.onceMoved`. */
	readonly #onceMoved = new Map<WorkspaceId, () => void>();
	readonly #flights = new Map<WorkspaceId, Flight>();
	/** Floors read back from the store, not yet found in their conversation. */
	readonly #restored = new Set<WorkspaceId>();
	/** Conversations being read for a floor's turn, by Workspace. */
	readonly #reading = new Set<WorkspaceId>();
	readonly #unread = new Set<WorkspaceId>();
	#ticker: (() => void) | undefined;

	constructor(
		private readonly ports: GroupPorts,
		private readonly store: GroupStore,
	) {
		const { groups, refused } = store.load();
		for (const said of refused) ports.failed(said);
		for (const [workspaceId, state] of groups) {
			this.#put(workspaceId, state);
			if (state.floor !== undefined) this.#restored.add(workspaceId);
		}
	}

	#now(): number {
		return this.ports.now?.() ?? Date.now();
	}

	/** Undefined: there is no group. */
	#put(workspaceId: WorkspaceId, state: GroupState | undefined): void {
		if (state === undefined) this.#groups.delete(workspaceId);
		else this.#groups.set(workspaceId, state);
		const moved = this.#onceMoved.get(workspaceId);
		this.#onceMoved.delete(workspaceId);
		moved?.();
	}

	state(workspaceId: WorkspaceId): GroupState {
		return this.#groups.get(workspaceId) ?? emptyGroup(this.ports.budget());
	}

	groupOf(agentId: AgentId): WorkspaceId | undefined {
		for (const [workspaceId, state] of this.#groups)
			if (state.members.some((one) => one.agentId === agentId))
				return workspaceId;
		return undefined;
	}

	/** Refused (`GroupRefused`): nothing changed. */
	#step(workspaceId: WorkspaceId, input: GroupInput): GroupStep {
		const before = this.state(workspaceId);
		const step = groupStep(before, input, this.#now());
		this.#put(workspaceId, step.state);
		this.store.append(workspaceId, step.logged);
		this.store.save(workspaceId, step.state);
		if (step.logged.some((entry) => entry.kind === "said"))
			this.#unread.add(workspaceId);
		if (step.withdraw !== undefined) {
			const flight = this.#flights.get(workspaceId);
			this.#flights.delete(workspaceId);
			if (flight !== undefined)
				this.ports.withdraw(step.withdraw.agentId, flight.injection);
		}
		if (before.floor !== undefined && step.state.floor === undefined)
			this.#flights.delete(workspaceId);
		if (step.deliver !== undefined) this.#deliver(workspaceId, step.deliver);
		this.#tick();
		this.ports.changed(workspaceId);
		return step;
	}

	#deliver(workspaceId: WorkspaceId, floor: GroupFloor): void {
		const agent = this.ports.agents().find((one) => one.id === floor.agentId);
		const state = this.state(workspaceId);
		const member = state.members.find((one) => one.agentId === floor.agentId);
		const now = agent?.reading.modelContext;
		const context = now === undefined ? undefined : contextText(now);
		const rules =
			member?.rulesIn === undefined || member.rulesIn !== context
				? { workspace: this.ports.workspaceName(workspaceId) ?? workspaceId }
				: undefined;
		let injection: PendingId;
		try {
			injection = this.ports.queue(
				floor.agentId,
				catchUp(state, floor.agentId, rules),
				(result) => {
					this.#settled(workspaceId, floor, context, result);
				},
			);
		} catch (error: unknown) {
			const why = failureText(error);
			this.#fail(workspaceId, floor, `its message could not be queued: ${why}`);
			return;
		}
		this.#flights.set(workspaceId, { floor, injection });
	}

	#settled(
		workspaceId: WorkspaceId,
		floor: GroupFloor,
		context: string | undefined,
		result: WordsOutcome,
	): void {
		if (this.#flights.get(workspaceId)?.floor !== floor) return;
		if (result.kind === "written") {
			this.#step(workspaceId, {
				kind: "written",
				agentId: floor.agentId,
				receipt: result.written,
				context,
			});
			return;
		}
		this.#fail(
			workspaceId,
			floor,
			"its message was never delivered (taken back, or the agent ended)",
		);
	}

	#fail(workspaceId: WorkspaceId, floor: GroupFloor, why: string): void {
		const state = this.state(workspaceId);
		if (state.floor?.agentId !== floor.agentId) return;
		const handle = handleOf(state.members, floor.agentId);
		this.#step(workspaceId, {
			kind: "failed",
			agentId: floor.agentId,
			reason: why,
		});
		this.#turnFailed(handle, why);
	}

	#tick(): void {
		const flying = [...this.#groups.values()].some(
			(one) => one.floor !== undefined,
		);
		if (flying && this.#ticker === undefined && this.ports.every !== undefined)
			this.#ticker = this.ports.every(GROUP_TURN_EVERY_MS, () => {
				this.observe();
			});
		if (!flying && this.#ticker !== undefined) {
			this.#ticker();
			this.#ticker = undefined;
		}
	}

	observe(): void {
		const agents = new Map(this.ports.agents().map((one) => [one.id, one]));
		for (const [workspaceId, state] of [...this.#groups]) {
			if (this.ports.workspaceName(workspaceId) === undefined) {
				this.#put(workspaceId, undefined);
				this.#flights.delete(workspaceId);
				this.#restored.delete(workspaceId);
				this.store.save(workspaceId, undefined);
				continue;
			}
			for (const member of state.members) {
				const agent = agents.get(member.agentId);
				if (agent === undefined)
					this.#leave(workspaceId, member.agentId, AGENT_ENDED);
				else if (this.ports.orchestrators(agent))
					this.#leave(
						workspaceId,
						member.agentId,
						"Orchestrator の管理下に入りました",
					);
			}
			this.#watch(workspaceId, agents);
		}
		this.#tick();
	}

	#leave(workspaceId: WorkspaceId, agentId: AgentId, why: string): void {
		const state = this.state(workspaceId);
		const floor = state.floor;
		const handle = handleOf(state.members, agentId);
		this.#step(workspaceId, { kind: "leave", agentId, reason: why });
		if (floor?.agentId === agentId)
			this.#turnFailed(handle, `the member left during its turn: ${why}`);
	}

	#turnFailed(handle: string, technical: string): void {
		this.ports.failed({
			summary: `グループの ${handle} の番が失敗しました。`,
			technical,
		});
	}

	#watch(workspaceId: WorkspaceId, agents: ReadonlyMap<AgentId, Agent>): void {
		const floor = this.state(workspaceId).floor;
		if (floor === undefined || this.#reading.has(workspaceId)) return;
		const agent = agents.get(floor.agentId);
		if (agent === undefined) return;
		const restored = this.#restored.has(workspaceId);
		if (!restored && floor.stage === "queued") return;
		// Not `agentAtTurn`: what a turn left running in the background is that too,
		// and holds no floor.
		const busy =
			agent.status === "working" || agent.status === "waiting" || agent.sending;
		if (!restored && floor.stage === "written") {
			const since = silentTooLong(
				agent.reading.injection.silentSince,
				this.ports.network,
				this.#now(),
			);
			if (since !== undefined) {
				this.#fail(
					workspaceId,
					floor,
					`its CLI has not taken the group's message for ${timeLength(this.#now() - since, { language: "en" })}`,
				);
				return;
			}
			if (
				!readBack(agent.reading.injection.written, floor.receipt ?? 0) ||
				busy
			)
				return;
		}
		if (restored && busy) return;
		this.#reading.add(workspaceId);
		void this.ports
			.transcript(floor.agentId)
			.then((transcript) => {
				this.#reading.delete(workspaceId);
				if (this.state(workspaceId).floor !== floor) return;
				this.#read(workspaceId, floor, transcript, restored);
			})
			.catch((error: unknown) => {
				this.#reading.delete(workspaceId);
				if (this.state(workspaceId).floor !== floor) return;
				this.#fail(
					workspaceId,
					floor,
					`its conversation could not be read: ${failureText(error)}`,
				);
			});
	}

	#read(
		workspaceId: WorkspaceId,
		floor: GroupFloor,
		transcript: Transcript,
		restored: boolean,
	): void {
		if (transcript.state.kind === "connecting") return;
		const { entries } = transcript;
		const at = entries.findLastIndex(
			(entry) => isTold(entry) && entry.origin === "group",
		);
		const message = at < 0 ? undefined : entries[at];
		const ours =
			message?.kind === "user" && headerRange(message.text)?.to === floor.upTo;
		if (!ours || message?.kind !== "user") {
			// Not in its conversation yet: still on its way, or held again since its CLI
			// refused it.
			if (
				transcript.sending.some((one) => one.origin === "group") ||
				transcript.pending.some((one) => originOf(one) === "group")
			)
				return;
			if (restored) {
				this.#restored.delete(workspaceId);
				if (floor.stage === "queued") {
					this.#deliver(workspaceId, floor);
					return;
				}
				this.#fail(
					workspaceId,
					floor,
					"DevHub restarted while its message was being sent and cannot tell whether it arrived: it is not sent again. Write to the group again if it is needed.",
				);
				return;
			}
			this.#fail(
				workspaceId,
				floor,
				"the group's message is not in its conversation (the CLI never took it)",
			);
			return;
		}
		if (restored) {
			this.#restored.delete(workspaceId);
			if (floor.stage === "queued")
				this.#step(workspaceId, {
					kind: "written",
					agentId: floor.agentId,
					receipt: undefined,
					context: undefined,
				});
		}
		const turn = turnWordsAfter(entries, at);
		const none = noAnswer(transcript, message, turn);
		if (none !== undefined) {
			this.#fail(workspaceId, this.state(workspaceId).floor!, none.message);
			return;
		}
		if (!turn.over) return;
		this.#step(workspaceId, {
			kind: "answered",
			agentId: floor.agentId,
			words: turn.text,
		});
	}

	/**
	 * The person's message, to the members it `@mentions`. A mention of no member
	 * sends nothing: it is logged and refused.
	 */
	send(workspaceId: WorkspaceId, text: string): void {
		const state = this.state(workspaceId);
		if (state.members.length === 0)
			throw new GroupRefused(`${GROUP_IS_EMPTY}。`);
		const { agentIds, everyone, unknown } = mentionsIn(text, state.members);
		if (unknown.length > 0) {
			const words = `宛先 ${unknown.map((one) => `@${one}`).join(", ")} はメンバーではないため、送信しませんでした。`;
			this.#step(workspaceId, { kind: "note", text: words });
			throw new GroupRefused(words);
		}
		this.#step(workspaceId, {
			kind: "person",
			text,
			order: everyone
				? drawnOrder(
						state.members.map((one) => one.agentId),
						this.ports.random,
					)
				: agentIds,
			drawn: everyone,
		});
	}

	join(workspaceId: WorkspaceId, agentId: AgentId): void {
		const agent = this.#joiner(workspaceId, agentId);
		const state = this.state(workspaceId);
		if (!this.#groups.has(workspaceId)) this.#put(workspaceId, state);
		this.#step(workspaceId, {
			kind: "join",
			agentId,
			handle: handleFor(
				agent.name,
				state.members.map((one) => one.handle),
			),
			cli: agent.profile.kind,
		});
	}

	/** Refused (`GroupRefused`) when it may not join. */
	#joiner(workspaceId: WorkspaceId, agentId: AgentId): Agent {
		const agent = this.ports.agents().find((one) => one.id === agentId);
		if (agent === undefined || agent.workspaceId !== workspaceId)
			throw new GroupRefused(
				"そのエージェントはこのワークスペースにいません。",
			);
		const refusal = joinRefusal(agent, this.ports.orchestrators(agent));
		if (refusal !== undefined) throw new GroupRefused(refusal);
		return agent;
	}

	/** Every one of `agentIds` joins, or, when one may not, none does. */
	joinTogether(
		workspaceId: WorkspaceId,
		agentIds: readonly AgentId[],
	): Joining {
		for (const agentId of agentIds) this.#joiner(workspaceId, agentId);
		const was = this.#groups.get(workspaceId);
		for (const agentId of agentIds) this.join(workspaceId, agentId);
		const joined = this.#groups.get(workspaceId);
		const moved = () => this.#groups.get(workspaceId) !== joined;
		return {
			takeOut: () => {
				if (moved()) return false;
				this.#put(workspaceId, was);
				if (was === undefined) this.store.save(workspaceId, undefined);
				else this.store.putBack(workspaceId, was);
				this.ports.changed(workspaceId);
				return true;
			},
			onceMoved: (run) => {
				if (moved()) run();
				else this.#onceMoved.set(workspaceId, run);
			},
		};
	}

	leave(workspaceId: WorkspaceId, agentId: AgentId): void {
		this.#leave(workspaceId, agentId, "マスターが外しました");
	}

	rename(workspaceId: WorkspaceId, agentId: AgentId, handle: string): void {
		this.#step(workspaceId, { kind: "rename", agentId, handle });
	}

	skip(workspaceId: WorkspaceId): void {
		this.#step(workspaceId, { kind: "skip" });
	}

	continueHeld(workspaceId: WorkspaceId, by: number): void {
		this.#step(workspaceId, { kind: "continue", by });
	}

	stopHeld(workspaceId: WorkspaceId): void {
		this.#step(workspaceId, { kind: "stop" });
	}

	setBudget(workspaceId: WorkspaceId, budget: number): void {
		this.#step(workspaceId, { kind: "budget", budget });
	}

	read(workspaceId: WorkspaceId): void {
		if (this.#unread.delete(workspaceId)) this.ports.changed(workspaceId);
	}

	/** `devhub --tell group ask`: the answer, one line per handle. */
	ask(callerId: AgentId | undefined, handles: readonly string[]): string {
		const workspaceId =
			callerId === undefined ? undefined : this.groupOf(callerId);
		if (workspaceId === undefined) throw new GroupRefused(NOT_A_MEMBER);
		return this.#step(workspaceId, { kind: "ask", by: callerId, handles })
			.answer!;
	}

	/**
	 * Why `callerId` may not `agent send` to `targetId`: both are members of one
	 * group, where the floor is handed over with `group ask`, so nobody talks past
	 * the budget. Undefined: it may.
	 */
	sendRefusal(
		callerId: AgentId | undefined,
		targetId: AgentId,
	): string | undefined {
		if (callerId === undefined) return undefined;
		const group = this.groupOf(callerId);
		if (group === undefined || this.groupOf(targetId) !== group)
			return undefined;
		return "そのエージェントとは同じグループのメンバーなので、話すのはグループを通してください。何も送っていません。グループの番の最後のテキストが、全員への発言になります。返事が要るなら、番の中で `devhub --tell group ask <handle>` で指名してください。`agent read` と `agent wait` は使えます。";
	}

	/** For the page and `group show`. */
	wire(workspaceId: WorkspaceId): GroupWire {
		const state = this.state(workspaceId);
		const agents = this.ports.agents();
		const byId = new Map(agents.map((one) => [one.id, one]));
		const handle = (agentId: AgentId) => handleOf(state.members, agentId);
		const floor = state.floor;
		const floorAgent =
			floor === undefined ? undefined : byId.get(floor.agentId);
		return {
			workspaceId,
			members: state.members.map((one) => ({
				agentId: one.agentId,
				handle: one.handle,
				name: byId.get(one.agentId)?.name ?? one.handle,
				kind: one.kind,
				status: byId.get(one.agentId)?.status ?? "unknown",
			})),
			others: agents
				.filter(
					(one) =>
						one.workspaceId === workspaceId &&
						!state.members.some((member) => member.agentId === one.id),
				)
				.map((one) => {
					const refusal = joinRefusal(one, this.ports.orchestrators(one));
					return {
						agentId: one.id,
						name: one.name,
						...(refusal === undefined ? {} : { refusal }),
					};
				}),
			log: state.log,
			...(floor === undefined
				? {}
				: {
						floor: {
							agentId: floor.agentId,
							handle: handle(floor.agentId),
							state:
								floor.stage === "written"
									? floorAgent?.status === "waiting"
										? "asking"
										: "answering"
									: floorAgent !== undefined && agentAtWork(floorAgent.status)
										? "busy"
										: floorAgent?.status === "waiting"
											? "asking"
											: "waiting",
							skippable: maySkip(floor),
						},
					}),
			queue: state.queue.map((due) => handle(due.agentId)),
			held: state.held.map((one) => `${one.by} → ${handle(one.agentId)}`),
			left: state.round.left,
			budget: state.budget,
			unread: this.#unread.has(workspaceId),
		};
	}

	dispose(): void {
		this.#ticker?.();
		this.#ticker = undefined;
	}
}
