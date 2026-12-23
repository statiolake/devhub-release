import { eventOf, exhausted } from "../../model/taskMoment.js";
import type { AgentId } from "../../model/ids.js";
import { failureText } from "../../model/failure.js";
import { escalationRef } from "../../model/raised.js";
import {
	isRowKind,
	sameCondition,
	conditionSaid,
} from "../../model/condition.js";
import type { TaskId } from "../../model/orchestrationIds.js";
import { linkName } from "../../model/github.js";
import { basename } from "node:path";
import { toldLine, type TurnWords } from "../../model/turns.js";
import type { TaskStates } from "./taskStates.js";
import type { Ledger } from "./ledger.js";
import type { TaskCards } from "./taskCards.js";
import type { CardReads } from "./cardReads.js";
import type { CardRereads } from "./cardRereads.js";
import type { CliAsks } from "./cliAsks.js";
import type { Troubles } from "./troubles.js";
import type { TaskActs } from "./taskActs.js";
import {
	rowsUntold,
	nextRung,
	told,
	conditionOf,
	unsettledEvent,
	conditionKey,
	type ToldWords,
	type KindRule,
	type Row,
} from "../../model/row.js";
import { eventMessage } from "./memberMessages.js";
import { clockTime } from "../../model/clockTime.js";
import { transcriptSection } from "../../model/devhubEscalation.js";
import type { Task } from "../../model/tasks.js";
import {
	agentsTaken,
	recordOf,
	type TaskHolder,
} from "../../model/taskPresence.js";
import type { TaskMoment } from "../../model/taskMoment.js";
import { holdWords } from "../../model/wait.js";
import { judge, type LoopAction } from "../../model/loop.js";
import { TROUBLE_BUTTONS } from "../../model/troubles.js";
import { placementWords } from "../../model/projectWorkflow.js";
import { overridingTrouble } from "../../model/forMaster.js";
import type { DevhubRaise, DevhubRaised } from "../../model/escalationRules.js";
import type { TaskStore } from "./taskStore.js";
import { EventDispatcher } from "./eventDispatcher.js";
import { shortId } from "./eventWords.js";
import { injected } from "../../model/injectedTexts.js";
import { failureReason } from "../failureReason.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import { questionGone } from "./cliAsks.js";
import type { ForkPool } from "./forks.js";
import type { MemberWords } from "./memberWords.js";
import type { Members } from "./members.js";

export interface TaskTellingPorts {
	/** What the service was handed. */
	readonly host: Pick<
		OrchestratorServicePorts,
		"log" | "agents" | "lastWords" | "transcript"
	>;
	readonly store: Pick<
		TaskStore,
		| "off"
		| "orchestratorAgentId"
		| "raiseByDevhub"
		| "task"
		| "tasks"
		| "troubles"
	>;
	readonly now: () => number;
	readonly observe: () => void;
	readonly publish: () => void;
	readonly members: Members;
	readonly memberWords: MemberWords;
	readonly events: EventDispatcher;
	readonly forks: ForkPool;
	readonly states: () => TaskStates;
	readonly ledger: () => Ledger;
	readonly cards: TaskCards;
	readonly cardReads: () => CardReads;
	readonly rereads: () => CardRereads;
	readonly cliAsks: () => CliAsks;
	readonly troubles: () => Troubles;
	readonly acts: TaskActs;
}

/**
 * What is said about a task, to whom, and when it goes further: the event in
 * flight told on its next rung (its member, the leader, the person), and
 * what the leader did not settle raised to the person. Kept here is the
 * words read back for a report on its way, and the leader last seen.
 */
export class TaskTelling {
	constructor(private readonly ports: TaskTellingPorts) {}

	/**
	 * Whether `row` can go on from where it stands: not while a turn in the
	 * pool says it (said, and counted, when that turn is over:
	 * `ForkPool.carries`), nor once it has gone up the ladder to the person
	 * (`Ledger.raisedAlready`): its escalation is where it is now.
	 */
	#goesOn(row: Row): boolean {
		return (
			!this.ports.forks.carries(row) && !this.ports.ledger().raisedAlready(row)
		);
	}

	/** The rows of `rows` not told yet by `via` (`rowsUntold`) that can go on. */
	leaderDue(rows: readonly Row[], via: KindRule["via"]): readonly Row[] {
		return rowsUntold(rows, via).filter((one) => this.#goesOn(one));
	}

	/**
	 * The loop's `tell` (docs/orchestrator.md, "The ladder"): task `task`'s
	 * event in flight told on its next rung, once — the member (the fact
	 * alone, a member's run; counted once its CLI took it), the leader (a
	 * leader turn: the fact for an event that starts with the leader, the
	 * audit for one the member did not react to; counted once that turn is
	 * over, `LeaderTurns.#turnOver`), or the master (a blocking trouble on the task,
	 * by rule). The row is read again here: one gone, or on another rung,
	 * since the pass decided is not told.
	 */
	tell(
		task: Task,
		action: Extract<LoopAction, { kind: "tell" }>,
		holder: TaskHolder,
	): void {
		const reached = holder.kind === "live" || holder.kind === "resumable";
		const row = eventOf(this.ports.states().momentOf(task), reached);
		const member = recordOf(holder);
		if (row === undefined || nextRung(row) !== action.rung) return;
		switch (action.rung) {
			case "member": {
				if (member === undefined) return;
				const text = eventMessage(
					task,
					this.#factText(row),
					action.hold === undefined ? undefined : holdWords(action.hold),
					// An event the master can mute: how to ask is said with it.
					isRowKind(row.kind) ? row.kind : undefined,
				);
				this.ports.memberWords.toMember(
					task,
					member.agentId,
					action.via,
					"event",
					text,
					() => {
						this.ports.ledger().markTold([{ condition: row, text }], "member", {
							agentId: member.agentId,
						});
					},
					[],
					false,
					() => {
						const now = this.ports.store.task(task.id);
						const flying =
							now === undefined
								? undefined
								: eventOf(this.ports.states().momentOf(now), reached);
						return (
							flying !== undefined &&
							sameCondition(flying, row) &&
							nextRung(flying) === "member"
						);
					},
				);
				this.ports.host.log(
					`[event] %${String(task.id)}: ${row.kind} to its member ${shortId(member.agentId)}`,
				);
				return;
			}
			case "leader": {
				const text = this.#leaderRungText(task, row);
				const sent = this.ports.events.turn({
					type: "task.notice",
					task: { id: task.id, title: task.title },
					text,
					conditions: [conditionOf(row)],
				});
				if (!sent) return;
				this.ports.host.log(
					`[event] %${String(task.id)}: ${row.kind} to the leader${told(row) ? " (it stands after the member's turn on it: the audit)" : ""}`,
				);
				return;
			}
			case "master":
				this.#raiseUnsettled(task.id, row);
				return;
		}
	}

	/**
	 * What row `row` says: the fact and the one next step
	 * (docs/orchestrator.md, "A notification is a fact and the one next
	 * step"). When it was read is no one's business but the audit's
	 * (`member_ignored`, which says when the member was told).
	 */
	#factText(row: Row): string {
		return row.text;
	}

	/**
	 * The leader's rung of row `row` of task `task`: the fact, for an event
	 * that starts with the leader; for one its member was told and did not
	 * react to, the audit (`member_ignored`): its fixed sentence, the
	 * member's notification as it went, and the member since. One whose turn
	 * was cut (stopped, or its program ended: the machine restarted) ignored
	 * nothing, and the leader is told so (`member_cut`).
	 */
	#leaderRungText(task: Task, row: Row): string {
		const toMember = row.rungs?.find((one) => one.to === "member");
		if (toMember === undefined)
			return injected("leader_notice", {
				TASK: String(task.id),
				TITLE: task.title,
				KIND: row.kind,
				WHAT: this.#factText(row),
			});
		const agents = this.ports.host.agents();
		const members = agentsTaken(task, this.ports.store.tasks(), agents);
		const since =
			members.length === 0
				? "主担当がいない"
				: members
						.map(
							(one) =>
								`${one.name ?? shortId(one.id)} (${one.status}${one.question === undefined ? "" : "、質問待ち"}${one.permission === undefined ? "" : "、許可待ち"})`,
						)
						.join(", ");
		const cut = members.some(
			(one) =>
				one.id === toMember.agentId &&
				one.reading.lastTurn?.outcome === "interrupted",
		);
		return injected(cut ? "member_cut" : "member_ignored", {
			TASK: String(task.id),
			TITLE: task.title,
			AT: new Date(toMember.at).toISOString(),
			TOLD: toldLine(toMember.text),
			SINCE: `${since}。事実は変わっていない: ${this.#factText(row)}`,
		});
	}

	/**
	 * The master's rung of event `row` of task `taskId`: nobody on its
	 * ladder made it untrue, read fresh — DevHub raises a blocking trouble
	 * report on the task, by rule (`unsettledEvent`: the event, every rung
	 * told, the facts DevHub believes). The task's error state: nothing is
	 * told about it until the person handles the report.
	 */
	#raiseUnsettled(taskId: TaskId, row: Row): void {
		// Raised with the last words of those it told, read first: not
		// raised until they are (`#wordsBefore`), so no report goes without.
		const words = this.#wordsBefore(row);
		if (words === undefined) return;
		const task = this.ports.store.task(taskId);
		const now = this.ports.now();
		const facts = [
			`読んだ時刻: ${clockTime(this.ports.rereads().readAt(taskId), now)}`,
			...(task === undefined ? [] : this.#believed(task)),
		];
		// The report is the person's to read: the kind, the ids and the exact
		// times are the journal's.
		this.ports.host.log(
			`[trouble.unsettled] ${row.subject}: ${conditionSaid(row)}; told: ${(
				row.rungs ?? []
			)
				.map(
					(one) =>
						`${one.to}${one.agentId === undefined ? "" : ` ${one.agentId}`} at ${new Date(one.at).toISOString()}`,
				)
				.join(", ")}`,
		);
		const names = this.ports.members.agentNames();
		const condition = {
			subject: row.subject,
			kind: row.kind,
			marks: row.marks,
		};
		// The person's handling of it is another there (`KindRule.reportAgain`):
		// its 「再試行」 runs the cleanup again (`TaskEndings.retryHeld`).
		const held = row.kind === "cleanup_leftovers" && task !== undefined;
		const said = unsettledEvent(
			row,
			facts,
			words,
			{
				now,
				name: (id) =>
					names.get(id) ?? task?.agents.find((one) => one.agentId === id)?.name,
			},
			held
				? heldReportCan(taskId, task.cleanupHold?.leftovers ?? [])
				: undefined,
		);
		this.ports.troubles().raiseByDevhub({
			taskId,
			blocking: true,
			origin: "devhub",
			...said,
			condition,
		});
		this.#wordsRead.delete(conditionKey(row));
		this.ports.host.log(
			`[event] %${String(taskId)}: ${row.kind} not settled by the member nor the leader: a trouble raised`,
		);
	}

	/**
	 * The words each agent told on row `row`'s rungs said back, read for the
	 * master's rung (`lastWordsSection`): kept
	 * on the rung when its turn was read over (a leader's fork), else read
	 * from the agent's conversation (`lastWords`). Undefined while a read
	 * runs — the pass after it raises; one lost with a restart is read again
	 * by the next pass (level). A read that fails is said, never left out.
	 */
	#wordsBefore(row: Row): readonly (ToldWords | undefined)[] | undefined {
		const key = conditionKey(row);
		const rungs = row.rungs ?? [];
		const told = JSON.stringify(rungs);
		const known = this.#wordsRead.get(key);
		if (known?.rungs === told) return known.words;
		const read = this.ports.host.lastWords;
		const unread = (error: unknown): ToldWords => ({
			kind: "unread",
			reason: failureReason(error, "reading what an agent said back"),
		});
		const of = (turn: TurnWords | "not_found" | "gone"): ToldWords =>
			turn === "gone" || turn === "not_found"
				? { kind: turn }
				: {
						...(turn.over
							? {
									kind: "said" as const,
									text: turn.text ?? "",
									...(turn.outcome === "interrupted"
										? { cut: true as const }
										: {}),
								}
							: { kind: "no_turn" as const }),
						...(turn.did === undefined ? {} : { did: turn.did }),
					};
		const each = rungs.map(
			(rung): ToldWords | undefined | Promise<ToldWords> => {
				if (rung.failed === true) return undefined;
				// Kept on the rung when its turn was read (a fork's
				// conversation is closed by now): never read again.
				if (rung.said !== undefined || rung.did !== undefined)
					return {
						...(rung.said === undefined
							? { kind: "no_turn" as const }
							: { kind: "said" as const, text: rung.said }),
						...(rung.did === undefined ? {} : { did: rung.did }),
					};
				if (rung.agentId === undefined) return undefined;
				try {
					const turn = read(rung.agentId, rung.text);
					return turn instanceof Promise ? turn.then(of, unread) : of(turn);
				} catch (error: unknown) {
					return unread(error);
				}
			},
		);
		if (!each.some((one) => one instanceof Promise)) {
			const words = each as readonly (ToldWords | undefined)[];
			this.#wordsRead.set(key, { rungs: told, words });
			return words;
		}
		this.#wordsRead.set(key, { rungs: told });
		void Promise.all(each).then((words) => {
			if (this.#wordsRead.get(key)?.rungs !== told) return;
			this.#wordsRead.set(key, { rungs: told, words });
			this.ports.observe();
		});
		return undefined;
	}

	/** Each row's told agents' words, read or being read for its master's rung (`#wordsBefore`). */
	readonly #wordsRead = new Map<
		string,
		{
			readonly rungs: string;
			readonly words?: readonly (ToldWords | undefined)[];
		}
	>();

	/**
	 * What DevHub believes of task `task`'s cards, a line each, as last read:
	 * each card's class and the workflow's reading (where the Issue is, and
	 * the step it reads in, or why none is decided).
	 */
	#believed(task: Task): readonly string[] {
		const cards = this.ports.cards.cardsOf(task);
		const workflow = cards.workflow;
		return [
			...[...cards.classes].map(
				([key, cls]) =>
					`${linkName(key)}: ${cls === undefined ? "読めていない" : cls === "closed" ? "閉じている" : "開いている"}`,
			),
			...(workflow === undefined
				? []
				: [
						`ワークフロー: ${placementWords(workflow.placement)}、${workflow.reading.kind === "matched" ? `工程「${workflow.reading.state.name}」` : this.ports.cardReads().undecidedWords(task, workflow.reading)}`,
					]),
		];
	}

	/**
	 * Task `task`'s requests the leader's one turn did not settle — a
	 * screening with no verdict, a member's question unanswered — at their
	 * master's rung (`nextRung`): a question goes to the person as the
	 * question it is (`#forwardExhausted`); a screening is DevHub's to have
	 * misread, a blocking trouble. The loop's `raise`.
	 */
	raiseExhausted(moment: TaskMoment): void {
		const { task } = moment;
		for (const row of exhausted(moment)) {
			if (row.kind === "question") {
				if (this.ports.acts.actDue(task, "question"))
					this.#forwardExhausted(task, row);
				continue;
			}
			this.#raiseUnsettled(task.id, row);
		}
	}

	/**
	 * The rows of `moment`'s task that `actions` are about to tell someone on: what
	 * GitHub is read again for first (`CardRereads.freshBefore`).
	 */
	rowsTold(moment: TaskMoment, actions: readonly LoopAction[]): readonly Row[] {
		const event = eventOf(moment);
		return actions.flatMap((one) =>
			one.kind === "raise"
				? exhausted(moment)
				: one.kind === "tell" && event !== undefined
					? [event]
					: [],
		);
	}

	/**
	 * DevHub's escalation `raise` — a member's live request only the master
	 * can answer (a CLI's prompt or question, a usage limit, a `browser
	 * ask`, a question the leader forwards) — shown at once
	 * (`raiseByDevhub`): nothing while one stands for its condition; else on
	 * its task, where it outranks any other escalation and waits behind an
	 * older live request (the store's precedence, `model/forMaster.ts`); about no task, on a tracking task
	 * made for it. Nothing retreats elsewhere. `level`: a rule that reads its
	 * condition each pass, raised through the judgment with the member's own
	 * state set aside (`judge`): not while the person talks with the member,
	 * nor while the task is otherwise active (the person's answer on
	 * its way — the same request is never answered twice —, a leader turn
	 * about it); it raises the pass the task is quiescent if the condition
	 * still holds then. **Not raised while a trouble stands on its task**
	 * (`overridingTrouble`, `model/forMaster.ts`: a trouble is stronger, and
	 * never shown beside one): undefined, raised by its rule's next reading
	 * once the report is handled.
	 */
	raiseDevhub(raise: DevhubRaise, level = false): DevhubRaised | undefined {
		const store = this.ports.store;
		if (store.off) {
			this.ports.host.log(
				`[escalation] not raised, the board is off: ${raise.title}`,
			);
			return undefined;
		}
		const task =
			raise.taskId === undefined ? undefined : store.task(raise.taskId);
		if (
			task !== undefined &&
			task.done === undefined &&
			overridingTrouble({ troubles: store.troubles() }, task.id) !== undefined
		)
			return undefined;
		if (level && task !== undefined && task.done === undefined) {
			const now = judge(this.ports.states().momentOf(task), "member");
			if (now === "active") return undefined;
		}
		const raised = store.raiseByDevhub(raise, this.ports.now());
		if (raised.kind !== "stands") {
			const tracking = store.task(raised.escalation.taskId)?.tracking === true;
			this.ports.host.log(
				`[escalation] DevHub raised ${escalationRef(raised.escalation.id)} (${raised.escalation.kind}, %${String(raised.escalation.taskId)}${tracking ? ", its tracking task" : ""}): ${raise.condition.kind} ${raise.condition.subject} ${raise.condition.marks}`,
			);
			this.ports.publish();
		}
		return raised;
	}

	/**
	 * A member's question the leader's turns did not answer (`question`,
	 * exhausted; no leader turn about its task runs): its row onto the
	 * board, by DevHub.
	 */
	#forwardExhausted(task: Task, notice: Row): void {
		const found = this.ports.cliAsks().questionOf(task, notice.marks);
		// The notice is read off the live questions this same pass.
		if (found === undefined) {
			this.ports.acts.actFailed(
				task.id,
				"question",
				questionGone(notice.marks),
			);
			return;
		}
		this.ports
			.cliAsks()
			.raiseQuestion(
				found.agent,
				task,
				found.ask,
				"リーダーのターンで答えが出なかった: DevHub がマスターに回した",
			);
		this.ports.acts.actWorked(task.id, "question");
		this.ports.host.log(
			`[devhub] ${notice.marks}: the leader's turn did not answer it: forwarded to the board`,
		);
	}

	/**
	 * The leader as a member's question finds it: listed (`live`); assigned
	 * and not listed yet since DevHub started or since it was assigned
	 * (`starting`: the question waits for it); none assigned, or listed and
	 * gone since (`gone`: the board takes the question).
	 */
	leaderReach(): "live" | "starting" | "gone" {
		const leader = this.ports.store.orchestratorAgentId;
		if (leader === undefined) return "gone";
		if (this.ports.host.agents().some((one) => one.id === leader))
			return "live";
		return this.#leaderListed === leader ? "gone" : "starting";
	}

	/**
	 * The leader last seen listed (`OrchestratorService.#pass`): one not listed since is gone
	 * only once it was (`leaderReach`). In memory: after a restart, the
	 * leader is waited for until it is listed.
	 */
	#leaderListed: string | undefined;

	/**
	 * `agentId`'s transcript, just before the problem, appended to what
	 * `about` names (`add`: the escalation DevHub raised) once read.
	 * Not read: said so in it, never left silent.
	 */
	attachTranscript(
		agentId: AgentId,
		about: string,
		add: (text: string) => void,
	): void {
		const read = this.ports.host.transcript;
		const who = `agent=${shortId(agentId)}`;
		const append = (text: string): void => {
			try {
				add(text);
				this.ports.publish();
			} catch (error: unknown) {
				this.ports.host.log(
					`[devhub] ${about}: its transcript could not be added: ${failureText(error)}`,
				);
			}
		};
		void Promise.resolve()
			.then(() => read(agentId))
			.then(
				(text) => {
					append(
						text === undefined
							? `\n\n(${who} のトランスクリプトは読めなかった)`
							: transcriptSection(who, text),
					);
				},
				(error: unknown) => {
					append(
						`\n\n(${who} のトランスクリプトを読めなかった: ${failureReason(error, `${about}: reading its transcript`)})`,
					);
				},
			);
	}

	/** The leader `id` is listed: from now on, not listed is gone (`leaderReach`). */
	sawLeader(id: string): void {
		this.#leaderListed = id;
	}

	/** The words read for row `row`'s report are let go: read again for the next. */
	forgetWords(row: Row): void {
		this.#wordsRead.delete(conditionKey(row));
	}
}

/** A leftover's line (`<worktree>: <what>`), its folder by its name alone. */
function folderNamed(leftover: string): string {
	const end = leftover.indexOf(": ");
	return end < 0
		? leftover
		: `${basename(leftover.slice(0, end))}: \`${leftover.slice(end + 2)}\``;
}

/**
 * What the person can do on the report a held cleanup stands under: its two
 * buttons, and discarding (`#raiseUnsettled`): neither button discards anything;
 * only the command that says so does (`task cleanup --discard`).
 */
function heldReportCan(
	taskId: TaskId,
	leftovers: readonly string[],
): readonly string[] {
	const id = String(taskId);
	return [
		// What they decide about: the worktree by its folder's name.
		...(leftovers.length === 0
			? []
			: [
					"- 残っている作業:",
					...leftovers.map((one) => `  - ${folderNamed(one)}`),
				]),
		`- 「${TROUBLE_BUTTONS.retry}」: 後片付けをいま試し直す（何も捨てない）。worktree に何も残っていなければ、決まっていたとおりタスクを閉じる（外す）。残っていればまた止まり、この報告がまた上がる。`,
		`- 「${TROUBLE_BUTTONS.close}」: この報告を閉じるだけ。worktree に作業が残っている限り、すぐにまた上がる。`,
		"- 残っている作業をコミットして push するか消せば（メンバーやリーダーに頼む、自分でする）、DevHub が worktree を読み直し、タスクを閉じてこの報告を取り下げる。",
		`- 残っている作業を捨てて閉じるのは、そう言うコマンドだけ: \`devhub --tell task cleanup ${id} --discard\` (worktree のコミットしていない変更と未追跡のファイルを捨て、worktree を消す。ブランチとそのコミットは残る)。リーダーとの会話で頼んでもよい。`,
	];
}
