/**
 * What an agent's own CLI waits on (`docs/orchestrator.md`, "Escalations"):
 * a permission prompt, a question, the browser handed to the person, a
 * question about a secret.
 */

import { optionLine } from "../../model/optionLine.js";
import { seeItsRequests } from "../../model/ruleCards.js";
import { quoted } from "../../model/markdownQuote.js";
import { denialWithWords } from "../../model/requestChoices.js";
import { choiceAnswered } from "../../model/escalationRules.js";
import { shortId } from "../../model/idNames.js";
import { type TaskStates } from "./taskStates.js";
import { requestsDue } from "../../model/taskMoment.js";
import {
	taskMark,
	type EscalationId,
	type TitledTask,
} from "../../model/orchestrationIds.js";
import type { AgentId } from "../../model/ids.js";
import { troubleRef, escalationRef } from "../../model/raised.js";
import type { CredentialQuestion } from "../secrets/credentials.js";
import type { Agent } from "../../model/agent.js";
import type { KindReadings } from "./conditions.js";
import { agentsTaken } from "../../model/taskPresence.js";
import {
	browserHandoverMarks,
	credentialQuestionMarks,
	permissionMarks,
	questionMarks,
	readBrowserHandoverMarks,
	type Condition,
	agentCondition,
	taskCondition,
	questionCondition,
	credentialQuestionOf,
} from "../../model/condition.js";
import { failureText, reasonOf } from "../../model/failure.js";
import type { RequestChoice, RequestId } from "../../model/conversation.js";
import {
	EscalationError,
	TITLE_LIMIT,
	OPTIONS_MAX,
} from "../../model/escalationChecks.js";
import { cutTo } from "../../model/cutText.js";
import {
	BROWSER_DECLINE,
	CREDENTIAL_DECLINE,
} from "../../model/escalationKinds.js";
import { type Escalation, standsFor } from "../../model/escalations.js";
import type { Task } from "../../model/tasks.js";
import { conditionOf } from "../../model/row.js";
import { parseSubject } from "../../model/subject.js";
import { overridingTrouble } from "../../model/forMaster.js";
import { formatDevhubLink } from "../../model/devhubLink.js";
import {
	fenced,
	type QuestionAsk,
	askHeading,
} from "../../model/conversationReadings.js";
import type { TaskStore } from "./taskStore.js";
import { EventDispatcher } from "./eventDispatcher.js";
import { QUESTION_EVENT } from "./events.js";
import { injected } from "../../model/injectedTexts.js";
import { bothRead } from "../../model/refusal.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import type { DirectTalk } from "./directTalk.js";
import type { Members } from "./members.js";
import type { TaskActs } from "./taskActs.js";
import type { Ledger } from "./ledger.js";
import type { TaskTelling } from "./taskTelling.js";

const OPEN_CARD_LABEL = "カードを開く";

const OPEN_BROWSER_LABEL = "ブラウザを開く";

export interface CliAsksPorts {
	readonly states: TaskStates;
	/** What the service was handed. */
	readonly host: Pick<
		OrchestratorServicePorts,
		| "declineQuestion"
		| "declining"
		| "browserAsk"
		| "credentialQuestions"
		| "answerPermission"
		| "log"
		| "agent"
		| "agents"
		| "declineBrowserAsk"
		| "declineCredentialQuestion"
	>;
	readonly store: Pick<
		TaskStore,
		| "escalations"
		| "openTaskOf"
		| "orchestratorAgentId"
		| "taskOfAgent"
		| "tasks"
		| "troubles"
	>;
	readonly directTalk: DirectTalk;
	readonly members: Members;
	readonly acts: TaskActs;
	readonly ledger: Ledger;
	readonly telling: TaskTelling;
	readonly events: EventDispatcher;
	readonly observe: () => void;
}

/** The person's button on a permission prompt's escalation, as its CLI takes it (`CliAsks.pressedChoice`). */
export interface PressedChoice {
	readonly agentId: AgentId;
	readonly request: RequestId;
	readonly choice: RequestChoice;
}

/**
 * Each thing an agent's CLI waits on, brought to whoever answers it: a
 * question is declined, given to the leader or raised to the person; the rest
 * is raised to the person, whose answer goes back to where it was asked.
 */
export class CliAsks {
	constructor(private readonly ports: CliAsksPorts) {}

	/** What an agent's CLI waits on, as DevHub reads and raises it (`Conditions`). */
	readonly kinds: KindReadings<
		| "permission"
		| "question"
		| "question_untasked"
		| "browser_handover"
		| "credential_question"
	> = {
		permission: {
			sessions: true,
			reads: (condition, agents) =>
				this.#memberAsks(condition, agents, promptMarks, (id) =>
					permissionMarks(id, ""),
				),
			raise: (agents) => {
				this.#raisePrompts(agents);
			},
		},
		// Told the leader first, by its row; raised when no leader settles it
		// (`raiseQuestion`).
		question: {
			sessions: true,
			reads: (condition, agents) =>
				this.#memberAsks(condition, agents, askedMarks, (id) =>
					questionMarks(id, ""),
				),
		},
		question_untasked: {
			sessions: true,
			reads: ({ subject, marks }, agents) => {
				const about = parseSubject(subject);
				const agent =
					about?.kind === "agent"
						? agents.find((one) => one.id === about.id)
						: undefined;
				return (
					agent !== undefined &&
					(agent.notRead || agent.question?.request === marks) &&
					this.ports.store.taskOfAgent(agent.id, agents) === undefined
				);
			},
			raise: (agents) => {
				this.#raiseUntasked(agents);
			},
		},
		// The browser and the secrets keep their asks themselves, whatever is
		// read of the conversation and whatever task the agent is on by now.
		browser_handover: {
			sessions: true,
			reads: ({ marks }, agents) =>
				agents.some((one) => this.#handoverMarks(one) === marks),
			raise: (agents) => {
				this.#raiseHandovers(agents);
			},
		},
		credential_question: {
			sessions: true,
			reads: ({ marks }, agents) =>
				agents.some((one) =>
					this.ports.host
						.credentialQuestions(one.id)
						.some((asked) => secretMarks(one, asked) === marks),
				),
			raise: (agents) => {
				this.#raiseSecrets(agents);
			},
		},
	};

	/** The marks of the browser ask `agent` waits in; undefined: none. */
	#handoverMarks(agent: Agent): string | undefined {
		const ask = this.ports.host.browserAsk(agent.id);
		return ask === undefined
			? undefined
			: browserHandoverMarks(agent.id, ask.since);
	}

	/**
	 * Whether a member of `condition`'s task asks what its marks say
	 * (`asked`): one whose conversation is not read asks on what it asked,
	 * while it is open (`any`: the marks of whatever it asks begin so). An
	 * agent gone is a request gone.
	 */
	#memberAsks(
		condition: Condition,
		agents: readonly Agent[],
		asked: (agent: Agent) => string | undefined,
		any: (agentId: AgentId) => string,
	): boolean {
		const { store } = this.ports;
		const task = store.openTaskOf(condition);
		return (
			task !== undefined &&
			agentsTaken(task, store.tasks(), agents).some((one) =>
				one.notRead
					? condition.marks.startsWith(any(one.id))
					: asked(one) === condition.marks,
			)
		);
	}

	/**
	 * Each managed agent's permission prompt on a task (docs/orchestrator.md,
	 * "Escalations"): DevHub raises it to the person at once, an `observed`
	 * escalation on the task with the CLI's choices for buttons — standing
	 * until it is answered (a button goes to the CLI, `passPrompt`), or
	 * the member running again (answered in the conversation). An
	 * agent on no task is left alone: its conversation shows the prompt.
	 */
	#raisePrompts(agents: readonly Agent[]): void {
		const store = this.ports.store;
		const asked = new Set(agents.map(promptMarks));
		for (const key of [...this.#passed])
			if (!asked.has(key)) this.#passed.delete(key);
		for (const key of [...this.#unpassed.keys()])
			if (!asked.has(key)) this.#unpassed.delete(key);
		for (const agent of agents) {
			const ask = agent.permission;
			const task =
				ask === undefined ? undefined : store.taskOfAgent(agent.id, agents);
			if (ask === undefined || task === undefined) continue;
			const condition = promptCondition(task, agent, ask);
			const { marks } = condition;
			if (this.#passed.has(marks)) continue;
			const unpassed = this.#unpassed.get(marks);
			const deny =
				denialWithWords(ask.choices) ??
				ask.choices.find((one) => one.tone === "deny");
			this.ports.telling.raiseDevhub(
				{
					taskId: task.id,
					condition,
					agentId: agent.id,
					title: cutTo(`権限の確認: ${agent.name}`, TITLE_LIMIT),
					markdown: [
						`**${agent.name}** (${taskMark(task.id)}) が許可を待って止まっています。ボタンで答えてください (会話で直接答えてもよい)。`,
						...(unpassed === undefined ? [] : [unpassed]),
						ask.what,
					].join("\n\n"),
					options: ask.choices.map((one) => one.label).slice(0, OPTIONS_MAX),
					// With no choice that denies, DevHub recommends none: the
					// person reads it and picks (a recommendation names a button).
					...(deny === undefined
						? {}
						: {
								recommendation: {
									text: `迷うなら「${deny.label}」(エージェントは別の方法を探すか、また聞く)`,
									option: deny.label,
									reversible: true,
									undo: "拒否ならエージェントがもう一度聞ける",
								},
							}),
				},
				true,
			);
		}
	}

	/**
	 * Whether a CLI's permission prompt of task `task`'s member waits to be
	 * raised by the pass: no escalation stands for it. It takes the task's
	 * slot before a draft does: the member waits on the person now.
	 */
	promptUnraised(task: Task, agents: readonly Agent[]): boolean {
		const { store } = this.ports;
		return agentsTaken(task, store.tasks(), agents).some((agent) => {
			const ask = agent.permission;
			if (ask === undefined) return false;
			const condition = promptCondition(task, agent, ask);
			return !store.escalations().some((one) => standsFor(one, condition));
		});
	}

	/** The prompts whose answer is on its way to the CLI: not asked again while they still show. */
	readonly #passed = new Set<string>();

	/** The prompts whose answer did not reach the CLI, and what the person is told of it as they are asked again. */
	readonly #unpassed = new Map<string, string>();

	/**
	 * The CLI's choice the person's answer to `escalation` is, when it is
	 * one of the buttons of a permission prompt that is open now; undefined:
	 * the answer is words, or the prompt is over.
	 */
	pressedChoice(escalation: Escalation): PressedChoice | undefined {
		const { answer, condition, agentId } = escalation;
		if (answer === undefined || condition?.kind !== "permission")
			return undefined;
		const ask =
			agentId === undefined
				? undefined
				: this.ports.host.agent(agentId)?.permission;
		if (
			agentId === undefined ||
			ask === undefined ||
			permissionMarks(agentId, ask.request) !== condition.marks
		)
			return undefined;
		const choice = choiceAnswered(answer, ask.choices);
		return choice === undefined
			? undefined
			: { agentId, request: ask.request, choice };
	}

	/**
	 * The person's choice on permission prompt escalation `id` given to the
	 * CLI at once, by the road the card in the conversation takes, `words`
	 * with it when it takes some: no leader turn between. One that does not
	 * reach the CLI is logged and asked again, saying so.
	 */
	passPrompt(id: EscalationId, pressed: PressedChoice, words: string): void {
		const { agentId, request, choice } = pressed;
		const key = permissionMarks(agentId, request);
		this.#unpassed.delete(key);
		this.#passed.add(key);
		void this.ports.host
			.answerPermission(agentId, request, {
				kind: "choice",
				choiceId: choice.id,
				text: choice.takesText && words !== "" ? words : undefined,
			})
			.then((open) => {
				this.ports.host.log(
					`[devhub] ${escalationRef(id)}: ${open ? `「${choice.label}」 given to ${shortId(agentId)}'s CLI` : `${shortId(agentId)}'s prompt ${request} was over already`}`,
				);
			})
			.catch((failure: unknown) => {
				this.#passed.delete(key);
				this.#unpassed.set(
					key,
					`前の答え「${choice.label}」は、エージェントに渡せませんでした: ${reasonOf(failure).shown}`,
				);
				this.ports.host.log(
					`[devhub] ${escalationRef(id)}: 「${choice.label}」 not given to ${shortId(agentId)}'s CLI (${failureText(failure)}): asked again`,
				);
				this.ports.observe();
			});
	}

	/**
	 * The questions DevHub declines: an
	 * agent the orchestrator answers for (`DirectTalk.orchestrated`: a task's member,
	 * or a managed agent), not in direct talk with the person, does not ask
	 * through its CLI's question tool — nobody at its window would answer,
	 * and it waited, shown at work. Its question is declined at once with
	 * `managed_question` (the escalation to raise instead), and
	 * nobody is told of it while it is (`Agent.declining`). One the port could
	 * not decline is said in the log and left to the question's own route (its task's
	 * leader, or the board), never waiting on nobody.
	 */
	declineQuestions(agents: readonly Agent[]): void {
		for (const agent of agents) {
			const ask = agent.openQuestion;
			if (ask === undefined) continue;
			const key = questionMarks(agent.id, ask.request);
			if (
				this.#undeclinable.has(key) ||
				!this.ports.directTalk.orchestrated(agent.id) ||
				this.ports.directTalk.talkOf(agent.id) !== undefined
			)
				continue;
			const task = this.ports.members.taskOf(agent.id);
			const { host } = this.ports;
			host.declining(agent.id, ask.request);
			void host
				.declineQuestion(
					agent.id,
					ask.request,
					injected("managed_question", {
						TASK: task === undefined ? "<タスク>" : String(task.id),
					}),
				)
				.then((open) => {
					host.declining(agent.id, undefined);
					host.log(
						`[devhub] ${shortId(agent.id)}'s question ${ask.request}: ${open ? "declined: it is to raise an escalation instead" : "over already"}`,
					);
				})
				.catch((failure: unknown) => {
					// Known before it asks again: a pass comes at any moment.
					this.#undeclinable.add(key);
					host.declining(agent.id, undefined);
					host.log(
						`[devhub] ${shortId(agent.id)}'s question ${ask.request} could not be declined (${failureText(failure)}): left to its own route`,
					);
					this.ports.observe();
				});
		}
	}

	/** The questions the port could not decline: left to their own route. */
	readonly #undeclinable = new Set<string>();

	/**
	 * A managed agent on no task that asks (docs/orchestrator.md,
	 * "Escalations") — only where its question could not be declined
	 * (`declineQuestions`): no leader turn is about it, so no one would
	 * ever answer — DevHub raises it to the person, about the agent, on a
	 * tracking task made for it (`TaskTelling.raiseDevhub`).
	 * A task's member's question is a row on its task (`question`,
	 * `LeaderNotices.conditions`), given by the loop to a leader turn about the
	 * task, and raised as the question it is when no leader settles it.
	 */
	#raiseUntasked(agents: readonly Agent[]): void {
		const store = this.ports.store;
		for (const agent of agents) {
			const ask = agent.openQuestion;
			if (
				ask === undefined ||
				store.taskOfAgent(agent.id, agents) !== undefined ||
				!this.ports.members.managed(agent.id)
			)
				continue;
			this.ports.telling.raiseDevhub(
				{
					condition: agentCondition("question_untasked", agent.id, ask.request),
					agentId: agent.id,
					title: cutTo(
						`管理下のエージェント ${agent.name} がタスクなしで質問して待っている`,
						TITLE_LIMIT,
					),
					markdown: [
						`- 質問: ${askHeading(ask)}`,
						"",
						questionWords(ask),
						"",
						"DevHub はリーダーに送っていない (タスクがないので、その番がない)。答えはメインリーダーに届き、リーダーがエージェントに答える (agent answer)。タスクに付ければ、次の質問からリーダーに届く。",
					].join("\n"),
				},
				true,
			);
		}
	}

	/** The question the notice of `marks` names; none, which it was read off this same pass, is said. */
	#noticed(
		task: Task,
		marks: string,
	): { readonly agent: Agent; readonly ask: QuestionAsk } | undefined {
		const found = this.#questionOf(task, marks);
		if (found === undefined)
			this.ports.acts.actFailed(task.id, "question", {
				message: `メンバーの質問の通知 (${marks}) が、待っている質問を指していない`,
				shown: "取り次ぐはずの質問が、メンバーの会話に見つからない",
			});
		return found;
	}

	/**
	 * Task `task`'s member's question that `marks` name goes to the person,
	 * by DevHub, for the leader does not take it: `why`, and as the log says it.
	 */
	toBoard(task: Task, marks: string, why: string, logged: string): void {
		const found = this.#noticed(task, marks);
		if (found === undefined) return;
		this.raiseQuestion(
			found.agent,
			task,
			found.ask,
			`${why}: DevHub がマスターに回した`,
		);
		this.ports.acts.actWorked(task.id, "question");
		this.ports.host.log(`[devhub] ${marks}: ${logged}: forwarded to the board`);
	}

	/** The live question a `question` notice's marks name (its rule), on task `task`. */
	#questionOf(
		task: Task,
		marks: string,
	): { readonly agent: Agent; readonly ask: QuestionAsk } | undefined {
		const agents = this.ports.host.agents();
		for (const agent of agents) {
			const ask = agent.question;
			if (
				ask !== undefined &&
				questionMarks(agent.id, ask.request) === marks &&
				this.ports.members.taskOf(agent.id, agents)?.id === task.id
			)
				return { agent, ask };
		}
		return undefined;
	}

	/**
	 * The loop's `question`: task `task`'s member's question due
	 * (`requestsDue`, `question`), to a leader turn of its own; counted once
	 * the turn was accepted, so a restart gives it no third send.
	 */
	askQuestion(task: Task): void {
		const due = requestsDue(this.ports.states.momentOf(task)).find(
			(one) => one.kind === "question",
		);
		if (due === undefined) return;
		const found = this.#noticed(task, due.marks);
		if (found === undefined) return;
		// No leader to take it — none assigned, or the one listed is gone:
		// the member would wait on nobody.
		const reach = this.ports.telling.leaderReach();
		if (reach === "starting") return;
		if (reach === "gone") {
			this.toBoard(
				task,
				due.marks,
				this.ports.store.orchestratorAgentId === undefined
					? "リーダーが割り当てられていない"
					: "リーダーが動いていない (止まった)",
				"no leader running",
			);
			return;
		}
		const sent = this.ports.events.turn({
			type: QUESTION_EVENT,
			task: { id: task.id, title: task.title },
			text: memberQuestionMessage(found.agent, task, found.ask),
			conditions: [conditionOf(due)],
		});
		// A leader is listed: the turn is never refused.
		if (!sent) {
			this.ports.acts.actFailed(
				task.id,
				"question",
				bothRead("一覧にいるリーダーが、質問を伝える番を受け付けなかった"),
			);
			return;
		}
		this.ports.acts.actWorked(task.id, "question");
		this.ports.host.log(`[devhub] ${due.marks}: given to the leader`);
	}

	/**
	 * Member `agent`'s question `ask` on task `task` raised to the person
	 * (`observed`, on the task, standing for its `question` row, which is
	 * not given to the leader meanwhile): the question in full, its
	 * options the question's, `why` it is the person's. `leader`: the
	 * leader passed it (`agent forward`). What stands for it already
	 * stays. The escalation.
	 */
	raiseQuestion(
		agent: Agent,
		task: Task,
		ask: QuestionAsk,
		why: string,
		leader = false,
	): Escalation | undefined {
		const single =
			ask.questions.length === 1 && !ask.questions[0]!.multiSelect
				? ask.questions[0]
				: undefined;
		const options = (single?.options ?? [])
			.map((one) => one.label)
			.slice(0, OPTIONS_MAX);
		const raised = this.ports.telling.raiseDevhub({
			taskId: task.id,
			condition: questionCondition(task.id, agent.id, ask.request),
			agentId: agent.id,
			...(leader ? { origin: "leader" as const } : {}),
			title: cutTo(`${agent.name} の質問: ${askHeading(ask)}`, TITLE_LIMIT),
			markdown: [
				`**${agent.name}** (${taskMark(task.id)}) の質問です${leader ? ` (リーダーから: ${why})` : ""}。`,
				questionWords(ask),
			].join("\n\n"),
			...(options.length === 0 ? {} : { options }),
			// DevHub does not judge the question: its "yes" is the member's
			// first option, said as such.
			recommendation: {
				text:
					options[0] === undefined
						? "メンバーの質問に答える (答えはリーダーが質問に届ける)"
						: `メンバーが最初に挙げた案「${options[0]}」(DevHub の判断ではない)`,
				...(options[0] === undefined ? {} : { option: options[0] }),
				reversible: true,
				undo: "メンバーに伝え直せる",
			},
		});
		// Not a level rule's: held only by a trouble on its task.
		if (raised === undefined)
			this.ports.host.log(
				`[escalation] ${taskMark(task.id)}: ${shortId(agent.id)}'s question not raised: a trouble stands on the task`,
			);
		return raised?.escalation;
	}

	/**
	 * `agent forward A REQUEST`: the leader passes a member's question to
	 * the master, raised on its task (`raiseQuestion`). Refused unless
	 * it is a managed member's open question.
	 */
	forwardQuestion(
		agentId: AgentId,
		request: string,
		note: string | undefined,
	): Escalation {
		const agent = this.ports.host.agent(agentId);
		const ask = agent?.question;
		if (agent === undefined || ask?.request !== request)
			throw new EscalationError(
				`${agentId} は問い ${request} を待っていません (答え済みか、聞かれていません)。${seeItsRequests(agentId)}`,
			);
		const task = this.ports.members.taskOf(agentId);
		if (task === undefined)
			throw new EscalationError(
				`${agentId} はどのタスクにも付いていません。ボードに出るのは管理下のメンバーの問いだけです。`,
			);
		const why = note?.trim() ?? "";
		const raised = this.raiseQuestion(
			agent,
			task,
			ask,
			why === "" ? "マスターにしか決められない" : why,
			true,
		);
		if (raised === undefined) {
			const trouble = overridingTrouble(
				{ troubles: this.ports.store.troubles() },
				task.id,
			);
			throw new EscalationError(
				`${taskMark(task.id)} には開いている困りごと${trouble === undefined ? "" : ` (${troubleRef(trouble.id)})`}があります。マスターがそれを扱うまで、このタスクについてほかのものはマスターに上がりません。`,
			);
		}
		return raised;
	}

	/**
	 * Each task's member waiting on the person in DevHub's browser
	 * (its `devhub --tell browser ask`), raised by
	 * DevHub as one `browser_handover` on the task (docs/orchestrator.md,
	 * "Handing the browser to the person"): the agent, the page and what it
	 * asked, with a link that opens the agent beside its browser. Shown on
	 * the task although its member is in a turn — the turn is the wait: it
	 * stands for its ask (`standsForCondition`), not for its member's rest;
	 * the re-check does not withdraw it. Level, both ways: the ask is the one
	 * fact, and the escalation reflects it — once the ask is gone (the person
	 * handed back in the browser, declined there, switched the browser off
	 * for agents, or the agent went), it is closed with every other
	 * condition read false (`ShownEscalations.closeGone`), telling no one: the agent has its
	 * answer from the browser.
	 * An agent on no task is left alone: the browser itself shows its ask.
	 */
	#raiseHandovers(agents: readonly Agent[]): void {
		for (const { task, agent } of this.ports.members.ofWork(agents)) {
			const ask = this.ports.host.browserAsk(agent.id);
			if (ask === undefined) continue;
			const link = formatDevhubLink({ kind: "agent", agent: agent.id });
			const page =
				ask.url === ""
					? "(開いているページなし)"
					: ask.title === ""
						? ask.url
						: `${ask.title} — ${ask.url}`;
			this.ports.telling.raiseDevhub({
				taskId: task.id,
				condition: taskCondition(
					"browser_handover",
					task.id,
					browserHandoverMarks(agent.id, ask.since),
				),
				agentId: agent.id,
				title: cutTo(
					`ブラウザの操作依頼: ${taskMark(task.id)} のメンバー ${agent.name}`,
					TITLE_LIMIT,
				),
				markdown: [
					`**${agent.name}** (${taskMark(task.id)}) がブラウザの操作を頼んでいます。「${OPEN_BROWSER_LABEL}」で操作し、**Hand back** (\`Cmd+Q Cmd+T\`) で返してください。`,
					`- ページ: ${page}`,
					quoted(ask.text),
				].join("\n"),
				options: [BROWSER_DECLINE],
				links: [link],
				linkLabels: { [link]: OPEN_BROWSER_LABEL },
			});
		}
	}

	/**
	 * The person's answer to `browser_handover` `escalation`: the ask it
	 * was raised on declined with their words — the button alone says
	 * nothing more — so the agent goes on at once. An ask already over
	 * (handed back meanwhile) is left as it is.
	 */
	declineHandover(escalation: Escalation): void {
		if (escalation.kind !== "browser_handover") return;
		const answer = escalation.answer;
		const marks =
			escalation.condition === undefined
				? undefined
				: readBrowserHandoverMarks(escalation.condition.marks);
		if (answer === undefined || marks === undefined) return;
		const text = answer.markdown.trim();
		const words = text === (answer.option ?? BROWSER_DECLINE) ? "" : text;
		const declined = this.ports.host.declineBrowserAsk(
			marks.agentId,
			marks.since,
			words,
		);
		this.ports.host.log(
			`[browser] ${escalationRef(escalation.id)}: ${declined ? `${shortId(marks.agentId)}'s browser ask declined` : "its browser ask was over already"}`,
		);
	}

	/**
	 * DevHub's questions about a secret for each task's member
	 * (`CredentialCards.asks`), each raised by DevHub as one
	 * `credential_question` on the task (docs/orchestrator.md, "A question
	 * about a secret"), as a `browser ask` is: who asks and what for, with a
	 * link that opens the card in the agent's conversation. The board draws
	 * the question itself too, answered by the same call. Shown although the member is in a turn, which is the wait;
	 * closed with every other condition read false (`ShownEscalations.closeGone`) once the
	 * question is answered or gone, telling no one: the agent has its answer.
	 * No value is ever in it, and it takes no words (`KindCard.buttonsOnly`).
	 */
	#raiseSecrets(agents: readonly Agent[]): void {
		for (const { task, agent } of this.ports.members.ofWork(agents))
			for (const asked of this.ports.host.credentialQuestions(agent.id)) {
				const link = formatDevhubLink({ kind: "agent", agent: agent.id });
				this.ports.telling.raiseDevhub({
					taskId: task.id,
					condition: taskCondition(
						"credential_question",
						task.id,
						secretMarks(agent, asked),
					),
					agentId: agent.id,
					title: cutTo(
						`シークレットの確認: ${taskMark(task.id)} のメンバー ${agent.name}`,
						TITLE_LIMIT,
					),
					markdown: [
						`**${agent.name}** (${taskMark(task.id)}) がシークレットを使おうとして、あなたの答えを待っています。下のフォームか、エージェントの会話のカードで答えてください (「${OPEN_CARD_LABEL}」)。入力した値はリーダーにもエージェントにも渡りません。`,
						`- 用件: ${asked.title}`,
						// The Agent's own words may be in it (a command line).
						fenced(asked.what),
					].join("\n"),
					options: [CREDENTIAL_DECLINE],
					links: [link],
					linkLabels: { [link]: OPEN_CARD_LABEL },
				});
			}
	}

	/**
	 * 「断る」 on `credential_question` `escalation`: the question it was
	 * raised on answered with the person's no, which the agent is told. A
	 * question already over is left as it is.
	 */
	declineCredential(escalation: Escalation): void {
		const marks = credentialQuestionOf(escalation);
		if (marks === undefined) return;
		const declined = this.ports.host.declineCredentialQuestion(marks);
		this.ports.host.log(
			`[secrets] ${escalationRef(escalation.id)}: ${declined ? `${marks.question} of ${shortId(marks.agentId)} refused` : `${marks.question} was over already`}`,
		);
	}
}

/** The marks of what `agent`'s CLI asks a permission for; undefined: it asks for none. */
function promptMarks(agent: Agent): string | undefined {
	const ask = agent.permission;
	return ask === undefined ? undefined : permissionMarks(agent.id, ask.request);
}

/** `agent`'s permission prompt `ask`, on task `task`. */
function promptCondition(
	task: Task,
	agent: Agent,
	ask: { readonly request: RequestId },
): Condition {
	return taskCondition(
		"permission",
		task.id,
		permissionMarks(agent.id, ask.request),
	);
}

/** The marks of the question `agent` asks through its CLI; undefined: none. */
function askedMarks(agent: Agent): string | undefined {
	const ask = agent.question;
	return ask === undefined ? undefined : questionMarks(agent.id, ask.request);
}

/** The marks of `asked`, a question about a secret for `agent`. */
function secretMarks(
	agent: Agent,
	asked: Pick<CredentialQuestion, "id" | "since">,
): string {
	return credentialQuestionMarks({
		agentId: agent.id,
		question: asked.id,
		since: asked.since,
	});
}

/** The questions in Markdown, their options numbered as `agent answer` takes them. */
function questionWords(ask: QuestionAsk): string {
	let n = 0;
	return ask.questions
		.map((one) =>
			[
				`**${one.header}** ${one.text}${one.multiSelect ? " (複数選べる)" : ""}${one.allowsOther ? " (自由記述も可)" : ""}`,
				...one.options.map((option) => {
					n += 1;
					return optionLine(n, option);
				}),
			].join("\n"),
		)
		.join("\n\n");
}

/** The line to the leader: the question, and how to answer or forward it. */
export function memberQuestionMessage(
	agent: { readonly id: AgentId; readonly name: string },
	task: TitledTask,
	ask: QuestionAsk,
): string {
	return [
		`[member.question] ${taskMark(task.id)} のメンバー ${agent.name} の質問に答えてください: devhub --tell agent answer ${agent.id} ${ask.request} --option <番号>…`,
		questionWords(ask),
	].join("\n\n");
}
