/**
 * DevHub forks the orchestrator's session itself for each delivery
 * (`[orchestrator] fork_deliveries`, `docs/orchestrator.md`, "Forked
 * deliveries").
 *
 * The router rule asked the orchestrator to hand each delivery to a
 * background fork subagent (the Agent tool's `subagent_type: "fork"`) and
 * return. That costs a router turn just to decide to fork, the subagent's
 * completion notice wakes the router a second time, and it queues behind
 * whatever the router is doing. Claude Code offers no host-side way to start
 * a subagent without a model turn (no control request runs the Agent tool;
 * `fork_conversation` is a Remote Control session's, and refuses a local
 * one), so DevHub forks at the process level instead: a GUI agent started
 * with `--resume <the orchestrator's session> --fork-session` on the
 * orchestrator's own profile, model, folder and charter — the same tools,
 * the same system prompt and the same conversation, so its first request
 * reads the router's prompt cache — whose first message is the delivery.
 *
 * - **One fork per delivery message**, not per line: a batch's lines are one
 *   forked turn, since every fork pays a read of the whole context.
 * - **At most `FORK_CAP` at once**, and **one at a time per subject**: a
 *   delivery about a task a running fork is on waits for it (a triage, which
 *   is about every task, waits for all and holds the rest behind it);
 *   different tasks go in parallel.
 * - **The fork's summary goes back to the router**, batched: kept pending
 *   (and handed to every later fork, so none is missed), and told to the
 *   router as one cheap message once `SUMMARY_BATCH` gather, a summary asks
 *   for the router (`ルーターへ:`), the router is about to be told something
 *   else, or the router is seen in a turn of its own (the person talking to
 *   it: they go right after) — never on a clock, so a quiet router costs
 *   nothing and its context grows only by summaries.
 * - **Anything that cannot be forked goes to the router as before**: the
 *   setting off, a Codex orchestrator, no session yet, its file missing, a
 *   launch that failed, a fork that broke before it summarised.
 *
 * This module is the policy and the words; the controller starts, reads and
 * closes the fork agents (`ForkPorts`).
 */

import type { TranscriptEntry } from "../../model/conversation.js";
import { subjectOf, type OrchestratorEvent } from "./events.js";

/** The most forks running at once; the rest wait, in order. */
export const FORK_CAP = 3;
/** Summaries gathered before the router is told them. */
export const SUMMARY_BATCH = 8;
/** The most of a fork's last message kept as its summary. */
export const SUMMARY_MAX_CHARS = 600;
/** A summary line that needs the router itself starts so. */
export const ROUTER_FLAG = "ルーターへ:";

/**
 * The arguments that fork `session` rather than resume it: a new session id
 * (`--fork-session`), the original's conversation. `--fork-session` comes
 * last, so nothing reading the argv takes the fork for a launch that resumed
 * the original (`resumedSession`).
 */
export function forkArgs(session: string): readonly string[] {
	if (session.trim() === "" || session.startsWith("-"))
		throw new Error(`${JSON.stringify(session)} is not a session to fork`);
	return ["--resume", session, "--fork-session"];
}

/** Whether `args` fork a session (and so never resume the original in place). */
export function forksSession(args: readonly string[]): boolean {
	const at = args.lastIndexOf("--resume");
	return at >= 0 && args.slice(at + 2).includes("--fork-session");
}

/** The most of a fork's activity a row shows. */
const ACTIVITY_MAX_CHARS = 80;

/**
 * What a fork is doing, off its transcript: the call of its own it is
 * running (a subagent's are its own business), else the last line it wrote.
 */
export function forkActivity(
	entries: readonly TranscriptEntry[],
): string | undefined {
	for (let at = entries.length - 1; at >= 0; at--) {
		const entry = entries[at]!;
		if ("parent" in entry && entry.parent !== null) continue;
		if (entry.kind === "tool")
			return entry.status === "running" ? cut(entry.title) : undefined;
		if (entry.kind === "assistant") {
			const line = entry.blocks
				.flatMap((block) => (block.kind === "text" ? [block.markdown] : []))
				.join("\n")
				.split("\n")
				.map((one) => one.trim())
				.findLast((one) => one.length > 0);
			if (line !== undefined) return cut(line);
		}
		if (entry.kind === "user") return undefined;
	}
	return undefined;
}

function cut(text: string): string {
	return text.length > ACTIVITY_MAX_CHARS
		? `${text.slice(0, ACTIVITY_MAX_CHARS - 1)}…`
		: text;
}

/** One delivery, as the router would have been sent it. */
export interface ForkDelivery {
	/** The message(s) the router would have been sent, in order. */
	readonly texts: readonly string[];
	readonly events: readonly OrchestratorEvent[];
}

/** What a fork is called in the Sidebar, and in its summary line. */
export function forkSubject(events: readonly OrchestratorEvent[]): {
	readonly key: string;
	readonly label: string;
} {
	const [only] = events;
	if (events.length === 1 && only !== undefined) {
		switch (only.type) {
			case "escalation_answered":
				return {
					key: `esc=${String(only.escalationId)}`,
					label: `esc=${String(only.escalationId)} の対応`,
				};
			case "task.human_direct":
				return only.task === undefined
					? {
							key: `agent=${shortAgent(only.agent.id)}`,
							label: `agent=${shortAgent(only.agent.id)} への直接の指示の対応`,
						}
					: {
							key: `task=${String(only.task.id)}`,
							label: `task=${String(only.task.id)} への直接の指示の対応`,
						};
			case "request":
				return {
					key: `task=${String(only.task.id)}`,
					label: `task=${String(only.task.id)} の依頼の対応`,
				};
			case "agent_managed":
				return {
					key: `agent=${shortAgent(only.agent.id)}`,
					label: `agent=${shortAgent(only.agent.id)} の引き取り`,
				};
			case "agent_unmanaged":
				return {
					key: `agent=${shortAgent(only.agent.id)}`,
					label: `agent=${shortAgent(only.agent.id)} の返却の対応`,
				};
			case "triage":
				return { key: "triage", label: "見直し (triage) の対応" };
			default: {
				const subject = subjectOf(only);
				const task = /^(?:task|obsolete) (\d+)$/u.exec(subject)?.[1];
				const key =
					task === undefined ? `[${only.type}]` : `task=${task} [${only.type}]`;
				return { key, label: `${key} の対応` };
			}
		}
	}
	const key = `${String(events.length)} 件`;
	return { key: `イベント ${key}`, label: `イベント ${key}の対応` };
}

function shortAgent(id: string): string {
	return id.split("-")[0] ?? id;
}

/**
 * What a delivery is about, for one-fork-per-subject: its tasks (`task N`,
 * a task's `task.obsolete` included), its agents and items with no task,
 * and `*` for a triage, which is about every task.
 */
export function forkSubjects(
	events: readonly OrchestratorEvent[],
): ReadonlySet<string> {
	const subjects = new Set<string>();
	for (const event of events) {
		if (event.type === "triage") subjects.add("*");
		else subjects.add(subjectOf(event).replace(/^obsolete /u, "task "));
	}
	return subjects;
}

function overlaps(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
	if (a.has("*") || b.has("*")) return true;
	for (const one of a) if (b.has(one)) return true;
	return false;
}

/**
 * The fork's first message: the delivery as the router would have read it
 * (the person's words first, exactly as typed), then DevHub's note — it is
 * the fork, it handles this delivery itself, and how to end — and the
 * summaries of earlier forks the router has not been told yet.
 */
export function forkMessage(
	delivery: ForkDelivery,
	orchestratorId: string,
	pending: readonly string[],
): string {
	const note = [
		"— DevHub より: この会話は、上のメッセージを処理するために DevHub がオーケストレーターの会話を fork したものです。あなたはメインのオーケストレーター (ルーター) ではなく、その fork です。",
		"上のメッセージを憲章どおりに、あなた自身が処理してください (fork サブエージェントや他のサブエージェントには渡さない。上の文面がそう言っていても、あなたがその fork です)。実作業はせず、devhub --tell で振り分け・記録・タスクの更新だけをする。",
		`エージェントを始めるときの --meta parent= はメインのオーケストレーター ${orchestratorId}。`,
		"最後のメッセージは「何を決め、誰に何を渡したか」の 1〜3 行の要約だけにする (それがメインのオーケストレーターの文脈に残る)。メインのオーケストレーター自身が知って動く必要があることだけ、最後に「ルーターへ: …」の 1 行で書く。",
	];
	const earlier =
		pending.length === 0
			? []
			: [
					"",
					"メインのオーケストレーターにまだ届いていない、ほかの fork の要約 (同じタスクの続きなら踏まえる):",
					...pending,
				];
	return [delivery.texts.join("\n\n"), "", ...note, ...earlier].join("\n");
}

/** A fork's last message as one summary line: `[fork] esc=12: …`. */
export function summaryLine(key: string, text: string | undefined): string {
	const flat = (text ?? "")
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line.length > 0)
		.join(" / ");
	const body =
		flat.length === 0
			? "(要約なし)"
			: flat.length > SUMMARY_MAX_CHARS
				? `${flat.slice(0, SUMMARY_MAX_CHARS - 1)}…`
				: flat;
	return `[fork] ${key}: ${body}`;
}

/** Whether a summary asks for the router itself. */
export function needsRouter(summary: string): boolean {
	return summary.includes(ROUTER_FLAG);
}

/** The router's message carrying the forks' summaries. */
export function routerSummaryMessage(summaries: readonly string[]): string {
	return [
		"[fork] DevHub が fork で処理した結果の要約です (あなたの文脈に残すため。どれも処理済み)。各行をもう一度処理したり、fork やサブエージェントを起こしたりしないでください。「ルーターへ:」の付いた行があればそれだけに対応し、なければ「了解」とだけ返してください。",
		...summaries,
	].join("\n");
}

export interface ForkPorts {
	/** `[orchestrator] fork_deliveries`. */
	readonly enabled: () => boolean;
	/**
	 * Why the orchestrator `agentId` cannot be forked at all, read at once
	 * (a Codex orchestrator, one on another machine); undefined: it may be,
	 * and `start` finds out the rest.
	 */
	readonly problem: (agentId: string) => string | undefined;
	/** Whether the router is in a turn: a fork starts from a settled conversation. */
	readonly busy: (agentId: string) => boolean;
	/**
	 * Start a fork of orchestrator `orchestratorId`'s session, labelled
	 * `label`, with `text` as its first message: the fork agent's id. Refused
	 * (no session yet, its file gone, the launch failed): the delivery goes
	 * to the router instead.
	 */
	readonly start: (request: {
		readonly orchestratorId: string;
		readonly label: string;
		readonly text: string;
	}) => Promise<string>;
	/** The fork's last message, once its turn ended; refused: it failed. */
	readonly finished: (forkId: string) => Promise<string | undefined>;
	/** Close the fork's row (its turn is over and its summary taken). */
	readonly close: (forkId: string) => void;
	/**
	 * What the fork is doing now, in a few words — the tool it is running,
	 * or the last line it wrote. Absent: not said.
	 */
	readonly activity?: (forkId: string) => Promise<string | undefined>;
	/** Queue `text` for the router itself, as today's delivery does. */
	readonly deliver: (agentId: string, text: string) => void;
	readonly now?: () => number;
	readonly log?: (line: string) => void;
	readonly setTimer?: (ms: number, run: () => void) => { cancel(): void };
	readonly changed?: () => void;
}

/** A fork's agent as a projection shows it. */
export interface ForkAgentNow {
	readonly id: string;
	readonly status: string;
}

/** How long a fork that broke holds its delivery for the person before the router gets it. */
export const FAILED_HOLD_MS = 5 * 60_000;
/** How many finished forks the screen keeps showing. */
export const RECENT_FORKS = 10;
/** The most often a running fork's activity is read. */
export const ACTIVITY_EVERY_MS = 2_000;

interface Waiting {
	/** The screen's handle for it: `fork-N`, in the order deliveries came. */
	readonly key: string;
	readonly delivery: ForkDelivery;
	readonly orchestratorId: string;
	readonly subjects: ReadonlySet<string>;
	/** What its summary line names: `esc=12`. */
	readonly subject: string;
	readonly label: string;
	/** When DevHub took the delivery. */
	readonly queuedAt: number;
}

interface Running extends Waiting {
	/** Its agent's id, once started. */
	id: string | undefined;
	readonly startedAt: number;
	/** Seen at work: an idle after this is its turn over. */
	worked: boolean;
	/** Its summary is being read. */
	reading: boolean;
	activity: string | undefined;
	activityAt: number | undefined;
}

interface Ended extends Waiting {
	readonly id: string | undefined;
	readonly startedAt: number;
	readonly endedAt: number;
	readonly outcome:
		| { readonly kind: "done"; readonly summary: string }
		| {
				readonly kind: "failed";
				readonly reason: string;
				/** The router has the delivery (it went at once, by the person, or after the hold). */
				routed: boolean;
				hold: { cancel(): void } | undefined;
		  };
}

/** One fork as the Orchestrator screen and `forks()` show it. */
export interface ForkView {
	readonly key: string;
	/** Its agent, while it has one (its pane is the transcript). */
	readonly agentId?: string;
	readonly label: string;
	readonly state: "queued" | "starting" | "working" | "done" | "failed";
	/** The tasks it is about. */
	readonly tasks: readonly number[];
	readonly queuedAt: number;
	readonly startedAt?: number;
	readonly endedAt?: number;
	/** Working: the tool it runs or its last line. */
	readonly activity?: string;
	/** Done: its summary, as the router gets it. */
	readonly summary?: string;
	/** Failed: why. */
	readonly failure?: string;
	/** Failed: whether the router has its delivery now. */
	readonly routed?: boolean;
}

function tasksOf(subjects: ReadonlySet<string>): readonly number[] {
	return [...subjects].flatMap((one) => {
		const task = /^task (\d+)$/u.exec(one)?.[1];
		return task === undefined ? [] : [Number(task)];
	});
}

export class ForkPool {
	readonly #queue: Waiting[] = [];
	readonly #running: Running[] = [];
	/** The forks that ended, newest last, at most `RECENT_FORKS` (a failed one held stays). */
	readonly #ended: Ended[] = [];
	/** Summaries the router has not been told yet, oldest first. */
	#pending: string[] = [];
	/** The router the pending summaries are for. */
	#pendingFor: string | undefined;
	#seq = 0;

	constructor(private readonly ports: ForkPorts) {}

	#now(): number {
		return (this.ports.now ?? Date.now)();
	}

	/** Whether `agentId` is one of the forks (starting ones included once known). */
	isFork(agentId: string): boolean {
		return this.#running.some((one) => one.id === agentId);
	}

	/** The summaries the router has not been told. */
	get pending(): readonly string[] {
		return this.#pending;
	}

	/** Every fork in the order its delivery came: waiting, running and ended. */
	list(): readonly ForkView[] {
		const views: { readonly seq: number; readonly view: ForkView }[] = [
			...this.#ended.map((one) => ({
				seq: seqOf(one.key),
				view: endedView(one),
			})),
			...this.#running.map((one) => ({
				seq: seqOf(one.key),
				view: {
					...baseView(one),
					...(one.id === undefined ? {} : { agentId: one.id }),
					state:
						one.id === undefined ? ("starting" as const) : ("working" as const),
					startedAt: one.startedAt,
					...(one.activity === undefined ? {} : { activity: one.activity }),
				},
			})),
			...this.#queue.map((one) => ({
				seq: seqOf(one.key),
				view: { ...baseView(one), state: "queued" as const },
			})),
		];
		return views.sort((a, b) => a.seq - b.seq).map((one) => one.view);
	}

	/**
	 * Take `delivery` for a fork of `orchestratorId`: true, it is a fork's
	 * now (started, or waiting for a free slot or its subject); false, it
	 * goes to the router as before — and the router is told the pending
	 * summaries first, so it reads them before what it is sent.
	 */
	offer(orchestratorId: string, delivery: ForkDelivery): boolean {
		const why = this.#cannot(orchestratorId, delivery);
		if (why !== undefined) {
			this.ports.log?.(`[devhub] orchestrator delivery not forked: ${why}`);
			this.flushSummaries(orchestratorId);
			return false;
		}
		const { key, label } = forkSubject(delivery.events);
		this.#seq += 1;
		this.#queue.push({
			key: `fork-${String(this.#seq)}`,
			delivery,
			orchestratorId,
			subjects: forkSubjects(delivery.events),
			subject: key,
			label,
			queuedAt: this.#now(),
		});
		this.pump();
		this.ports.changed?.();
		return true;
	}

	#cannot(orchestratorId: string, delivery: ForkDelivery): string | undefined {
		if (!this.ports.enabled()) return "[orchestrator] fork_deliveries is off";
		// The router's own start: there is no conversation to fork yet.
		if (delivery.events.some((event) => event.type === "init"))
			return "init goes to the orchestrator itself";
		if (delivery.texts.length === 0) return "nothing to deliver";
		return this.ports.problem(orchestratorId);
	}

	/**
	 * Start what may start now: up to `FORK_CAP`, oldest first, each whose
	 * subjects no running fork (nor an older waiting delivery) is on, while
	 * the router is not in a turn.
	 */
	pump(): void {
		const blocked: ReadonlySet<string>[] = this.#running.map(
			(one) => one.subjects,
		);
		for (let at = 0; at < this.#queue.length; ) {
			if (this.#running.length >= FORK_CAP) return;
			const next = this.#queue[at]!;
			if (
				blocked.some((subjects) => overlaps(subjects, next.subjects)) ||
				this.ports.busy(next.orchestratorId)
			) {
				// Held: nothing after it about the same subject may pass it.
				blocked.push(next.subjects);
				at += 1;
				continue;
			}
			this.#queue.splice(at, 1);
			blocked.push(next.subjects);
			this.#start(next);
		}
	}

	#start(waiting: Waiting): void {
		const running: Running = {
			...waiting,
			id: undefined,
			startedAt: this.#now(),
			worked: false,
			reading: false,
			activity: undefined,
			activityAt: undefined,
		};
		this.#running.push(running);
		const text = forkMessage(
			waiting.delivery,
			waiting.orchestratorId,
			this.#pending,
		);
		this.ports
			.start({
				orchestratorId: waiting.orchestratorId,
				label: waiting.label,
				text,
			})
			.then(
				(id) => {
					running.id = id;
					this.ports.log?.(
						`[devhub] orchestrator fork ${id} started: ${waiting.label}`,
					);
					this.ports.changed?.();
				},
				(failure: unknown) => {
					// Nothing ran: the router has it at once, as before forks.
					this.#fail(running, `it could not start: ${words(failure)}`, true);
				},
			);
	}

	/**
	 * The forks' agents as they stand: one seen at work and now idle has
	 * ended its turn (its summary is read, its row closed); one gone, or in
	 * error, before that has failed (its delivery is held for the person,
	 * then goes to the router).
	 */
	observe(agents: readonly ForkAgentNow[]): void {
		const byId = new Map(agents.map((agent) => [agent.id, agent]));
		// The router in a turn of its own (the person talking to it): the
		// summaries go now, so it reads them right after — piggybacked on a
		// turn it takes anyway, not on a clock.
		const router =
			this.#pendingFor === undefined ? undefined : byId.get(this.#pendingFor);
		if (router?.status === "working" && this.#pending.length > 0)
			this.flushSummaries(this.#pendingFor!);
		for (const running of [...this.#running]) {
			if (running.id === undefined || running.reading) continue;
			const agent = byId.get(running.id);
			if (agent === undefined) {
				this.#fail(running, "its agent went before it summarised", false);
				continue;
			}
			if (agent.status === "error") {
				this.#fail(running, "its agent failed", false);
				continue;
			}
			if (
				agent.status === "working" ||
				agent.status === "background" ||
				agent.status === "waiting"
			) {
				running.worked = true;
				this.#readActivity(running);
				continue;
			}
			if (agent.status === "idle" && running.worked) this.#finish(running);
		}
		this.pump();
	}

	/** What a working fork is doing, read at most every `ACTIVITY_EVERY_MS`. */
	#readActivity(running: Running): void {
		const read = this.ports.activity;
		const id = running.id;
		if (read === undefined || id === undefined) return;
		const now = this.#now();
		if (
			running.activityAt !== undefined &&
			now - running.activityAt < ACTIVITY_EVERY_MS
		)
			return;
		running.activityAt = now;
		read(id).then(
			(activity) => {
				if (activity === running.activity) return;
				running.activity = activity;
				this.ports.changed?.();
			},
			() => undefined,
		);
	}

	#finish(running: Running): void {
		const id = running.id!;
		running.reading = true;
		this.ports.finished(id).then(
			(text) => {
				this.#drop(running);
				this.ports.close(id);
				const line = summaryLine(running.subject, text);
				this.ports.log?.(`[devhub] orchestrator fork ${id} done: ${line}`);
				this.#remember({
					...running,
					endedAt: this.#now(),
					outcome: { kind: "done", summary: line },
				});
				this.#pending.push(line);
				this.#pendingFor = running.orchestratorId;
				if (needsRouter(line) || this.#pending.length >= SUMMARY_BATCH)
					this.flushSummaries(running.orchestratorId);
				this.pump();
				this.ports.changed?.();
			},
			(failure: unknown) => {
				this.#fail(
					running,
					`its summary could not be read: ${words(failure)}`,
					false,
				);
			},
		);
	}

	/**
	 * A fork that did not get to summarise. One that never started: the
	 * router has the delivery at once. One that ran: it is held, shown with
	 * why, for the person to hand to the router (`routeFailed`) — and goes
	 * there by itself after `FAILED_HOLD_MS`, so nothing waits on them.
	 */
	#fail(running: Running, reason: string, now: boolean): void {
		this.#drop(running);
		this.ports.log?.(
			`[devhub] orchestrator fork${running.id === undefined ? "" : ` ${running.id}`} (${running.label}) did not finish: ${reason}`,
		);
		const ended: Ended = {
			...running,
			endedAt: this.#now(),
			outcome: { kind: "failed", reason, routed: false, hold: undefined },
		};
		this.#remember(ended);
		if (now) this.#route(ended);
		else if (ended.outcome.kind === "failed")
			ended.outcome.hold = this.ports.setTimer?.(FAILED_HOLD_MS, () => {
				this.#route(ended);
			});
		this.pump();
		this.ports.changed?.();
	}

	/**
	 * The person's "deliver to the router instead" on a fork that failed:
	 * the router gets its delivery now. False: no such fork, or it went already.
	 */
	routeFailed(key: string): boolean {
		const ended = this.#ended.find((one) => one.key === key);
		if (ended === undefined || ended.outcome.kind !== "failed") return false;
		if (ended.outcome.routed) return false;
		this.#route(ended);
		return true;
	}

	#route(ended: Ended): void {
		const outcome = ended.outcome;
		if (outcome.kind !== "failed" || outcome.routed) return;
		outcome.hold?.cancel();
		outcome.hold = undefined;
		outcome.routed = true;
		this.ports.log?.(
			`[devhub] the orchestrator itself is sent what fork ${ended.key} (${ended.label}) did not finish`,
		);
		this.flushSummaries(ended.orchestratorId);
		for (const text of ended.delivery.texts)
			this.ports.deliver(ended.orchestratorId, text);
		this.ports.changed?.();
	}

	#remember(ended: Ended): void {
		this.#ended.push(ended);
		// The oldest go first; one failed and still held stays until it went.
		while (this.#ended.length > RECENT_FORKS) {
			const at = this.#ended.findIndex(
				(one) => one.outcome.kind === "done" || one.outcome.routed,
			);
			if (at < 0) break;
			this.#ended.splice(at, 1);
		}
	}

	#drop(running: Running): void {
		const at = this.#running.indexOf(running);
		if (at >= 0) this.#running.splice(at, 1);
	}

	/** Tell the router the summaries pending, as one message. */
	flushSummaries(orchestratorId: string): void {
		if (this.#pending.length === 0) return;
		const summaries = this.#pending;
		this.#pending = [];
		this.ports.deliver(orchestratorId, routerSummaryMessage(summaries));
		this.ports.changed?.();
	}

	/**
	 * The orchestrator went (released, or another assigned): what waits goes
	 * nowhere — the dispatcher holds the person's words for the next one —
	 * and running forks finish on their own.
	 */
	release(): void {
		this.#queue.splice(0);
	}

	dispose(): void {
		this.release();
		for (const one of this.#ended)
			if (one.outcome.kind === "failed") one.outcome.hold?.cancel();
	}
}

function seqOf(key: string): number {
	return Number(key.slice("fork-".length));
}

function baseView(one: Waiting): {
	readonly key: string;
	readonly label: string;
	readonly tasks: readonly number[];
	readonly queuedAt: number;
} {
	return {
		key: one.key,
		label: one.label,
		tasks: tasksOf(one.subjects),
		queuedAt: one.queuedAt,
	};
}

function endedView(one: Ended): ForkView {
	const outcome = one.outcome;
	return {
		...baseView(one),
		// A fork that broke may still have its row: its transcript says why.
		...(outcome.kind === "failed" && one.id !== undefined
			? { agentId: one.id }
			: {}),
		state: outcome.kind,
		startedAt: one.startedAt,
		endedAt: one.endedAt,
		...(outcome.kind === "done"
			? { summary: outcome.summary }
			: { failure: outcome.reason, routed: outcome.routed }),
	};
}

function words(failure: unknown): string {
	return failure instanceof Error ? failure.message : String(failure);
}
