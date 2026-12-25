import { shortId } from "../../model/idNames.js";
import { type AgentId } from "../../model/ids.js";
import { judge } from "../../model/loop.js";
import type { Ledger } from "./ledger.js";
import { memberCondition } from "../../model/condition.js";
import type { Agent } from "../../model/agent.js";
import { taskMark, type TaskId } from "../../model/orchestrationIds.js";
import {
	pointReferences,
	sharedNames,
	sharedPictureNamesRefusal,
	unplacedPicturesRefusal,
	unreferencedAttachments,
} from "../../model/escalationVisuals.js";
import type { TaskStates } from "./taskStates.js";
import type { DirectTalk } from "./directTalk.js";
import type { TaskEndings } from "./taskEndings.js";
import type { Troubles } from "./troubles.js";
import type { TaskActs } from "./taskActs.js";
import { agentWorks } from "../../model/memberState.js";
import { dateTime } from "../../model/clockTime.js";
import { reasonOf } from "../../model/failure.js";
import type { Addressee } from "../../model/row.js";
import type { PictureUpload } from "../../ipc/orchestrator.js";
import { EscalationError } from "../../model/escalationChecks.js";
import type { StartCommand } from "../cli/tell/call.js";
import type { Task, TaskWords, WordsFrom } from "../../model/tasks.js";
import { agentsTaken } from "../../model/taskPresence.js";
import type { TaskHolder } from "../../model/taskPresence.js";
import type { MemberRunField } from "../../model/taskMoment.js";
import { MemberRuns } from "./runBackground.js";
import type { WriteAt } from "./handover.js";
import type { TaskStore } from "./taskStore.js";
import { EventDispatcher } from "./eventDispatcher.js";
import type { OrchestratorEvent } from "./events.js";
import { PictureError, type PictureSubject } from "./personPictures.js";
import { ForkPool } from "./forks.js";
import { bothRead, Refusal } from "../../model/refusal.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import { agentOf, type KindReadings } from "./conditions.js";
import type { Members } from "./members.js";
import type { MemberStops } from "./memberStops.js";
import { beingClosed } from "../../model/close.js";

/** Why the master's words for a task wait on it (`giveWords`). */
const NOBODY_TAKES_WORDS = bothRead("メンバーもリーダーもいない");

/**
 * How long the person's instruction waits for the member's turn it
 * interrupted to end (`interruptFor`): past it, the words go as the
 * leader's do (at the member's next input point), said in the log.
 */
export const INTERRUPT_GRACE_MS = 30_000;

/**
 * What `#refuseUnreachable` refuses: words for the task's agent (`what`:
 * 指示, メンバーへの言葉). `by`: who is told — only the person is pointed
 * at the terminal, which they type in themselves.
 */
export interface UntoldWords {
	readonly kind: "words";
	readonly what: string;
	readonly by: "person" | "leader";
}

/** A member that stopped, gone on with so that it is told `text`. */
export interface MemberResume {
	/** The task's Agent it was. */
	readonly agentId: AgentId;
	readonly text: string;
	/** The person's pictures with the words: its image blocks. */
	readonly pictures: readonly string[];
}

export interface MemberWordsPorts {
	readonly ledger: () => Ledger;
	/** What the service was handed. */
	readonly host: Pick<
		OrchestratorServicePorts,
		| "agents"
		| "interruptTurn"
		| "log"
		| "setTimer"
		| "deliver"
		| "runStart"
		| "resumeMember"
		| "sessionsRead"
		| "keepPictures"
	>;
	readonly store: Pick<
		TaskStore,
		"giveWords" | "requireTask" | "setFailures" | "task" | "tasks"
	>;
	readonly now: () => number;
	readonly observe: () => void;
	readonly publish: () => void;
	readonly members: Members;
	readonly stops: MemberStops;
	/** `run_background` for members' runs (`runBackground.ts`). */
	readonly runs: MemberRuns;
	readonly events: EventDispatcher;
	readonly forks: ForkPool;
	readonly states: () => TaskStates;
	readonly directTalk: () => DirectTalk;
	readonly endings: () => TaskEndings;
	readonly troubles: () => Troubles;
	readonly acts: TaskActs;
}

/**
 * Words for a task's member: who receives them now (the member, or the
 * leader when the task has none), how they go — into its conversation, or
 * its session resumed or a new Agent started with them — and whether the
 * turn under way is interrupted for them. They wait on the task until they
 * are taken; kept here is only which turns were interrupted, and when.
 */
export class MemberWords {
	constructor(private readonly ports: MemberWordsPorts) {}

	/**
	 * Refuse what for task `id` could never reach its agent, nor come back
	 * from it: a terminal bound to it (`Wait`: terminal), to which
	 * the loop sends nothing. Said at the door, never held where nobody
	 * sees them (`unreachableRefusal`).
	 */
	#refuseUnreachable(id: TaskId | undefined, what: UntoldWords): void {
		if (id === undefined) return;
		const task = this.ports.store.task(id);
		if (task === undefined || task.done !== undefined) return;
		const terminal = this.ports.members.terminalOf(
			task,
			this.ports.host.agents(),
		);
		if (terminal !== undefined)
			throw new EscalationError(unreachableRefusal(task.id, terminal, what));
	}

	/**
	 * The members whose turn DevHub interrupted for the person's instruction
	 * (`interruptFor`), and when: until each is seen not at work.
	 */
	readonly #interrupted = new Map<AgentId, number>();

	/**
	 * Whether the instruction `words` for task `task`'s member `agentId`
	 * waits for the turn it interrupts (docs/orchestrator.md, "The person's
	 * instruction interrupts"). The one rule, by who spoke: words with the
	 * person's among them, for a member whose turn is at work (`working`,
	 * not a maintenance turn, not waiting on the person), interrupt that
	 * turn through its CLI (`interruptTurn`), once: the words stay on the
	 * task, and every word given meanwhile joins them, until the member is
	 * not at work — then they go in one message, in order, as its next
	 * turn. The leader's words alone, a member not at work (idle, at its
	 * prompt with background work, waiting on a permission prompt or its
	 * question, compacting): not interrupted, sent as before. A turn that has not ended
	 * `INTERRUPT_GRACE_MS` after the interrupt, or an interrupt that failed:
	 * the words go at its next input point, logged.
	 */
	interruptFor(
		task: Task,
		agentId: AgentId,
		words: readonly TaskWords[],
		live: ReadonlyMap<AgentId, Agent>,
	): boolean {
		const agent = live.get(agentId);
		if (agent === undefined || !turnAtWork(agent)) {
			this.#interrupted.delete(agentId);
			return false;
		}
		if (!words.some((one) => one.from === "person")) return false;
		const who = `${taskMark(task.id)}: the person's instruction to ${shortId(agentId)}`;
		const asked = this.#interrupted.get(agentId);
		const now = this.ports.now();
		if (asked === undefined) {
			this.#interrupted.set(agentId, now);
			this.ports.host.log(`[loop] ${who}: its turn interrupted for it`);
			this.ports.host.setTimer(INTERRUPT_GRACE_MS, () => {
				this.ports.observe();
			});
			void Promise.resolve()
				.then(() => this.ports.host.interruptTurn(agentId))
				.catch((error: unknown) => {
					// Failed: not waited for — the words go at once, as before.
					this.#interrupted.set(agentId, -Infinity);
					const why = reasonOf(error);
					this.ports.host.log(
						`[loop] ${who}: its turn could not be interrupted (${why.message}): sent at its next input point`,
					);
					// DevHub could not correct its member: a blocking trouble
					// (docs/orchestrator.md, "困りごと").
					this.ports.troubles().raiseByDevhub({
						taskId: task.id,
						blocking: true,
						origin: "devhub",
						condition: memberCondition("interrupt_failed", task.id, agentId),
						reason: why,
						title: `${taskMark(task.id)} のメンバーのターンを人の指示のために止められなかった`,
						markdown: [
							`DevHub は人の指示のためにメンバー ${shortId(agentId)} のターンを止めようとして失敗した: ${why.shown}`,
							"指示はメンバーの次の入力点で届く。",
							`- 時刻: ${dateTime(this.ports.now())}`,
						].join("\n"),
					});
					this.ports.observe();
				});
			return true;
		}
		if (now - asked < INTERRUPT_GRACE_MS) return true;
		if (asked !== -Infinity)
			this.ports.host.log(
				`[loop] ${who}: its turn did not end ${String(INTERRUPT_GRACE_MS / 1000)} s after the interrupt: sent at its next input point`,
			);
		return false;
	}

	/** The words that wait in a member's conversation, each asked whether they are still to be said. */
	readonly #waiting = new Map<AbortController, () => boolean>();

	/**
	 * Each pass: words that wait for a member's input point and no longer
	 * stand are taken back out of its conversation, and the loop decides
	 * again, as it does for words it had not handed over yet.
	 */
	takeBackStale(): void {
		for (const [noLonger, stale] of [...this.#waiting]) {
			if (!stale()) continue;
			this.#waiting.delete(noLonger);
			noLonger.abort();
		}
	}

	/**
	 * Words for task `task`'s member, `agentId`, by `via`: sent into its open
	 * conversation — an instruction at once, even while it works; events and
	 * a nag as a member's run (`run_background`) — or its stopped session
	 * resumed with them as its first message (a member's run). `delivered`
	 * runs once its CLI took them; a send that fails leaves the field, is
	 * kept on the task (`TaskActs.actFailed`, `send`), and is made again at its time —
	 * or as a resume, when the agent has ended. Events and a nag are judged again when
	 * they go, not only when they were decided (`judge`, the run itself set
	 * aside): a run that waited behind `max_running` while someone came to
	 * work on the task, or an escalation opened, is not sent, and the next
	 * pass decides again. Handed over, they are judged at each pass until the
	 * member's conversation has written them (`takeBackStale`). A resume at a usage limit's reset is the
	 * `usage_limit` escalation's own end (its member running withdraws it):
	 * an escalation open does not hold it, someone at work does.
	 */
	toMember(
		task: Task,
		agentId: AgentId,
		via: "send" | "resume",
		field: MemberRunField,
		text: string,
		delivered: () => void,
		/** The person's pictures with the words (`Task.instruction`): its image blocks. */
		pictures: readonly string[] = [],
		/** The person's words are among them: they go even in direct talk. */
		personWords = false,
		/**
		 * An event's: whether it is still the task's event in flight on this
		 * rung when it goes (one at a time: what came since may go first).
		 */
		still?: () => boolean,
	): void {
		const id = task.id;
		// An event waits its turn behind `max_running`: judged again when it
		// goes, not only when it was decided — someone at work on the task
		// now, or an escalation opened, and it is dropped; the next pass
		// decides again. A resume at a usage limit's reset is that
		// `usage_limit` escalation's own end: the escalation does not hold it.
		const stale = (): boolean => {
			if (field === "instruction") return false;
			const now = this.ports.store.task(id);
			if (now === undefined) return false;
			if (still !== undefined && !still()) {
				this.ports.host.log(
					`[loop] ${taskMark(id)}: ${field} to ${shortId(agentId)} dropped: its event is no longer the one in flight`,
				);
				return true;
			}
			const judged = judge(this.ports.states().momentOf(now), "member");
			const why =
				judged !== "quiescent" &&
				!(field === "resume" && judged === "escalated")
					? `the task is ${judged} now`
					: // Words it took (an instruction past the limit) whose turn is
						// not seen yet: the task is moving, read again after it.
						field === "event" && this.ports.runs.handedOver(id)
						? "words it took are not read back yet"
						: undefined;
			if (why === undefined) return false;
			this.ports.host.log(
				`[loop] ${taskMark(id)}: ${field} to ${shortId(agentId)} dropped: ${why}`,
			);
			return true;
		};
		// Direct talk holds every word but the person's own, never drops
		// them: the field stays, and goes once the person is done.
		const notNow = (): boolean =>
			(!personWords && this.ports.directTalk().isDirectTalk(agentId)) ||
			stale();
		const send = (): Promise<boolean | WriteAt> => {
			if (notNow()) return Promise.resolve(false);
			// A member stopped by a failure takes nothing until it gets going
			// again (`MemberStops.kinds`): the words are not queued where they
			// would wait for ever, and go on the pass after it does. (The
			// loop holds an instruction for it before; a run accepted
			// before the stop meets it here.)
			if (
				this.ports.stops.stoppedOf(
					this.ports.store.task(id) ?? task,
					this.ports.host.agents(),
				)?.id === agentId
			) {
				this.ports.host.log(
					`[loop] ${taskMark(id)}: ${field} to ${shortId(agentId)} held: the member stands stopped`,
				);
				return Promise.resolve(false);
			}
			// The master's words among them: shown in the member's pane as the
			// master's, not as DevHub's own.
			const noLonger = new AbortController();
			const outcome = this.ports.host.deliver(
				agentId,
				text,
				pictures,
				personWords ? "person-words" : undefined,
				noLonger.signal,
			);
			if (outcome instanceof Promise) this.#waiting.set(noLonger, notNow);
			return Promise.resolve(outcome).then(
				(took): boolean | WriteAt => {
					this.#waiting.delete(noLonger);
					if (took === false) {
						this.ports.acts.actFailed(
							id,
							"send",
							bothRead("相手のエージェントが受け取る前に終わった"),
						);
						this.ports.host.log(
							`[loop] ${taskMark(id)}: ${field} to ${shortId(agentId)} not taken (the agent ended first)`,
						);
						this.ports.publish();
						return false;
					}
					// Taken back here: they stay what they were on the task.
					if (took === "withdrawn" && noLonger.signal.aborted) return false;
					if (took === "withdrawn") {
						// The person took them out of the member's conversation: said
						// again, they would only be taken out again.
						this.ports.host.log(
							`[loop] ${taskMark(id)}: ${field} to ${shortId(agentId)} taken back by the person before it was sent: not said again`,
						);
						delivered();
						this.ports.publish();
						return false;
					}
					delivered();
					this.ports.acts.actWorked(id, "send");
					this.ports.publish();
					return took.written === undefined
						? true
						: { agent: agentId, written: took.written };
				},
				(error: unknown): boolean => {
					this.#waiting.delete(noLonger);
					this.ports.acts.actFailed(id, "send", reasonOf(error));
					return false;
				},
			);
		};
		if (via === "send") {
			const label = `${field} to ${shortId(agentId)}`;
			// An instruction goes even while the member works: a run that
			// starts past the limit, counted once handed over, so no pass nags
			// the member before its turn on it is seen.
			this.ports.runs.accept(id, label, send, "send", {
				field,
				pastLimit: field === "instruction",
			});
			return;
		}
		const label = `resume ${shortId(agentId)} with the ${field}`;
		// It waited its turn: somebody may have gone on with the conversation
		// meanwhile, or taken the task. No start then, and none that failed: what
		// it carried stays on the task, for whoever the next pass finds.
		const goneOn = (): boolean => {
			const now = this.ports.store.task(id);
			const holder =
				now === undefined
					? undefined
					: this.ports.members.holderOf(now, this.ports.host.agents());
			if (holder?.kind === "resumable" && holder.record.agentId === agentId)
				return false;
			this.ports.host.log(
				`[loop] ${taskMark(id)}: ${label} dropped: that member is no longer the one to resume (${holder?.kind ?? "no task"})`,
			);
			return true;
		};
		const accepted = this.ports.runs.accept(
			id,
			label,
			() =>
				stale() || goneOn()
					? Promise.resolve(false)
					: this.#runStart(id, "agent-resume", () =>
							this.ports.host.resumeMember({ agentId, text, pictures }),
						).then((ok) => {
							if (ok) {
								delivered();
								this.ports.acts.actWorked(id, "send");
							}
							return ok;
						}),
			"start",
		);
		// The loop never asks while the task is working, and a start in
		// flight is: one refused here is a DevHub bug, said, never dropped.
		if (!accepted)
			this.ports.host.log(
				`[devhub] DevHub bug: ${taskMark(id)}: the loop asked to ${label} while ${this.ports.runs.inFlightStart(id) ?? "a start"} is in flight`,
			);
	}

	/**
	 * `run_background` for a start the leader typed (`agent new --task`,
	 * `issue assign --task`, `agent resume` with a prompt): accepted at once,
	 * carried out through its command's own path when the members' limit
	 * allows. The task is 処理中 from now on either way.
	 */
	runBackground(task: TaskId, start: StartCommand): void {
		const refused = this.startRefusal(task);
		if (refused !== undefined) throw new Refusal(refused);
		this.ports.runs.accept(
			task,
			start.command.verb,
			() =>
				this.#runStart(task, start.command.verb, () =>
					this.ports.host.runStart(task, start),
				),
			"start",
			{
				workspace: start.prepared?.workspaceId,
			},
		);
		this.ports.publish();
	}

	/**
	 * Why a start or resume of task `task` is refused now, or undefined:
	 * one in flight (`MemberRuns`) — a second would put two agents on its
	 * session or worktree. The one fact: `runBackground` refuses by it, and
	 * the loop's `start_member` never stands while it holds (the loop reads
	 * the task as working, `MemberRuns.working`).
	 */
	startRefusal(task: TaskId): string | undefined {
		const other = this.ports.runs.inFlightStart(task);
		return other === undefined
			? undefined
			: `${taskMark(task)} にはもう始めているもの (${other}) があり、起動したらエージェントを付けます (task show ${String(task)})。別のものを始める前に、待つか止めてください。`;
	}

	/**
	 * A start carried out, called `what`: whether it came up. One that
	 * failed is the leader's `start_failed` (`Ledger.startFailed`).
	 */
	async #runStart(
		id: TaskId,
		what: string,
		start: () => Promise<string>,
	): Promise<boolean> {
		try {
			const reply = await start();
			this.ports.host.log(
				`[run.start] ${taskMark(id)}: ${what}: ${reply.split("\n")[0] ?? ""}`,
			);
			return true;
		} catch (error: unknown) {
			const reason = reasonOf(error);
			this.ports.host.log(
				`[run.start] ${taskMark(id)}: ${what} failed: ${reason.message}`,
			);
			this.ports.ledger().startFailed(id, what, reason);
			this.ports.observe();
			return false;
		}
	}

	/**
	 * The person's words about task `id` from its popover's composer, to
	 * whoever receives the master's words for it (`wordsRecipient`): its
	 * member — the task's `instruction`, sent by the loop even while it
	 * works, and in off — or, with no member, the
	 * leader at once (`giveWords`). Their pictures are kept in the
	 * task's folder first (`personPictures.ts`) and go with the words as
	 * image blocks. A task that is not open,
	 * or neither words nor a picture, is refused.
	 */
	instruct(
		id: TaskId,
		text: string,
		pictures: readonly PictureUpload[] = [],
	): void {
		const trimmed = text.trim();
		if (trimmed === "" && pictures.length === 0)
			throw new Refusal("指示には言葉か画像を付けてください");
		checkPlacedPictures(trimmed, pictures);
		const task = this.ports.store.task(id);
		if (task === undefined || task.done !== undefined)
			throw new Refusal(
				`${taskMark(id)} は開いているタスクではありません。指示は開いているタスクに出してください`,
				"このタスクはもう開いていません。指示は開いているタスクに出してください。",
			);
		this.#refuseUnreachable(task.id, {
			kind: "words",
			what: "指示",
			by: "person",
		});
		const kept = this.keepPictures(
			{ kind: "task", id: task.id },
			`instruction-${String(this.ports.now())}`,
			pictures,
		);
		const words = placedPictures(trimmed, pictures, kept);
		const to = this.wordsRecipient(task);
		this.carryWords(task, to, words, kept);
		// The person's words are tried now, whatever a send failed on before.
		const now = this.ports.now();
		this.ports.store.setFailures(id, (failed) =>
			failed?.map((one) => (one.act === "send" ? { ...one, next: now } : one)),
		);
		this.ports.observe();
	}

	/**
	 * Who an extension's message to agent `agentId` reaches (`agents.send`,
	 * the review's comments): for an agent of an open task, the task's
	 * member — the open agent running its conversation when there
	 * is one, else its name alone (the words wait on the task for it, or go
	 * to the leader with no primary: `sendFromExtension`). Undefined: not a
	 * task's agent — the message goes to it as it is.
	 */
	extensionRecipient(
		agentId: AgentId,
	):
		| { readonly task: TaskId; readonly id?: AgentId; readonly name?: string }
		| undefined {
		const task = this.ports.members.taskOf(agentId);
		if (task === undefined || task.done !== undefined) return undefined;
		const holder = this.ports.members.holderOf(task, this.ports.host.agents());
		switch (holder.kind) {
			case "live":
			case "unfollowed":
				return { task: task.id, id: holder.agent.id, name: holder.agent.name };
			case "resumable":
			case "sessionsNotRead":
				return { task: task.id, name: holder.record.name };
			case "terminal":
			case "none":
				return { task: task.id };
		}
	}

	/**
	 * An extension's message to agent `agentId`, an agent of an open task:
	 * the master's words for the task (`instruct`) — to its member,
	 * sent by the loop even while it works and resumed when it is stopped,
	 * or to the leader when the task has none. Never to an
	 * earlier agent of it the person happened to have selected. False: not a task's
	 * agent (the caller sends to it as it is).
	 */
	sendFromExtension(agentId: AgentId, text: string): boolean {
		const recipient = this.extensionRecipient(agentId);
		if (recipient === undefined) return false;
		this.instruct(recipient.task, text);
		return true;
	}

	/**
	 * The master's words for task `task`, to `to` (`wordsRecipient`): its
	 * member's — the task's `instruction`, copied to the main leader — or
	 * the leader's (`giveWords`).
	 */
	carryWords(
		task: Task,
		to: Addressee,
		words: string,
		pictures: readonly string[],
	): void {
		this.words(task.id, "person", words, pictures);
		if (to === "leader") this.giveWords(task.id);
	}

	/**
	 * Who receives the master's words for open task `task` now — the one
	 * decision, for every path that carries them and for what the board
	 * names (`TaskWire.instructTo`): its member when one is bound (any
	 * holder but none: a terminal refuses them at the door,
	 * `#refuseUnreachable`), else the leader, who owns the task.
	 */
	wordsRecipient(
		task: Task,
		agents: readonly Agent[] = this.ports.host.agents(),
	): Addressee {
		return this.ports.members.holderOf(task, agents).kind === "none"
			? "leader"
			: "member";
	}

	/**
	 * The master's words waiting on task `id`, which has no member, to the
	 * leader, in order: each a leader turn of its own (`person.instructed`),
	 * not an event — the task is active until that turn is over. They stay on
	 * the task until then (`LeaderTurns.#turnOver`), so what cuts the turn off (DevHub
	 * gone, its orchestrator gone, a turn that failed) leaves them to be
	 * given again. No leader to take them: said on the task at once (`words`:
	 * only the person can start one).
	 */
	giveWords(id: TaskId): void {
		const task = this.ports.store.requireTask(id);
		for (const one of this.wordsWaiting(task)) {
			if (one.from !== "person") continue;
			const took = this.ports.events.turn({
				type: "person.instructed",
				task: { id, title: task.title },
				text: one.text,
				at: one.at,
				...(one.pictures === undefined ? {} : { pictures: one.pictures }),
			});
			if (!took) {
				this.ports.acts.actFailed(id, "words", NOBODY_TAKES_WORDS);
				return;
			}
		}
		this.ports.acts.actWorked(id, "words");
	}

	/**
	 * Whether a pass gives the leader the master's words waiting on task
	 * `task` (`giveWords`): it has no member to take them, and a turn that
	 * failed on them waits for its next try. Not before the open agents'
	 * sessions are read: who holds the task is not known then.
	 */
	wordsDueToLeader(task: Task, agents: readonly Agent[]): boolean {
		return (
			this.wordsWaiting(task).some((one) => one.from === "person") &&
			this.ports.host.sessionsRead() &&
			!this.ports.endings().ending(task) &&
			this.wordsRecipient(task, agents) === "leader" &&
			this.ports.acts.actDue(task, "words") &&
			this.ports.acts.actDue(task, "leader_turn")
		);
	}

	/**
	 * Task `task`'s words no leader turn carries, oldest first: what waits
	 * for whoever receives them. Those a turn carries are consumed when it is
	 * over (`LeaderTurns.#turnOver`), as an answer is (`Answers.answersDue`): a member bound
	 * meanwhile is not told them again.
	 */
	wordsWaiting(task: Pick<Task, "id" | "instruction">): readonly TaskWords[] {
		return (task.instruction ?? []).filter(
			(one) =>
				one.from !== "person" ||
				!this.ports.forks.carrying((event) => saysWords(event, task.id, one)),
		);
	}

	/**
	 * The leader's words to Agent `agentId`: where a task holds it, they are
	 * that task's instruction, the one way for every word to its member; a
	 * terminal a task holds is refused by the same door (`instructMember`).
	 * Undefined: no task holds it, and nothing is said. An Agent beside the
	 * member (a reviewer, a second one) is held by none.
	 */
	instructAgent(
		agentId: AgentId,
		text: string,
	): { readonly task: TaskId; readonly reach: TaskHolder["kind"] } | undefined {
		const held = this.ports.members.taskHeldBy(agentId);
		return held === undefined
			? undefined
			: { task: held.task, reach: this.instructMember(held.task, text) };
	}

	/** Whether agent `agentId` is open task `id`'s member now, one words reach. */
	holds(id: TaskId, agentId: AgentId): boolean {
		const held = this.ports.members.taskHeldBy(agentId);
		return held?.task === id && held.as === "member";
	}

	/**
	 * The leader's words for task `id`'s member (`agent send` to it): the
	 * task's `instruction`, sent by the loop, even while it works. Returns
	 * who holds the task (`Members.holderOf`), as it is: the words are
	 * kept on the task whatever it is, and wait while it is not live.
	 */
	instructMember(id: TaskId, text: string): TaskHolder["kind"] {
		this.#refuseUnreachable(id, {
			kind: "words",
			what: "メンバーへの言葉",
			by: "leader",
		});
		this.words(id, "leader", text);
		const task = this.ports.store.task(id);
		const holder =
			task === undefined
				? "none"
				: this.ports.members.holderOf(task, this.ports.host.agents()).kind;
		this.ports.observe();
		return holder;
	}

	words(
		id: TaskId,
		from: WordsFrom,
		text: string,
		pictures: readonly string[] = [],
	): void {
		this.ports.store.giveWords(id, {
			from,
			text,
			at: this.ports.now(),
			...(pictures.length === 0 ? {} : { pictures }),
		});
	}

	/**
	 * The person's pictures kept in `subject`'s folder (`ports.keepPictures`):
	 * their copies' paths, the one record of them. None given: none kept.
	 */
	keepPictures(
		subject: PictureSubject,
		prefix: string,
		pictures: readonly PictureUpload[],
	): readonly string[] {
		if (pictures.length === 0) return [];
		return this.ports.host.keepPictures(subject, prefix, pictures);
	}

	/** What DevHub could not do to a member's turn (`Conditions`): raised where it failed (`#interruptFor`). */
	readonly kinds: KindReadings<"interrupt_failed"> = {
		interrupt_failed: {
			sessions: true,
			// Still in the turn that could not be interrupted.
			reads: (condition, agents) => {
				const agent = agentOf(condition, agents);
				return (
					agent !== undefined &&
					this.#interrupted.get(agent.id) === -Infinity &&
					turnAtWork(agent)
				);
			},
		},
	};

	/**
	 * A turn interrupted for the person's instruction is over once its
	 * member is not at work: the next instruction interrupts again.
	 */
	interruptsOver(agents: readonly Agent[]): void {
		for (const id of [...this.#interrupted.keys()]) {
			const agent = agents.find((one) => one.id === id);
			if (agent === undefined || !turnAtWork(agent))
				this.#interrupted.delete(id);
		}
	}

	/**
	 * A start that came up and was never seen at work, with no agent
	 * of the task there: a failed start, said to the leader as one
	 * (`start_failed`), as a refused one is. One whose agent came up
	 * and is bound is a member at rest: the loop's to nag.
	 */
	startLapsed(id: TaskId, label: string, waited: number): void {
		const task = this.ports.store.task(id);
		if (
			task !== undefined &&
			agentsTaken(
				task,
				this.ports.store.tasks(),
				this.ports.host.agents(),
			).some((one) => !beingClosed(one))
		)
			return;
		// What its resume carried never reached a working member: the
		// member's rung it recorded is taken off, told again later.
		const since = this.ports.now() - waited;
		this.ports.ledger().notReached(id, since);
		this.ports
			.ledger()
			.startFailed(
				id,
				label,
				bothRead(
					`起動しましたが、${String(Math.round(waited / 1000))} 秒たってもエージェントが動く様子がなかったので手放しました`,
				),
			);
	}
}

/** Whether leader-turn event `event` carries `words`, given to task `id`. */
export function saysWords(
	event: OrchestratorEvent,
	id: TaskId,
	words: TaskWords,
): boolean {
	return (
		event.type === "person.instructed" &&
		event.task.id === id &&
		event.at === words.at &&
		event.text === words.text
	);
}

/**
 * A turn at work the person's instruction interrupts (`interruptFor`):
 * `working` and at work (`agentWorks`: not a maintenance turn, not waiting
 * on the person, not stopping). Words merely in flight (`sending` at the
 * prompt) are not a turn to interrupt yet.
 */
function turnAtWork(agent: Agent): boolean {
	return agent.status === "working" && agentWorks(agent);
}

/** Why `what` for task `id` is refused: its agent `terminal` is a terminal. */
export function unreachableRefusal(
	id: TaskId,
	terminal: { readonly name: string },
	what: UntoldWords,
): string {
	const task = taskMark(id);
	return what.by === "person"
		? `${task} の${what.what}は届けられません: このタスクの agent (${terminal.name}) はターミナル (TUI) で動いています。伝えることは、そのターミナルに直接入力してください (タスクの指示にはなりません)。DevHub に任せるなら GUI のあるプロファイルで起動し直してください (agent new、task bind)。何も変えていません。`
		: `${task} の${what.what}は届けられません: このタスクは人がターミナル (TUI) で進めています。リーダーからは何も送らず、人が GUI で起動し直すのを待ってください。何も変えていません。`;
}

/**
 * The person's pictures, each placed in their words by its file name
 * (`docs/orchestrator.md`, "Pictures with the person's words"): refused
 * before anything is kept when one is not, or two share a name.
 */
export function checkPlacedPictures(
	words: string,
	pictures: readonly PictureUpload[],
): void {
	if (pictures.length === 0) return;
	const names = pictures.map((one) => one.name);
	const shared = sharedNames(names);
	if (shared.length > 0)
		throw new PictureError(sharedPictureNamesRefusal(shared));
	const unplaced = unreferencedAttachments(words, names);
	if (unplaced.length > 0)
		throw new PictureError(unplacedPicturesRefusal(unplaced));
}

/** `words` with each picture's reference pointed at its kept copy (`kept`, in order). */
export function placedPictures(
	words: string,
	pictures: readonly PictureUpload[],
	kept: readonly string[],
): string {
	return pointReferences(
		words,
		pictures.flatMap((one, at) =>
			kept[at] === undefined ? [] : [{ name: one.name, path: kept[at] }],
		),
	);
}
