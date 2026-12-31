import type { OrchestratorLoop } from "./orchestratorLoop.js";
import { stateIn } from "../../model/projectWorkflow.js";
import type { AgentId } from "../../model/ids.js";
import { agentMark, nameAndShortId } from "../../model/idNames.js";
import { taskRef } from "../../model/plan.js";
import type { CardHeads } from "./cardHeads.js";
import { READ_NOTICES } from "../../model/taskMoment.js";
import { raiserOf } from "../../model/screening.js";
import { escalationTag } from "../../model/raised.js";
import { taskCondition } from "../../model/condition.js";
import type { Agent } from "../../model/agent.js";
import { TASK_MEMBER } from "../../model/taskMember.js";
import { noProgressFact } from "./memberMessages.js";
import { clockTime } from "../../model/clockTime.js";
import { isScreened } from "../../model/escalations.js";
import { type Task, cleanupHeld, leftoverLine } from "../../model/tasks.js";
import {
	memberAgentOf,
	type TaskAgent,
	isMember,
} from "../../model/taskAgents.js";
import { presenceOf, resumes } from "../../model/taskPresence.js";
import { obstacleSaid } from "../../model/resumeObstacle.js";
import { stoppedSaid } from "../../model/stoppedAgent.js";
import { loopCondition } from "../../model/loop.js";
import type { TaskMoment } from "../../model/taskMoment.js";
import { WORDS_FROM_SAID, type Finding } from "../../model/row.js";
import { screenerNoted } from "../../model/ruleCards.js";
import {
	type QuestionAsk,
	askHeading,
} from "../../model/conversationReadings.js";
import type { TaskStore } from "./taskStore.js";
import { InvariantWatch } from "./invariantWatch.js";
import { injected } from "../../model/injectedTexts.js";
import { digestOf, cleanupDigest } from "./taskEndings.js";
import type { TaskCards } from "./taskCards.js";
import type { WorkflowMoves } from "./workflowMoves.js";
import type { Ledger } from "./ledger.js";
import type { Members } from "./members.js";
import type { MemberWords } from "./memberWords.js";

export interface LeaderNoticesPorts
	extends Pick<OrchestratorLoop, "leader" | "now"> {
	readonly store: Pick<TaskStore, "escalationsOf">;
	readonly cards: TaskCards;
	readonly heads: Pick<CardHeads, "own">;
	readonly moves: Pick<WorkflowMoves, "breachCondition">;
	readonly ledger: Pick<Ledger, "forMember">;
	readonly invariant: InvariantWatch;
	readonly members: Pick<Members, "resumeObstacle">;
	readonly memberWords: Pick<MemberWords, "wordsWaiting">;
}

/** docs/orchestrator.md, "Notices to the leader". */
export class LeaderNotices {
	constructor(private readonly ports: LeaderNoticesPorts) {}

	/**
	 * From the task's own facts: the invariant's, and the loop's. The one-off
	 * (`direct_talk`) is recorded when it happens (`Ledger.noticeOnce`).
	 */
	conditions(moment: TaskMoment): readonly Finding[] {
		const { task, taken } = moment;
		const { live } = moment.now;
		const out: Finding[] = [];
		// Its member's question waits for the leader (the loop's `question`
		// gives it, to a turn of its own; twice unanswered, the board).
		for (const agent of taken) {
			const ask = agent.openQuestion;
			if (ask === undefined) continue;
			out.push({
				...taskCondition("question", task.id, {
					agentId: agent.id,
					request: ask.requestId,
				}),
				text: questionText(agent, ask),
			});
		}
		const breach = this.ports.cards.ready()
			? this.ports.invariant.reading.leader.get(task.id)
			: undefined;
		// One judgment per fact: the reading's is not said beside it.
		const guarded = this.ports.moves.breachCondition(task);
		if (guarded !== undefined) out.push(guarded);
		if (breach !== undefined)
			for (const kind of READ_NOTICES) {
				if (!breach.reasons.includes(kind)) continue;
				if (kind === "workflow_unmatched" && guarded !== undefined) continue;
				const { state } = breach;
				out.push({
					...(kind === "wait_unrecorded"
						? taskCondition(kind, task.id, state === undefined ? {} : { state })
						: taskCondition(kind, task.id, null)),
					text: [breach.onset, breach.detail]
						.filter((line) => line !== "")
						.join("\n"),
				});
			}
		// Once the screener handed it on (the leader's own never does); given gated
		// or not; not while off or in direct talk: its row stays due.
		for (const one of this.ports.store.escalationsOf(task.id))
			if (
				isScreened(one) &&
				one.origin === "member" &&
				one.screener !== undefined
			)
				out.push({
					...taskCondition("screening", task.id, one.id),
					text: `${escalationTag(one)}(${one.kind}) をメンバー (${raiserOf(one)}) が上げ、リーダーの代理判断 (escalation screen ${String(one.number)} …) を待っている (${screenerNoted(one.screener, one.origin)})`,
				});
		// Said only once nobody works on the task and no escalation of it is open
		// (`judge`): the commit and push the leader asked for, or the person's
		// answer, come first.
		const hold = cleanupHeld(task);
		if (hold !== undefined)
			out.push({
				...taskCondition("cleanup_leftovers", task.id, cleanupDigest(hold)),
				text: injected("cleanup_leftovers", {
					TASK: String(task.number),
					WHAT: hold.what,
					WHY: hold.why,
					LEFTOVERS: hold.leftovers
						.map((one) => `- ${leftoverLine(one)}`)
						.join("\n"),
				}),
			});
		const own = loopCondition(moment);
		if (own === "start_member")
			out.push({
				...taskCondition("start_member", task.id, null),
				text: this.#startMemberText(task, live),
			});
		// Its marks are what moving it changes, so any move is the member reacting,
		// and a stop after it another event.
		if (own === "no_progress") {
			const state = this.ports.cards.stateOf(task);
			out.push({
				...taskCondition(
					"no_progress",
					task.id,
					digestOf(this.#fingerprint(moment)),
				),
				text: noProgressFact(task, state),
			});
		}
		return out;
	}

	/**
	 * What is in the way of its closed member, a line for the leader. Empty when
	 * nothing is.
	 */
	#unresumable(task: Task): readonly string[] {
		const picked = memberAgentOf(task)?.agent;
		const obstacle =
			picked === undefined
				? undefined
				: this.ports.members.resumeObstacle(picked.agentId);
		return picked === undefined || obstacle === undefined
			? []
			: [`- 担当 ${picked.name} は再開できません: ${obstacleSaid(obstacle)}`];
	}

	/**
	 * What would show that the task moved (`docs/orchestrator.md`, "Its marks are
	 * the fingerprint").
	 */
	#fingerprint({ task, now, escalations }: TaskMoment): string {
		const cards = this.ports.cards.cardsOf(task);
		const byKey = this.ports.cards.reading().byKey;
		const facts = cards.tree.cards.map((key) => {
			const item = byKey?.get(key);
			return item === undefined
				? [key]
				: [
						key,
						item.state,
						item.pull?.head,
						item.pull?.checks?.state,
						item.pull?.conversations.unresolved,
						item.boards.map((one) => one.lane),
						item.assignees,
					];
		});
		const workflow = cards.workflow?.reading;
		return JSON.stringify([
			task.premiseRev,
			facts,
			// A `git commit` of the member's moved it.
			this.ports.heads.own(task.id),
			stateIn(workflow)?.name ?? workflow?.kind,
			now.plan.pending(taskRef(task.id)),
			escalations.map((one) => one.id),
		]);
	}

	/** As the leader chooses among them. */
	#agentLine(agent: TaskAgent, live: ReadonlyMap<AgentId, Agent>): string {
		const roster = [...live.values()];
		const presence = presenceOf(agent, roster, this.ports.leader());
		const now = this.ports.now();
		const state =
			presence.kind === "open"
				? `起動中 (${presence.agent.workStatus})`
				: stoppedSaid(agent.name, {
						resumable: resumes(agent),
						obstacle: this.ports.members.resumeObstacle(agent.agentId),
					}).brief;
		const model = agent.runs?.model ?? agent.model;
		return [
			nameAndShortId(agent.name, agent.agentId),
			state,
			...(model === undefined ? [] : [`モデル ${model}`]),
			...(agent.workedAt === undefined
				? []
				: [`最後の作業 ${clockTime(agent.workedAt, now)}`]),
		].join("、");
	}

	/**
	 * The task's agents to choose the one to go on among (or none: start one),
	 * what waits for it, its cards.
	 */
	#startMemberText(task: Task, live: ReadonlyMap<AgentId, Agent>): string {
		const waiting = [
			...this.ports.memberWords
				.wordsWaiting(task)
				.map(
					(one) =>
						`- 待っている${WORDS_FROM_SAID[one.from].called}: ${one.text}`,
				),
			...this.ports.ledger
				.forMember(task.id)
				.map((one) => `- 待っている知らせ: ${one.text}`),
			...this.#unresumable(task),
		];
		const agents = task.agents.map(
			(one) =>
				`- ${isMember(task, one.agentId) ? `${TASK_MEMBER} ` : ""}${this.#agentLine(one, live)}`,
		);
		return injected("start_member", {
			TASK: String(task.number),
			TITLE: task.title,
			NEXT:
				agents.length === 0
					? injected("start_member_new", { TASK: String(task.number) })
					: injected("start_member_choose", {
							TASK: String(task.number),
							AGENTS: agents.join("\n"),
						}),
			WAITING: waiting.length === 0 ? "" : `\n${waiting.join("\n")}`,
			CARDS:
				this.ports.cards.loopCards(task).kind === "closed"
					? injected("cards_closed", { ID: String(task.number) })
					: "",
		});
	}
}

/** In a line, as its row says it. */
function questionText(agent: Agent, ask: QuestionAsk): string {
	return `${agent.name} (${agentMark(agent.id)}) が質問して待っている: ${askHeading(ask)}`;
}
