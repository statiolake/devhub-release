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
 * - **One fork per delivery**, and in full a delivery is **one event**
 *   (`events.ts`, `#send`): each fork handles one thing and knows nothing
 *   else. Saving hands several lines to one fork, to pay its read of the
 *   router's context once.
 * - **At most `FORK_CAP` at once**, and **one at a time per subject**: a
 *   delivery about a task a running fork is on waits for it; different
 *   tasks go in parallel. The plan review is a subject of its own (`plan
 *   review`): it holds nothing else back — what it writes is guarded by the
 *   tasks' revisions (`--rev`), not by a lock. The queue is first come, first served,
 *   but **the person's words go ahead** of everything else waiting (their
 *   answers, their direct words, their requests, an agent handed over or
 *   taken back), still behind a fork on the same subject.
 * - **A delivery that went stale while it waited is dropped** before it
 *   starts (`stale`: its subject is no longer so), and logged.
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
import {
	isState,
	isHumanInput,
	subjectOf,
	type OrchestratorEvent,
} from "./events.js";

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

/**
 * A delivery's extra arguments: a fork resumes `session` as a new one
 * (`forkArgs`); a scratch session (no `session`) is a new conversation and
 * resumes nothing. `--effort` when `[orchestrator.delivery_models]` gave one
 * (the model goes as the agent's own `model`).
 */
export function deliveryArgs(
	session: string | undefined,
	effort: string | undefined,
): readonly string[] {
	return [
		...(effort === undefined ? [] : ["--effort", effort]),
		...(session === undefined ? [] : forkArgs(session)),
	];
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
			case "plan.review":
				return { key: "plan.review", label: "計画の見直し" };
			default: {
				const [subject] = forkSubjects([only]);
				const node = /^(task|gate) (\d+)$/u.exec(subject ?? "");
				const key =
					node === null
						? `[${only.type}]`
						: `${node[1]!}=${node[2]!} [${only.type}]`;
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
 * the gates a `gate.check` names as one subject, and the plan review
 * as its own (`plan review`): it holds nothing back.
 */
export function forkSubjects(
	events: readonly OrchestratorEvent[],
): ReadonlySet<string> {
	const subjects = new Set<string>();
	for (const event of events) {
		if (event.type === "gate.check") subjects.add("gate checks");
		else if (event.type === "plan.review") subjects.add("plan review");
		else if (event.type === "escalation.withdrawn")
			subjects.add(`task ${String(event.task.id)}`);
		else if (isState(event) && event.subject.kind === "plan") {
			// A plan node's change is about its task (or gate).
			const node = event.subject.node;
			subjects.add(
				`${node.startsWith("t") ? "task" : "gate"} ${node.slice(1)}`,
			);
		} else subjects.add(subjectOf(event).replace(/^obsolete /u, "task "));
	}
	return subjects;
}

function overlaps(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
	for (const one of a) if (b.has(one)) return true;
	return false;
}

/**
 * The standing block every handler's first message carries, short: look at
 * every open escalation (DevHub never closes one: withdraw what is moot,
 * apply what was just learned to the others), and a DevHub feature the
 * work needs goes to the person, never into DevHub itself.
 */
export const STANDING_BLOCK = [
	"— 毎回: 開いているエスカレーションを (自分のものに限らず) 確認する。前提がなくなったものは escalation withdraw、いま分かったことで決まる・変わるものがあれば対応する (DevHub は質問を自動では閉じない)。",
	"— DevHub に足りない機能が要るときは、タイトルが「DevHub への要望:」で始まるエスカレーションで人に伝える。DevHub 自体を変更しようとしない。",
].join("\n");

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
	return [
		delivery.texts.join("\n\n"),
		"",
		...note,
		STANDING_BLOCK,
		...earlier,
	].join("\n");
}

/**
 * A scratch session's first message (`delivery = "scratch"`): the delivery,
 * then DevHub's note — it is a fresh session with no transcript, its memory
 * is the decision log, it acts on whatever its delivery affects, never
 * answers the person's questions for them, and ends with its decisions.
 */
export function scratchMessage(
	delivery: ForkDelivery,
	orchestratorId: string,
): string {
	return [
		delivery.texts.join("\n\n"),
		"",
		"— DevHub より: これは上のメッセージを処理するために DevHub が新しく起動したオーケストレーターのセッション (scratch) です。メインのオーケストレーター (ルーター) の会話は引き継いでいません。あなたの記憶は決定ログです。",
		"1. **まず過去の決定を検索する**: devhub --tell decisions search <語> [--task T] [--kind escalation.*] を、関係するタスク・エスカレーション・Issue の語で、必要なだけ。今の状態は devhub --tell task show T / escalation show N / task plan で読む。",
		"2. 上のメッセージを憲章どおり、あなた自身が処理する (サブエージェントに渡さない)。担当の件だけでなく、分かったことから影響を受けるものにも手を打つ: ほかのタスクの更新や計画の組み直し、答えから決まるほかのタスクの次の一手、答えが分かって要らなくなったオーケストレーター自身の質問の取り下げ (escalation withdraw)。",
		"3. **人のエスカレーションに人の代わりに答えない**: はい/いいえは人だけが決める。ここでいう「答える」は、あなた自身の決定と行動、要らなくなった自分の質問を閉じることだけ。",
		"4. ほかのセッションが同時に同じタスクを扱っていても遠慮しない。計画の編集には --rev を付け、古ければ断られるので、読み直してやり直す。前提の変わったエスカレーションも DevHub が断る。",
		`5. エージェントを始めるときの --meta parent= はメインのオーケストレーター ${orchestratorId}。実作業はせず、devhub --tell で振り分け・記録・タスクの更新だけをする。`,
		STANDING_BLOCK,
		'6. 最後のメッセージは「何を決め、なぜそうしたか、誰に何を渡したか」の 1〜3 行の要約だけにする (DevHub がそのまま決定ログに残し、ルーターにも届ける)。ほかに残したい決定は devhub --tell decisions add [--task T] "<決定と理由>"。メインのオーケストレーター自身が知って動く必要があることだけ、最後に「ルーターへ: …」の 1 行で書く。',
	].join("\n");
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
	 * Whether a delivery that waited has gone stale before it starts (its
	 * subject is no longer so): it is dropped, and `dropped` is told. Absent:
	 * never.
	 */
	readonly stale?: (events: readonly OrchestratorEvent[]) => boolean;
	/**
	 * Whether a delivery about these subjects is held in the queue now: a
	 * task of it is 処理中 (an agent of it at work, `model/taskState.ts`).
	 * Deliveries about a task wait until its agents stop working, so 処理中
	 * and 確認中 never overlap. Nothing bypasses it, the person's words to
	 * the orchestrator included. Absent: never held.
	 */
	readonly holds?: (subjects: ReadonlySet<string>) => boolean;
	/** A waiting delivery was dropped as stale. */
	readonly dropped?: (events: readonly OrchestratorEvent[]) => void;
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
		/** A fresh session, not a fork of the router's (`delivery = "scratch"`). */
		readonly scratch?: boolean;
		/** `[orchestrator.delivery_models]`: the model, else the orchestrator's. */
		readonly model?: string;
		readonly effort?: string;
	}) => Promise<string>;
	/**
	 * `[orchestrator] delivery = "scratch"`: each delivery a fresh session
	 * (`scratchMessage`), with no one-at-a-time per subject. Absent: forks.
	 */
	readonly scratch?: () => boolean;
	/** The model a delivery of these events is handled on; undefined: the orchestrator's. */
	readonly modelFor?: (
		events: readonly OrchestratorEvent[],
	) => { readonly model: string; readonly effort?: string } | undefined;
	/** A fork (or scratch session) started: said in `orchestrator events`. */
	readonly started?: (view: ForkView) => void;
	/** A delivery's summary, once taken: kept in the decision log. */
	readonly summarized?: (
		events: readonly OrchestratorEvent[],
		summary: string,
		scratch: boolean,
		handler: {
			readonly key: string;
			readonly label: string;
			readonly agentId: string;
			readonly startedAt: number;
			readonly model?: string;
		},
	) => void;
	/**
	 * Whether summaries go to the router (`[orchestrator] review = "on"`:
	 * no — the reviewer is sent review items instead). Absent: they do.
	 */
	readonly routeSummaries?: () => boolean;
	/**
	 * The router has no session to fork from (`NoRouterSession` from
	 * `start`): DevHub has it make one — `init`, delivered to the router
	 * itself — and what waits is held, not failed, until the router's turn
	 * on it is over. Absent: such a delivery goes to the router (as any
	 * fork that could not start).
	 */
	readonly needsSession?: (orchestratorId: string) => void;
	/**
	 * What a delivery's subjects stand as now, as one string (`fingerprint`),
	 * taken when its fork starts and again when its turn ends: equal, and
	 * nothing the fork did — nor the person meanwhile — moved them.
	 */
	readonly fingerprint?: (events: readonly OrchestratorEvent[]) => string;
	/**
	 * The follow-up for a delivery whose state still holds when its fork's
	 * turn ended (`followUpMessage`); undefined: none (resolved, not a state,
	 * or off). Asked only when the fingerprint did not move.
	 */
	readonly followUp?: (
		events: readonly OrchestratorEvent[],
	) => string | undefined;
	/** Send `text` into fork `forkId`'s session: its next turn. */
	readonly send?: (forkId: string, text: string) => void;
	/** A follow-up went (`sent`), or its answer came (`answered`, its first line). */
	readonly followedUp?: (
		label: string,
		phase: "sent" | "answered",
		words: string,
	) => void;
	/** The person, or a command, dropped a delivery: logged as `dropped`, `person`. */
	readonly droppedByPerson?: (events: readonly OrchestratorEvent[]) => void;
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

/**
 * `start`'s refusal when the router has no session yet (a launch: the CLI
 * names its session only once it is sent something) or its session is gone:
 * there is nothing to fork. Not a failure of the delivery: it waits for
 * the router's `init` to make one.
 */
export class NoRouterSession extends Error {
	override readonly name = "NoRouterSession";
}

function isNoRouterSession(failure: unknown): boolean {
	return (
		failure instanceof NoRouterSession ||
		(failure instanceof Error && failure.name === "NoRouterSession")
	);
}

/** How many inits in a row DevHub asks for before it stops waiting on one. */
export const SESSION_INIT_TRIES = 2;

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
	/** The person's words (or act): ahead of the rest in the queue. */
	readonly person: boolean;
	/** A fresh session, not a fork (`delivery = "scratch"`). */
	readonly scratch: boolean;
	/** `[orchestrator.delivery_models]`'s choice; undefined: the orchestrator's. */
	readonly model?: { readonly model: string; readonly effort?: string };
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
	/** Its subjects as they stood when it started (`ForkPorts.fingerprint`). */
	fingerprint: string | undefined;
	/** The follow-up it was sent, once: what it said first. */
	followUp: { readonly first: string | undefined } | undefined;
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
				/** The person dropped it (取り消し): it went nowhere. */
				dropped?: boolean;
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
	/** Failed or waiting: the person dropped it (取り消し). */
	readonly dropped?: boolean;
	/** The person's own words: dropped only when they say so. */
	readonly person?: boolean;
	/** A fresh session, not a fork. */
	readonly scratch?: boolean;
	/** The model it runs on, when one was chosen for its kinds. */
	readonly model?: string;
}

function tasksOf(subjects: ReadonlySet<string>): readonly number[] {
	return [...subjects].flatMap((one) => {
		const task = /^task (\d+)$/u.exec(one)?.[1];
		return task === undefined ? [] : [Number(task)];
	});
}

export class ForkPool {
	readonly #queue: Waiting[] = [];
	/**
	 * Routers with no session to fork from: what waits for them is held
	 * until their turn on the init ends (`seenWorking`), with how many inits
	 * were asked in a row.
	 */
	readonly #sessionless = new Map<string, { seenWorking: boolean }>();
	/** Inits asked in a row per router, none of which made a session yet. */
	readonly #initTries = new Map<string, number>();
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

	/** Every fork in the order its delivery came: waiting, running, and failed ones not yet routed or dropped. */
	list(): readonly ForkView[] {
		const views: { readonly seq: number; readonly view: ForkView }[] = [
			// An ended fork leaves the list as a background task does: its
			// summary is the router's, its session stays to resume. A failed
			// one stays until it went to the router or was dropped — the person
			// may act on it.
			...this.#ended
				.filter((one) => one.outcome.kind === "failed" && !one.outcome.routed)
				.map((one) => ({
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
		const person = delivery.events.some(isHumanInput);
		const model = this.ports.modelFor?.(delivery.events);
		const waiting: Waiting = {
			scratch: this.ports.scratch?.() === true,
			...(model === undefined ? {} : { model }),
			key: `fork-${String(this.#seq)}`,
			delivery,
			orchestratorId,
			subjects: forkSubjects(delivery.events),
			subject: key,
			label,
			queuedAt: this.#now(),
			person,
		};
		// The person's words go ahead of what waits that is not theirs.
		const at = person ? this.#queue.findIndex((one) => !one.person) : -1;
		if (at < 0) this.#queue.push(waiting);
		else this.#queue.splice(at, 0, waiting);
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
			// A scratch session forks nothing and holds nothing back: it runs
			// beside any other, on the same subject too — a stale plan edit
			// is refused by its `--rev`, and it reads again.
			if (
				this.ports.holds?.(next.subjects) === true ||
				(!next.scratch &&
					(blocked.some((subjects) => overlaps(subjects, next.subjects)) ||
						this.#sessionless.has(next.orchestratorId) ||
						this.ports.busy(next.orchestratorId)))
			) {
				// Held: nothing after it about the same subject may pass it.
				blocked.push(next.subjects);
				at += 1;
				continue;
			}
			this.#queue.splice(at, 1);
			if (this.ports.stale?.(next.delivery.events) === true) {
				this.ports.log?.(
					`[devhub] orchestrator delivery dropped before its fork started: ${next.label} is no longer so`,
				);
				this.ports.dropped?.(next.delivery.events);
				this.ports.changed?.();
				continue;
			}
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
			fingerprint: this.ports.fingerprint?.(waiting.delivery.events),
			followUp: undefined,
		};
		this.#running.push(running);
		const text = waiting.scratch
			? scratchMessage(waiting.delivery, waiting.orchestratorId)
			: forkMessage(waiting.delivery, waiting.orchestratorId, this.#pending);
		this.ports
			.start({
				orchestratorId: waiting.orchestratorId,
				label: waiting.label,
				text,
				...(waiting.scratch ? { scratch: true } : {}),
				...(waiting.model === undefined
					? {}
					: {
							model: waiting.model.model,
							...(waiting.model.effort === undefined
								? {}
								: { effort: waiting.model.effort }),
						}),
			})
			.then(
				(id) => {
					running.id = id;
					this.ports.started?.({
						...baseView(running),
						agentId: id,
						state: "working",
					});
					// A session there: the next missing one starts counting again.
					this.#initTries.delete(waiting.orchestratorId);
					this.ports.log?.(
						`[devhub] orchestrator fork ${id} started: ${waiting.label}`,
					);
					this.ports.changed?.();
				},
				(failure: unknown) => {
					if (isNoRouterSession(failure) && this.#awaitSession(running)) return;
					// Nothing ran: the router has it at once, as before forks.
					this.#fail(running, `it could not start: ${words(failure)}`, true);
				},
			);
	}

	/**
	 * A fork refused for want of a router session: back to the head of the
	 * queue, held, and the router asked to make one (once per wait). False:
	 * inits were asked `SESSION_INIT_TRIES` times in a row and none made a
	 * session — it fails as any fork that could not start, and the router has
	 * it.
	 */
	#awaitSession(running: Running): boolean {
		this.#drop(running);
		const id = running.orchestratorId;
		if (!this.#sessionless.has(id)) {
			const tries = (this.#initTries.get(id) ?? 0) + 1;
			if (tries > SESSION_INIT_TRIES || this.ports.needsSession === undefined)
				return false;
			this.#initTries.set(id, tries);
			this.#sessionless.set(id, { seenWorking: false });
			this.ports.log?.(
				`[devhub] the orchestrator has no session to fork yet: init goes to it first, and ${running.label} waits for it`,
			);
			this.ports.needsSession(id);
		}
		this.#queue.unshift({
			key: running.key,
			delivery: running.delivery,
			orchestratorId: running.orchestratorId,
			subjects: running.subjects,
			subject: running.subject,
			label: running.label,
			queuedAt: running.queuedAt,
			person: running.person,
			scratch: running.scratch,
			...(running.model === undefined ? {} : { model: running.model }),
		});
		// Back in its place: the person's words first, then as they came.
		this.#queue.sort(
			(a, b) =>
				Number(b.person) - Number(a.person) || seqOf(a.key) - seqOf(b.key),
		);
		this.ports.changed?.();
		return true;
	}

	/**
	 * The person's 取り消し (or `orchestrator forks drop`): a delivery that
	 * waits, or one whose fork failed and is held, goes nowhere — logged as
	 * `dropped` (`person`). The person's own words only when `words` says so.
	 * What it dropped, or why not.
	 */
	dropWaiting(
		key: string,
		options: { readonly words?: boolean } = {},
	): "dropped" | "unknown" | "person" {
		const at = this.#queue.findIndex((one) => one.key === key);
		const ended = this.#ended.find(
			(one) =>
				one.key === key && one.outcome.kind === "failed" && !one.outcome.routed,
		);
		const target = at >= 0 ? this.#queue[at]! : ended;
		if (target === undefined) return "unknown";
		if (target.person && options.words !== true) return "person";
		if (at >= 0) this.#queue.splice(at, 1);
		if (ended !== undefined && ended.outcome.kind === "failed") {
			ended.outcome.hold?.cancel();
			ended.outcome.hold = undefined;
			ended.outcome.routed = true;
			ended.outcome.dropped = true;
		}
		this.ports.log?.(
			`[devhub] orchestrator delivery dropped by the person: ${target.label}`,
		);
		this.ports.droppedByPerson?.(target.delivery.events);
		this.ports.changed?.();
		this.pump();
		return "dropped";
	}

	/**
	 * The delivery fork agent `forkId` is handling, while it runs: its key
	 * (`fork-12`), its events, and whether it is in its follow-up.
	 */
	deliveryOf(forkId: string):
		| {
				readonly key: string;
				readonly events: readonly OrchestratorEvent[];
				readonly followUp: boolean;
		  }
		| undefined {
		const running = this.#running.find((one) => one.id === forkId);
		return running === undefined
			? undefined
			: {
					key: running.key,
					events: running.delivery.events,
					followUp: running.followUp !== undefined,
				};
	}

	/**
	 * The deliveries a handler is on now (`running`) and those waiting, in
	 * the order they start: what a task's 確認中 / 確認待ち N are read from.
	 */
	deliveries(): {
		readonly running: readonly (readonly OrchestratorEvent[])[];
		readonly waiting: readonly (readonly OrchestratorEvent[])[];
	} {
		return {
			running: this.#running.map((one) => one.delivery.events),
			waiting: this.#queue.map((one) => one.delivery.events),
		};
	}

	/** Whether a delivery about `subject` (`task 7`) waits or runs in a fork. */
	busyWith(subject: string): boolean {
		return [...this.#queue, ...this.#running].some((one) =>
			one.subjects.has(subject),
		);
	}

	/** Every waiting delivery that is not the person's own words: dropped. */
	dropAllWaiting(): readonly string[] {
		const keys = this.#queue.filter((one) => !one.person).map((one) => one.key);
		for (const key of keys) this.dropWaiting(key);
		return keys;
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
		// A router asked for its init: its turn on it over, the session is
		// made — what waited for it may start (tried again; refused again,
		// another init, up to `SESSION_INIT_TRIES`).
		for (const [id, waiting] of [...this.#sessionless]) {
			const status = byId.get(id)?.status;
			if (status === "working" || status === "background")
				waiting.seenWorking = true;
			else if (waiting.seenWorking && status === "idle")
				this.#sessionless.delete(id);
		}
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
				if (this.#followUp(running, text)) return;
				this.#drop(running);
				this.ports.close(id);
				if (running.followUp !== undefined)
					this.ports.followedUp?.(
						running.label,
						"answered",
						firstLine(text) ?? "(答えなし)",
					);
				const line = summaryLine(
					running.subject,
					running.followUp === undefined
						? text
						: [running.followUp.first ?? "", `追跡への答え: ${text ?? ""}`]
								.filter((one) => one.trim() !== "")
								.join("\n"),
				);
				this.ports.log?.(`[devhub] orchestrator fork ${id} done: ${line}`);
				this.#remember({
					...running,
					endedAt: this.#now(),
					outcome: { kind: "done", summary: line },
				});
				this.ports.summarized?.(
					running.delivery.events,
					line,
					running.scratch,
					{
						key: running.key,
						label: running.label,
						agentId: id,
						startedAt: running.startedAt,
						...(running.model === undefined
							? {}
							: { model: running.model.model }),
					},
				);
				if (this.ports.routeSummaries?.() === false) {
					this.pump();
					this.ports.changed?.();
					return;
				}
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
	 * Its turn ended with its state still holding, and nothing moved it —
	 * not the fork, not the person: one follow-up into the same session, its
	 * turn going on (it keeps its slot and its subjects). Once per delivery;
	 * true when it went.
	 */
	#followUp(running: Running, text: string | undefined): boolean {
		const send = this.ports.send;
		if (
			running.followUp !== undefined ||
			send === undefined ||
			this.ports.followUp === undefined ||
			running.fingerprint === undefined ||
			this.ports.fingerprint?.(running.delivery.events) !== running.fingerprint
		)
			return false;
		const message = this.ports.followUp(running.delivery.events);
		if (message === undefined) return false;
		running.followUp = { first: text };
		running.worked = false;
		running.reading = false;
		send(running.id!, message);
		this.ports.log?.(
			`[devhub] orchestrator fork ${running.id!} followed up: ${running.label} still holds`,
		);
		this.ports.followedUp?.(running.label, "sent", message);
		this.ports.changed?.();
		return true;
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

	/**
	 * The reviewer's `orchestrator forks stop`: a running fork (or scratch
	 * session) closed now, its delivery gone nowhere (what it did stands
	 * until reverted). Whether one was running.
	 */
	stop(key: string): boolean {
		const running = this.#running.find((one) => one.key === key);
		if (running === undefined) return false;
		this.#drop(running);
		if (running.id !== undefined) this.ports.close(running.id);
		this.#remember({
			...running,
			endedAt: this.#now(),
			outcome: {
				kind: "failed",
				reason: "stopped by the reviewer",
				routed: true,
				hold: undefined,
				dropped: true,
			},
		});
		this.ports.log?.(
			`[devhub] orchestrator fork ${key} stopped by the reviewer`,
		);
		this.pump();
		this.ports.changed?.();
		return true;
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
	readonly person?: true;
	readonly scratch?: true;
	readonly model?: string;
} {
	return {
		key: one.key,
		label: one.label,
		tasks: tasksOf(one.subjects),
		queuedAt: one.queuedAt,
		...(one.person ? { person: true } : {}),
		...(one.scratch ? { scratch: true } : {}),
		...(one.model === undefined ? {} : { model: one.model.model }),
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
			: {
					failure: outcome.reason,
					routed: outcome.routed,
					...(outcome.dropped === true ? { dropped: true } : {}),
				}),
	};
}

/** A message's first non-empty line. */
function firstLine(text: string | undefined): string | undefined {
	return (text ?? "")
		.split("\n")
		.map((one) => one.trim())
		.find((one) => one.length > 0);
}

/**
 * The follow-up into a fork whose state still holds after its turn: the
 * state still standing is wrong, and the fork says which cause it is —
 * its own mistake (fixed now), a DevHub bug (an escalation titled so, with
 * the evidence), a person's call (an escalation), or a wait that is
 * legitimate (put in the form that says so) — on its first line.
 */
export function followUpMessage(
	holding: readonly { readonly subject: string; readonly state: string }[],
): string {
	const what = holding
		.map((one) => `${one.subject} は ${one.state}`)
		.join("、");
	return [
		`— DevHub より (追跡、1 回だけ): ${what} のまま、あなたの処理が終わりました。この状態が続いているのは誤りです。原因を判断して対処してください:`,
		"(a) 自分の誤り (計画の誤り、手順の抜け、状況の読み違い) → 今すぐ直して (具体的なコマンドで)、何を変えたか書く",
		"(b) DevHub の不具合 (状態の計算が違う、コマンドが誤動作する、データが古い) → タイトルが「DevHub の不具合:」で始まるエスカレーションを根拠付きで上げる (DevHub の言う状態と実際、実行したコマンドとその出力)。推奨 (直るまでタスクはそのままにする、または回避策) と元に戻せるかを付ける",
		"(c) 人の判断・権限・外部の相手が要る → 推奨と元に戻せるかを付けたエスカレーション (escalation new)",
		"(d) 正当に待つもの → そのまま置かず、適切な形に直す: 誰かを待つならゲート (external: や lane-left:)、終わっているなら task done、それ以外は計画を組み直す。どれにしたか書く",
		"最初の一行は「(a)」「(b)」「(c)」「(d)」のどれに当たるかとその理由を一文で。最後はいつもどおり 1〜3 行の要約で終える。",
	].join("\n");
}

function words(failure: unknown): string {
	return failure instanceof Error ? failure.message : String(failure);
}

/** The tasks a delivery of these events is about (`forkSubjects`). */
export function eventTasks(
	events: readonly OrchestratorEvent[],
): readonly number[] {
	return tasksOf(forkSubjects(events));
}

/** The tasks a delivery's subjects name (`task N`). */
export function subjectTasks(subjects: ReadonlySet<string>): readonly number[] {
	return tasksOf(subjects);
}
