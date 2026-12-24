import { shortId } from "../../model/idNames.js";
import { taskRef } from "../../model/plan.js";
import { type CardHeads } from "./cardHeads.js";
import { READ_NOTICES, loopReads } from "../../model/taskMoment.js";
import { raiserOf } from "../../model/screening.js";
import { escalationRef } from "../../model/raised.js";
import { questionMarks, taskCondition } from "../../model/condition.js";
import type { Agent } from "../../model/agent.js";
import { PRIMARY_MEMBER } from "../../model/primaryMember.js";
import { noProgressFact } from "./memberMessages.js";
import { clockTime } from "../../model/clockTime.js";
import { escalationState } from "../../model/escalations.js";
import { type Task, cleanupHeld, leftoverLine } from "../../model/tasks.js";
import { primaryOf, type TaskAgent } from "../../model/taskAgents.js";
import { presenceOf, resumes } from "../../model/taskPresence.js";
import { obstacleSaid } from "../../model/resumeObstacle.js";
import { stoppedSaid } from "../../model/stoppedAgent.js";
import { loopCondition } from "../../model/loop.js";
import type { TaskMoment } from "../../model/taskMoment.js";
import type { Finding } from "../../model/row.js";
import { screenerLine } from "../../model/ruleCards.js";
import type { QuestionAsk } from "../../model/conversationReadings.js";
import type { TaskStore } from "./taskStore.js";
import { InvariantWatch } from "./invariantWatch.js";
import { injected } from "../../model/injectedTexts.js";
import { digestOf, cleanupMarks } from "./taskEndings.js";
import type { TaskCards } from "./taskCards.js";
import type { WorkflowMoves } from "./workflowMoves.js";
import type { Ledger } from "./ledger.js";
import type { Members } from "./members.js";
import type { MemberWords } from "./memberWords.js";

export interface LeaderNoticesPorts {
	readonly store: Pick<TaskStore, "escalationsOf">;
	readonly cards: TaskCards;
	readonly heads: Pick<CardHeads, "own">;
	readonly moves: Pick<WorkflowMoves, "breachCondition">;
	readonly ledger: Pick<Ledger, "forMember">;
	readonly invariant: InvariantWatch;
	readonly orchestratorAgentId: () => string | undefined;
	readonly members: Pick<Members, "resumeObstacle">;
	readonly memberWords: Pick<MemberWords, "wordsWaiting">;
	readonly now: () => number;
}

/**
 * The notices to the leader that hold for a task now (docs/orchestrator.md,
 * "Notices to the leader"), which of them cannot be read now, and what they say.
 */
export class LeaderNotices {
	constructor(private readonly ports: LeaderNoticesPorts) {}

	/**
	 * The notices that hold for open task `task` now (`docs/orchestrator.md`,
	 * "Notices to the leader"), from its own facts: the invariant's
	 * (`wait_unrecorded`, `workflow_unmatched`), and the loop's — no member while it needs one
	 * (`start_member`), its member not moving the task (`no_progress`). The one-off (`direct_talk`) is recorded when it happens
	 * (`Ledger.noticeOnce`).
	 */
	conditions(moment: TaskMoment): readonly Finding[] {
		const { task, taken } = moment;
		const { live } = moment.now;
		const out: Finding[] = [];
		// Its member's question waits for the leader (the loop's `question`
		// gives it, to a turn of its own; twice unanswered, the board).
		for (const agent of taken) {
			const ask = agent.question;
			if (ask === undefined || agent.declining) continue;
			out.push({
				...taskCondition(
					"question",
					task.id,
					questionMarks(agent.id, ask.request),
				),
				text: questionText(agent, ask),
			});
		}
		const breach = this.ports.cards.ready()
			? this.ports.invariant.reading.leader.get(task.id)
			: undefined;
		// A move a guard forbids is the task's `workflow_unmatched`, in its
		// own words: one judgment per fact, the reading's not said beside it.
		const guarded = this.ports.moves.breachCondition(task);
		if (guarded !== undefined) out.push(guarded);
		if (breach !== undefined)
			for (const kind of READ_NOTICES) {
				if (!breach.reasons.includes(kind)) continue;
				if (kind === "workflow_unmatched" && guarded !== undefined) continue;
				const marks = JSON.stringify(
					Object.entries(breach.marks)
						.filter(
							([mark]) => mark.startsWith(kind) || mark.startsWith("workflow"),
						)
						.sort(),
				);
				out.push({
					...taskCondition(kind, task.id, marks),
					text: [breach.onset, breach.detail]
						.filter((line) => line !== "")
						.join("\n"),
				});
			}
		// A member's escalation waits for the leader's screening once the
		// screener handed it on (the leader's own never does: `Screening.#screened`;
		// `Screening.runScreeners`; the loop's `screen` gives
		// it, gated or not; not while off or in direct talk: its row stays
		// due).
		for (const one of this.ports.store.escalationsOf(task.id))
			if (
				escalationState(one) === "screening" &&
				one.origin === "member" &&
				one.screener !== undefined
			)
				out.push({
					...taskCondition("screening", task.id, escalationRef(one.id)),
					text: `${escalationRef(one.id)}「${one.title}」(${one.kind}) をメンバー (${raiserOf(one)}) が上げ、リーダーの代理判断 (escalation screen ${String(one.id)} …) を待っている${one.screener === undefined ? "" : ` (スクリーナー: ${screenerLine(one.screener, one.origin, "message")})`}`,
				});
		// Its close or drop held at its worktrees' leftovers: the leader
		// settles it (`task cleanup`). Said only once nobody works on the
		// task and no escalation of it is open (`judge`): the commit and push
		// the leader asked for, or the person's answer, come first.
		const hold = cleanupHeld(task);
		if (hold !== undefined)
			out.push({
				...taskCondition("cleanup_leftovers", task.id, cleanupMarks(hold)),
				text: injected("cleanup_leftovers", {
					TASK: String(task.id),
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
				...taskCondition("start_member", task.id, "none"),
				text: this.#startMemberText(task, live),
			});
		// Its agents other than the primary that are closed: leftovers (an
		// agent started afresh for another model, a verifier done) until the
		// leader takes them off or makes one the primary. Read only while the
		// open agents' sessions are (`loopReads`).
		if (loopReads(moment)) {
			const roster = [...live.values()];
			const closed = task.agents.filter(
				(one) =>
					one.agentId !== task.primary &&
					presenceOf(one, roster, this.ports.orchestratorAgentId()).kind ===
						"closed",
			);
			if (closed.length > 0)
				out.push({
					...taskCondition(
						"stale_members",
						task.id,
						closed
							.map((one) => one.agentId)
							.sort()
							.join(","),
					),
					text: injected("stale_members", {
						TASK: String(task.id),
						AGENTS: closed
							.map((one) => `- ${this.#agentLine(one, live)}`)
							.join("\n"),
					}),
				});
		}
		// Nobody moves it: its marks what moving it changes, so any move is
		// the member reacting, and a stop after it another event.
		if (own === "no_progress") {
			const workflow = this.ports.cards.cardsOf(task).workflow?.reading;
			out.push({
				...taskCondition(
					"no_progress",
					task.id,
					digestOf(this.#fingerprint(moment)),
				),
				text: noProgressFact(
					task,
					workflow?.kind === "matched"
						? {
								name: workflow.state.name,
								instruction: workflow.state.instruction,
							}
						: undefined,
				),
			});
		}
		return out;
	}

	/**
	 * Why the task's closed member is not resumed, a line for the leader:
	 * what is in the way, in the one table's words (`obstacleSaid`). Empty
	 * when nothing is.
	 */
	#unresumable(task: Task): readonly string[] {
		const picked = primaryOf(task)?.agent;
		const obstacle =
			picked === undefined
				? undefined
				: this.ports.members.resumeObstacle(picked.agentId);
		return picked === undefined || obstacle === undefined
			? []
			: [`- 主担当 ${picked.name} は再開できません: ${obstacleSaid(obstacle)}`];
	}

	/**
	 * What would show that `moment`'s task moved ("Nagging"): its substance
	 * (`premiseRev`), its cards' facts (state, head, checks, unresolved
	 * threads, lane, assignees), its workflow state, what before it is not
	 * satisfied, and its escalations. Plan bookkeeping and the member's own
	 * turns are not in it.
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
			// The member's own commits (`CardHeads.#localHeads`): a `git commit` moved it.
			this.ports.heads.own(task.id),
			workflow?.kind === "matched" ? workflow.state.name : workflow?.kind,
			now.plan.pending(taskRef(task.id)),
			escalations.map((one) => one.id),
		]);
	}

	/**
	 * One of task agents as the leader chooses among them: name, handle,
	 * whether it is the primary, its state, model and last work.
	 */
	#agentLine(agent: TaskAgent, live: ReadonlyMap<string, Agent>): string {
		const roster = [...live.values()];
		const presence = presenceOf(
			agent,
			roster,
			this.ports.orchestratorAgentId(),
		);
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
			`${agent.name} (${shortId(agent.agentId)})`,
			state,
			...(model === undefined ? [] : [`モデル ${model}`]),
			...(agent.workedAt === undefined
				? []
				: [`最後の作業 ${clockTime(agent.workedAt, now)}`]),
		].join("、");
	}

	/**
	 * What `start_member` names: the task's agents to choose the primary
	 * among (or none: start one), what waits for it, its cards.
	 */
	#startMemberText(task: Task, live: ReadonlyMap<string, Agent>): string {
		const waiting = [
			...this.ports.memberWords
				.wordsWaiting(task)
				.map(
					(one) =>
						`- 待っている${one.from === "person" ? "マスターの指示" : one.from === "leader" ? "リーダーの指示" : "DevHub の知らせ"}: ${one.text}`,
				),
			...this.ports.ledger
				.forMember(task.id)
				.map((one) => `- 待っている知らせ: ${one.text.replace(/^- /u, "")}`),
			...this.#unresumable(task),
		];
		const agents = task.agents.map(
			(one) =>
				`- ${one.agentId === task.primary ? `${PRIMARY_MEMBER} ` : ""}${this.#agentLine(one, live)}`,
		);
		return injected("start_member", {
			TASK: String(task.id),
			TITLE: task.title,
			NEXT:
				agents.length === 0
					? injected("start_member_new", { TASK: String(task.id) })
					: injected("start_member_choose", {
							TASK: String(task.id),
							AGENTS: agents.join("\n"),
						}),
			WAITING: waiting.length === 0 ? "" : `\n${waiting.join("\n")}`,
			CARDS:
				this.ports.cards.loopCards(task).kind === "closed"
					? injected("cards_closed", { ID: String(task.id) })
					: "",
		});
	}
}

/** A member's question, in a line: the text of its row (`question`). */
function questionText(agent: Agent, ask: QuestionAsk): string {
	return `${agent.name} (agent=${shortId(agent.id)}) が質問して待っている: ${ask.questions[0]?.header ?? "質問"}`;
}
