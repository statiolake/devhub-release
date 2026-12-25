/**
 * The Workspaces' group chats (`docs/group-chat.md`): the rules are the
 * model's (`model/group.ts`); this holds each Workspace's group, keeps it
 * (`groupStore.ts`), feeds the reducer the agents' facts, and carries its
 * one output — a member's group turn — as words held for it:
 *
 * - **Delivery**: the floor's message (`catchUp`) is queued with origin
 *   `group`, never interrupting, so it waits for the member to be at its
 *   prompt (`working` or `waiting`: nothing is sent). Nothing else is ever
 *   sent to catch a member up: what it did not hear rides on its next turn.
 * - **Answered** is read off the member's conversation, as a fork's turn
 *   is: the facts reached the write's receipt, the member is neither at
 *   work nor asking nor still sending, and a turn ended after the group's
 *   message (`turnWordsAfter`): its last words are the 発言.
 * - **Failed**: the queue settled it unsent, the message was dropped, the
 *   turn was interrupted or failed, or nothing took it for
 *   `SILENT_TURN_MS`. Each is a log line and a notice; the floor moves on
 *   and the member's cursor stays.
 * - **After a restart** the turn in flight is read from the member's
 *   conversation by its last `group` message and the range its header
 *   carries: ended, the 発言 is logged once; running, the group waits;
 *   never arrived (it was still queued), it is sent once; written and not
 *   found, DevHub cannot tell, so it is not sent again and the log says so.
 */

import { failureText } from "../../model/failure.js";
import type { Wording } from "../../model/notice.js";
import {
	catchUp,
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
} from "../../model/group.js";
import type { Transcript } from "../../model/conversation.js";
import { turnReadable, turnWordsAfter } from "../../model/turns.js";
import { silentTooLong, type NetworkRead } from "../../model/memberState.js";
import type { WordsOutcome } from "../agent/conversation/heldRecord.js";
import type { GroupStore } from "./groupStore.js";
import type { GroupWire } from "../../ipc/group.js";
import { agentAtWork, type AgentStatus } from "../../model/agentStatus.js";

/** An agent as the group reads it, each round. */
export interface GroupAgentNow {
	readonly id: string;
	readonly name: string;
	readonly workspaceId: string;
	readonly status: AgentStatus;
	readonly presentation: "gui" | "tui";
	/** The orchestrator's (`orchestratorOwns`): in its Workspace, or managed by it. */
	readonly orchestrators: boolean;
	/** Its CLI (`claude`, `codex`). */
	readonly kind: string;
	/** Its conversation's `written`, read with `status`. */
	readonly written?: number;
	/** Words for it wait to be sent, or are in flight. */
	readonly sending?: boolean;
	/** Since when DevHub's words have waited for it untaken and silent. */
	readonly silentSince?: number;
	/** Which context a message sent now lands in (`contextKey`). */
	readonly contextKey?: string;
}

export interface GroupPorts {
	readonly agents: () => readonly GroupAgentNow[];
	readonly network: NetworkRead;
	/** The Workspace's name; undefined: it is not open. */
	readonly workspaceName: (workspaceId: string) => string | undefined;
	/** The member's conversation as it stands. */
	readonly transcript: (agentId: string) => Promise<Transcript>;
	/**
	 * Queue `text` for the agent with origin `group`, never interrupting:
	 * the injection's id. `delivered` is told once what became of it.
	 */
	readonly queue: (
		agentId: string,
		text: string,
		delivered: (result: WordsOutcome) => void,
	) => string;
	/** Take a queued message back (a skip, a member that left). */
	readonly withdraw: (agentId: string, injectionId: string) => void;
	/** Something failed, for the person's notice. */
	readonly failed: (said: Wording) => void;
	/** The group of `workspaceId` moved: its page is told. */
	readonly changed: (workspaceId: string) => void;
	/** `[agents] group_budget`: a new group's control starts there. */
	readonly budget: () => number;
	/** The draw of an order with no mention: in [0, 1). */
	readonly random?: () => number;
	readonly now?: () => number;
	readonly every?: (ms: number, run: () => void) => { cancel(): void };
}

/** Agents who joined together (`GroupService.joinTogether`), while the group is as that left it. */
export interface Joining {
	/**
	 * Take them out as if they had never joined: the group is as it was, its
	 * log without a line of it, so no member is ever told. Only while nothing
	 * else has happened in the group since; it answers whether it did.
	 */
	readonly takeOut: () => boolean;
	/** Run `run` once the group has moved on from it (their being taken out too); at once if it has already. */
	readonly onceMoved: (run: () => void) => void;
}

/** How often a turn in flight is read again while nothing else moves. */
export const GROUP_TURN_EVERY_MS = 2_000;

/** Why the Orchestrator's agents are in no group, in its members' list and on its row alike. */
const NOT_THE_ORCHESTRATORS =
	"Orchestrator のエージェント (Orchestrator とそのワークスペースのエージェント、管理下のエージェント) はグループに入れません。";

/** Why `show_group` opens no group on the Orchestrator's row, and where one is opened. */
export const NO_GROUP_ON_THE_ORCHESTRATORS_ROW = `Orchestrator の行ではグループチャットを開けません: ${NOT_THE_ORCHESTRATORS}サイドバーでほかのワークスペースの行を右クリックして「グループを開く」を選ぶか、そのワークスペースを選んでから「グループを開く」を実行してください。`;

/** Why an agent cannot join a group; undefined: it can. */
export function joinRefusal(agent: GroupAgentNow): string | undefined {
	if (!turnReadable(agent))
		return "ターミナル (TUI) のエージェントはグループに入れません: DevHub はそのターンを読めないため、発言を受け取れません。GUI エージェントとして開いてください。";
	if (agent.orchestrators) return NOT_THE_ORCHESTRATORS;
	return undefined;
}

/** A turn in flight: its message as it is held for the agent, by id. */
interface Flight {
	readonly floor: GroupFloor;
	readonly injection: string;
}

export class GroupService {
	/** Written by `#put` alone. */
	readonly #groups = new Map<string, GroupState>();
	/** What waits for a Workspace's group to move on (`Joining.onceMoved`). */
	readonly #onceMoved = new Map<string, () => void>();
	readonly #flights = new Map<string, Flight>();
	/** Floors read back from the store, not yet found in their conversation. */
	readonly #restored = new Set<string>();
	/** Conversations being read for a floor's turn, by Workspace. */
	readonly #reading = new Set<string>();
	readonly #unread = new Set<string>();
	#ticker: { cancel(): void } | undefined;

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

	/** The group of `workspaceId` is now `state`, or (undefined) there is none. */
	#put(workspaceId: string, state: GroupState | undefined): void {
		if (state === undefined) this.#groups.delete(workspaceId);
		else this.#groups.set(workspaceId, state);
		const moved = this.#onceMoved.get(workspaceId);
		this.#onceMoved.delete(workspaceId);
		moved?.();
	}

	/** The group of `workspaceId`, empty when it has none. */
	state(workspaceId: string): GroupState {
		return this.#groups.get(workspaceId) ?? emptyGroup(this.ports.budget());
	}

	/** The Workspace whose group `agentId` is a member of. */
	groupOf(agentId: string): string | undefined {
		for (const [workspaceId, state] of this.#groups)
			if (state.members.some((one) => one.agentId === agentId))
				return workspaceId;
		return undefined;
	}

	/**
	 * One step of the group: kept, its log appended, its turn handed out or
	 * taken back, its page told. Refused (`GroupRefused`): nothing changed.
	 */
	#step(workspaceId: string, input: GroupInput): GroupStep {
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

	/** Hand the floor's turn out: its message, queued for its member. */
	#deliver(workspaceId: string, floor: GroupFloor): void {
		const agent = this.ports.agents().find((one) => one.id === floor.agentId);
		const state = this.state(workspaceId);
		const member = state.members.find((one) => one.agentId === floor.agentId);
		const context = agent?.contextKey;
		const rules =
			member?.rulesIn === undefined || member.rulesIn !== context
				? { workspace: this.ports.workspaceName(workspaceId) ?? workspaceId }
				: undefined;
		let injection: string;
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

	/** What became of the floor's message. */
	#settled(
		workspaceId: string,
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

	/** The floor's turn failed: a log line, and a notice. */
	#fail(workspaceId: string, floor: GroupFloor, why: string): void {
		const state = this.state(workspaceId);
		if (state.floor?.agentId !== floor.agentId) return;
		const handle =
			state.members.find((one) => one.agentId === floor.agentId)?.handle ??
			floor.agentId;
		this.#step(workspaceId, {
			kind: "failed",
			agentId: floor.agentId,
			reason: why,
		});
		this.ports.failed({
			summary: `グループの ${handle} の番が失敗しました。`,
			technical: why,
		});
	}

	/** While a turn is in flight, read again every so often. */
	#tick(): void {
		const flying = [...this.#groups.values()].some(
			(one) => one.floor !== undefined,
		);
		if (flying && this.#ticker === undefined && this.ports.every !== undefined)
			this.#ticker = this.ports.every(GROUP_TURN_EVERY_MS, () => {
				this.observe();
			});
		if (!flying && this.#ticker !== undefined) {
			this.#ticker.cancel();
			this.#ticker = undefined;
		}
	}

	/**
	 * Read the agents as they stand: a member whose agent went, or became
	 * the orchestrator's, leaves; a Workspace gone takes its group; the turn
	 * in flight is read off its member.
	 */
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
					this.#leave(
						workspaceId,
						member.agentId,
						"エージェントが終了しました",
					);
				else if (agent.orchestrators)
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

	#leave(workspaceId: string, agentId: string, why: string): void {
		const state = this.state(workspaceId);
		const floor = state.floor;
		const handle =
			state.members.find((one) => one.agentId === agentId)?.handle ?? agentId;
		this.#step(workspaceId, { kind: "leave", agentId, reason: why });
		if (floor?.agentId === agentId)
			this.ports.failed({
				summary: `グループの ${handle} の番が失敗しました。`,
				technical: `the member left during its turn: ${why}`,
			});
	}

	/** The floor's turn, read off its member now. */
	#watch(
		workspaceId: string,
		agents: ReadonlyMap<string, GroupAgentNow>,
	): void {
		const floor = this.state(workspaceId).floor;
		if (floor === undefined || this.#reading.has(workspaceId)) return;
		const agent = agents.get(floor.agentId);
		if (agent === undefined) return;
		const restored = this.#restored.has(workspaceId);
		if (!restored && floor.stage === "queued") return;
		const busy =
			agent.status === "working" ||
			agent.status === "waiting" ||
			agent.sending === true;
		if (!restored && floor.stage === "written") {
			const since = silentTooLong(
				agent.silentSince,
				this.ports.network,
				this.#now(),
			);
			if (since !== undefined) {
				this.#fail(
					workspaceId,
					floor,
					`its CLI has not taken the group's message for ${String(Math.round((this.#now() - since) / 60_000))} minutes`,
				);
				return;
			}
			if ((agent.written ?? 0) < (floor.receipt ?? 0) || busy) return;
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

	/** What the member's conversation says of the floor's turn. */
	#read(
		workspaceId: string,
		floor: GroupFloor,
		transcript: Transcript,
		restored: boolean,
	): void {
		if (transcript.state.phase === "connecting") return;
		const { entries } = transcript;
		let at = -1;
		for (let index = entries.length - 1; index >= 0; index -= 1) {
			const entry = entries[index]!;
			if (
				entry.kind === "user" &&
				entry.parent === null &&
				entry.origin === "group"
			) {
				at = index;
				break;
			}
		}
		const message = at < 0 ? undefined : entries[at];
		const ours =
			message?.kind === "user" && headerRange(message.text)?.to === floor.upTo;
		if (!ours || message?.kind !== "user") {
			// Not in its conversation yet: still on its way, or held again since
			// its CLI refused it.
			if (
				transcript.sending.some((one) => one.origin === "group") ||
				transcript.pending.some((one) => one.devhub?.origin === "group")
			)
				return;
			if (restored) {
				this.#restored.delete(workspaceId);
				if (floor.stage === "queued") {
					// It never arrived: sent once.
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
		const dropped =
			message.send === undefined
				? undefined
				: transcript.dropped.find((one) => one.send === message.send);
		if (dropped !== undefined) {
			this.#fail(
				workspaceId,
				this.state(workspaceId).floor!,
				`its CLI dropped the group's message (${dropped.reason})`,
			);
			return;
		}
		const turn = turnWordsAfter(entries, at);
		if (!turn.over) return;
		const now = this.state(workspaceId).floor!;
		if (turn.outcome !== "completed") {
			this.#fail(workspaceId, now, `its turn ended ${turn.outcome ?? "?"}`);
			return;
		}
		this.#step(workspaceId, {
			kind: "answered",
			agentId: floor.agentId,
			words: turn.text,
		});
	}

	// ------------------------------------------------------------ the person

	/**
	 * The person's message: to the members it `@mentions`, in the order
	 * mentioned, or for `@全員` to every member in an order drawn now
	 * (recorded with it); with no mention, to nobody: said and no more. A
	 * mention of no member sends nothing: it is logged and refused.
	 */
	send(workspaceId: string, text: string): void {
		const state = this.state(workspaceId);
		if (state.members.length === 0)
			throw new GroupRefused("グループにメンバーがいません。");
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
				? this.#draw(state.members.map((one) => one.agentId))
				: agentIds,
			drawn: everyone,
		});
	}

	/** A random order of `ids` (Fisher–Yates on the ports' source). */
	#draw(ids: readonly string[]): readonly string[] {
		const random = this.ports.random ?? Math.random;
		const order = [...ids];
		for (let index = order.length - 1; index > 0; index -= 1) {
			const other = Math.floor(random() * (index + 1));
			[order[index], order[other]] = [order[other]!, order[index]!];
		}
		return order;
	}

	join(workspaceId: string, agentId: string): void {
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
			cli: agent.kind,
		});
	}

	/** The Agent as it joins; refused (`GroupRefused`) when it may not. */
	#joiner(workspaceId: string, agentId: string): GroupAgentNow {
		const agent = this.ports.agents().find((one) => one.id === agentId);
		if (agent === undefined || agent.workspaceId !== workspaceId)
			throw new GroupRefused(
				"そのエージェントはこのワークスペースにいません。",
			);
		const refusal = joinRefusal(agent);
		if (refusal !== undefined) throw new GroupRefused(refusal);
		return agent;
	}

	/**
	 * Every one of `agentIds` joins, or, when one may not, none does. What
	 * takes them out again is the answer's.
	 */
	joinTogether(workspaceId: string, agentIds: readonly string[]): Joining {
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

	leave(workspaceId: string, agentId: string): void {
		this.#leave(workspaceId, agentId, "マスターが外しました");
	}

	rename(workspaceId: string, agentId: string, handle: string): void {
		this.#step(workspaceId, { kind: "rename", agentId, handle });
	}

	skip(workspaceId: string): void {
		this.#step(workspaceId, { kind: "skip" });
	}

	continueHeld(workspaceId: string, by: number): void {
		this.#step(workspaceId, { kind: "continue", by });
	}

	stopHeld(workspaceId: string): void {
		this.#step(workspaceId, { kind: "stop" });
	}

	setBudget(workspaceId: string, budget: number): void {
		this.#step(workspaceId, { kind: "budget", budget });
	}

	/** The group's tab is on screen: what came is read. */
	read(workspaceId: string): void {
		if (this.#unread.delete(workspaceId)) this.ports.changed(workspaceId);
	}

	// ------------------------------------------------------------ the members

	/** `devhub --tell group ask`: the answer, one line per handle. Refused: `GroupRefused`. */
	ask(callerId: string | undefined, handles: readonly string[]): string {
		const workspaceId =
			callerId === undefined ? undefined : this.groupOf(callerId);
		if (workspaceId === undefined)
			throw new GroupRefused(
				"you are not a member of a group: only a group's members hand the floor over (the person adds agents on a Workspace's グループ tab).",
			);
		return this.#step(workspaceId, { kind: "ask", by: callerId, handles })
			.answer!;
	}

	/**
	 * Why `callerId` may not `agent send` to `targetId`: both are members of
	 * one group, where the floor is handed over with `group ask` (so nobody
	 * talks past the budget). Undefined: it may.
	 */
	sendRefusal(
		callerId: string | undefined,
		targetId: string,
	): string | undefined {
		if (callerId === undefined) return undefined;
		const group = this.groupOf(callerId);
		if (group === undefined || this.groupOf(targetId) !== group)
			return undefined;
		return "you and that agent are members of one group chat: talk to it through the group. Your turn's final text is your 発言 to everyone; hand it the floor with `devhub --tell group ask <handle>` during your group turn. `agent read` and `agent wait` stay allowed.";
	}

	/** The page's (and `group show`'s) account of the group. */
	wire(workspaceId: string): GroupWire {
		const state = this.state(workspaceId);
		const agents = this.ports.agents();
		const byId = new Map(agents.map((one) => [one.id, one]));
		const handle = (agentId: string) =>
			state.members.find((one) => one.agentId === agentId)?.handle ?? agentId;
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
					const refusal = joinRefusal(one);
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
							skippable: floor.stage === "queued",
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
		this.#ticker?.cancel();
		this.#ticker = undefined;
	}
}
