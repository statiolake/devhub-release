/**
 * DevHub forks the orchestrator's session itself for each delivery
 * (`[orchestrator] fork_deliveries`, `docs/orchestrator.md`, "Forked
 * turns").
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
 * - **One fork per delivery**, and a delivery is **one event** in every
 *   mode (`events.ts`, `#send`): each fork handles one thing and knows
 *   nothing else. No delivery gathers several lines.
 * - **At most `FORK_CAP` at once**, and **one at a time per subject**: a
 *   delivery about a task a running fork is on waits for it; different
 *   tasks go in parallel. The plan review is a subject of its own (`plan
 *   review`): it holds nothing else back — what it writes is guarded by the
 *   the current task state, not by a lock. The queue is first come, first served,
 *   but **the person's words go ahead** of everything else waiting (their
 *   answers, their direct words, their requests, an agent handed over),
 *   still behind a fork on the same subject.
 * - **Forks of one conversation start one first**: while a fork of the
 *   router's conversation (on the same purpose, so the same model) has not
 *   had its first response yet, the next fork of it waits. Forks started
 *   together would each write the same prompt cache again, at once; the
 *   first one's first response writes it (`cacheWrittenAt`, the prompt
 *   cache its CLI reports), and the rest then start together and read it. A first fork that ends —
 *   done, or failed, its failure said as any — lets the rest go too; a
 *   fresh session (a gate check) reads no cache of the router's and waits
 *   for none.
 * - **A delivery that went stale while it waited is dropped** before it
 *   starts (`stale`: its subject is no longer so, or a leader turn acted on
 *   it since it was queued), and logged.
 *   So is a failed one held for the person when its hold sends it to
 *   the router.
 * - **The fork's summary goes nowhere but the log and the forks' list**
 *   (`summaryLine`): the router is not told what its forks did. Its
 *   context grows only by the master's answers to escalations
 *   (`OrchestratorService.#tellAnswered`), so a quiet router costs nothing.
 * - **Its last words are read for the master first** (`readWords`,
 *   `leaderWords.ts`): words meant for the master — who reads none of a
 *   fork's — have the fork told once to raise them as an escalation, and
 *   it closes after its turn on that.
 * - **Anything that cannot be forked is carried by the router itself**, as
 *   a turn of the pool like a fork's (the setting off, a Codex
 *   orchestrator, no session yet, its file missing, a launch that failed,
 *   a fork that broke before it summarised): the same queue, one turn per
 *   subject, but no slot of the cap. Its turn is read off the router's
 *   conversation: written there (each send's receipt, `Taken`), and over
 *   once the router's facts reached the last receipt and it is neither at
 *   work nor still sending (`#watchRouter`). Words it never took, or a
 *   router silent on them for `SILENT_TURN_MS`, are a DevHub bug
 *   (`routerFailed`); a router that went ends it, logged — counted when
 *   it took the words, else said again as after a restart. The router's
 *   own `devhub.init` is such a turn too (`#cannot`), ahead of everything
 *   waiting: while one for a router waits or runs, a fork of that router
 *   waits for it (`#initTurn`), and goes once it is over (`#endRouter`).
 *
 * This module is the policy and the words; the controller starts, reads and
 * closes the fork agents (`ForkPorts`).
 */

import { injected } from "../../model/injectedTexts.js";
import { describeFailure } from "../../model/describeFailure.js";
import { deliveryContext, type SessionContext } from "./sessionContext.js";
import {
	reportsPromptCache,
	type InjectedOrigin,
	type TranscriptEntry,
} from "../../model/conversation.js";
import {
	codexForkArgs,
	forkedCodexThread,
} from "../agent/conversation/resume.js";
import {
	isState,
	isPersonInput,
	picturesOf,
	subjectOf,
	conditionsOf,
	type OrchestratorEvent,
	type RouterSend,
} from "./events.js";
import {
	sameCondition,
	type Condition,
	type RungTaker,
} from "../../model/standing.js";
import { SILENT_TURN_MS } from "../../model/memberState.js";
import { turnWordsAfter } from "../../model/turns.js";
import { accountAfter } from "../../model/devhubEscalation.js";
import {
	NOTE_NOT_TAKEN,
	oneLine,
	wordsNote,
	wordsUnreadOf,
	type UnreadWords,
	type WordsUnread,
	type WordsVerdict,
} from "./leaderWords.js";

/** The most forks running at once; the rest wait, in order. */
export const FORK_CAP = 3;
/** The most of a fork's last message kept as its summary. */
export const SUMMARY_MAX_CHARS = 600;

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
 * A fork's extra arguments: it continues the router's `session` as a new
 * one — Claude's `--resume <session> --fork-session`
 * (`forkArgs`), Codex's `fork <thread>` (`codexForkArgs`, `thread/fork` in
 * the handshake). `--effort` (Claude's) when the router's own launch has
 * one.
 */
export function deliveryArgs(
	session: string,
	effort: string | undefined,
	kind: "claude" | "codex" = "claude",
): readonly string[] {
	if (kind === "codex") return codexForkArgs(session);
	return [
		...(effort === undefined ? [] : ["--effort", effort]),
		...forkArgs(session),
	];
}

/** Whether `args` fork a session (and so never resume the original in place). */
export function forksSession(args: readonly string[]): boolean {
	if (forkedCodexThread(args) !== undefined) return true;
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
	/**
	 * How many of `texts`, from the first, are the person's own words
	 * (`carriesPersonWords`): written to the router as `person-words`, the
	 * rest — DevHub's events, a follow-up added later — as `event`. Absent: none.
	 */
	readonly words?: number;
}

/** What a fork is called in the Sidebar, and in its summary line. */
/** Whether a delivery is the router's init (`devhub.init`). */
function isInit(events: readonly OrchestratorEvent[]): boolean {
	return events.some((event) => event.type === "devhub.init");
}

export function forkSubject(events: readonly OrchestratorEvent[]): {
	readonly key: string;
	readonly label: string;
} {
	const [only] = events;
	if (events.length === 1 && only !== undefined) {
		switch (only.type) {
			case "person.answered":
				return {
					key: `!${String(only.escalationId)}`,
					label: `!${String(only.escalationId)} の対応`,
				};
			case "person.new_request":
				return {
					key: `%${String(only.task.id)}`,
					label: `%${String(only.task.id)} の依頼の対応`,
				};
			case "person.instructed":
				return {
					key: `%${String(only.task.id)}`,
					label: `%${String(only.task.id)} への指示の対応`,
				};
			case "person.manage_agent":
				return {
					key: `agent=${shortAgent(only.agent.id)}`,
					label: `agent=${shortAgent(only.agent.id)} の引き取り`,
				};
			case "timer.review_plan":
				return { key: "timer.review_plan", label: "計画の見直し" };
			default: {
				// About one task or gate: named by it; a check of several
				// gates, by its type alone.
				const subjects = [...forkSubjects([only])];
				const node =
					subjects.length === 1
						? /^(task|gate) (\d+)$/u.exec(subjects[0]!)
						: null;
				const key =
					node === null
						? `[${only.type}]`
						: `${node[1] === "task" ? "%" : "gate="}${node[2]!} [${only.type}]`;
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
 * What a delivery is about, for one-fork-per-subject: its tasks (`task N`),
 * its agents and items with no task, each gate a `gate.check` asks about
 * or one past its time (`gate N`), and the plan review as its own
 * (`plan review`): it holds nothing back.
 */
export function forkSubjects(
	events: readonly OrchestratorEvent[],
): ReadonlySet<string> {
	const subjects = new Set<string>();
	for (const event of events) {
		if (event.type === "gate.check")
			for (const one of event.conditions) subjects.add(one.subject);
		else if (event.type === "timer.review_plan") subjects.add("plan review");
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

/**
 * A delivery of one state line (`gate.check`, `agent.untasked` of an agent): its
 * type and subject — what a newer line of the same state replaces while it
 * waits. Anything else (the person's words, a notice): undefined.
 */
function stateKey(events: readonly OrchestratorEvent[]): string | undefined {
	const [only] = events;
	if (events.length !== 1 || only === undefined || !isState(only))
		return undefined;
	return `${only.type} ${subjectOf(only)}`;
}

function overlaps(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
	for (const one of a) if (b.has(one)) return true;
	return false;
}

/**
 * The fork's first message: the delivery as the router would have read it
 * (the person's words first, exactly as typed), then DevHub's note — it is
 * the fork, it handles this delivery itself, and how to end. Nothing of
 * the other forks: each reads the state as it is now (`task show`).
 */
export function forkMessage(
	delivery: ForkDelivery,
	orchestratorId: string,
): string {
	return [
		delivery.texts.join("\n\n"),
		"",
		injected("fork_note", { LEADER: orchestratorId }),
	].join("\n");
}

/** Whether a delivery goes to the gate checker, not a fork (`gate_checker`). */
export function isGateCheck(purpose: string | undefined): boolean {
	return purpose === "gate_checker";
}

/**
 * Whether a delivery is a short fresh session of its own (the gate
 * checker), not a fork of the router: it waits for no router session, and
 * its end tells the router nothing.
 */
export function isFreshSession(purpose: string | undefined): boolean {
	return isGateCheck(purpose);
}

/**
 * The gate checker's first message: the gates to check, and the one thing
 * it does — say whether each is met. No fork, no router context: a short
 * fresh session on a `gate_checker` profile (`orchestratorCharter.ts`, `gate`).
 */
export function gateCheckMessage(delivery: ForkDelivery): string {
	return [delivery.texts.join("\n\n"), "", injected("gate_check_note")].join(
		"\n",
	);
}

/**
 * A fork's last message as one summary line, `[リーダー] !12: …`: for the
 * log and the forks' list only — the router is not told it.
 */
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
	return `[リーダー] ${key}: ${body}`;
}

/**
 * Whom a message to the router is written for: DevHub's own account
 * (`event`: its events, and its summary of an answered escalation), or
 * the person's own words it carries (`ForkDelivery.words`, an answer's
 * words copied to it) — what the main leader's pane labels it by, never
 * by its words.
 */
export type RouterOrigin = Extract<InjectedOrigin, "event" | "person-words">;

/**
 * A message to the router with whom it is written for: the words and their
 * origin made in one place (statiolake/project-items#169).
 */
export interface RouterMessage {
	readonly text: string;
	readonly origin: RouterOrigin;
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
	/**
	 * A leader turn did not finish (it could not start, its agent failed or
	 * went, its summary could not be read): a DevHub bug, raised by the
	 * caller. `started`: it ran before it failed.
	 */
	readonly failed?: (failure: {
		readonly label: string;
		readonly reason: string;
		readonly events: readonly OrchestratorEvent[];
		readonly agentId?: string;
		readonly started: boolean;
		readonly startedAt: number;
	}) => void;
	/**
	 * How many leader turns may run at once now for a delivery of `events`
	 * (saving runs fewer, but not for what the master waits on). Absent:
	 * `FORK_CAP`.
	 */
	readonly cap?: (events: readonly OrchestratorEvent[]) => number;
	/**
	 * Whether a delivery is about a pinned task (`Task.pinned`): it starts
	 * past the cap, and counts toward it. Absent: none is.
	 */
	readonly pinned?: (events: readonly OrchestratorEvent[]) => boolean;
	/**
	 * Whether a delivery that waited has gone stale before it starts (its
	 * subject is no longer so, or another leader turn handled it after it was
	 * queued at `queuedAt`): it is dropped, and `dropped` is told. Absent:
	 * never.
	 */
	readonly stale?: (
		events: readonly OrchestratorEvent[],
		queuedAt: number,
	) => boolean;
	/**
	 * Whether a delivery waits for the mode to turn on: one off does not
	 * send (the plan review), queued before the mode went off. Absent:
	 * never.
	 */
	readonly offHeld?: (events: readonly OrchestratorEvent[]) => boolean;
	/**
	 * When the Orchestrator's mode last turned on; undefined while it is
	 * off. The router's turns are watched only while on (`#watchRouter`):
	 * off, nothing it leaves untaken is a failure, and on again its silence
	 * counts from the later of its words and the turn-on. Absent: on since
	 * always.
	 */
	readonly onSince?: () => number | undefined;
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
		/**
		 * The person's pictures the delivery carries (`picturesOf`), sent as
		 * the first message's image blocks. Empty: none.
		 */
		readonly pictures: readonly string[];
		/**
		 * The purpose it runs on (`deliveryPurpose`): absent, a fork on the
		 * router's own model; `gate_checker`, a fresh gate-check session on
		 * that purpose's first usable profile (`[orchestrator.purposes]`).
		 */
		readonly purpose?: string;
		/** What the session is for (`DEVHUB_CONTEXT`, `sessionContext.ts`). */
		readonly context?: SessionContext;
	}) => Promise<string>;
	/**
	 * The purpose a delivery of these events is handled on (`deliveryPurpose`);
	 * undefined: the router's own model.
	 */
	readonly purposeFor?: (
		events: readonly OrchestratorEvent[],
	) => string | undefined;
	/** Every profile of a delivery's purpose was unusable: it is held (`PurposesExhausted`). */
	readonly exhausted?: (
		events: readonly OrchestratorEvent[],
		failure: PurposesExhausted,
	) => void;
	/** A fork started: said in `orchestrator events`. */
	readonly started?: (view: ForkView) => void;
	/**
	 * The router has no session to fork from (`NoRouterSession` from
	 * `start`): DevHub has it make one — `init`, delivered to the router
	 * itself — and what waits is held, not failed, until the router's turn
	 * on it is over. Absent: such a delivery goes to the router (as any
	 * fork that could not start).
	 */
	readonly needsSession?: (orchestratorId: string) => void;
	/**
	 * The fork's turn on its delivery, as its conversation says it
	 * (`forkTurnOf`): not over yet, or over with its last words; refused: it
	 * failed.
	 */
	readonly finished: (forkId: string) => Promise<ForkTurn>;
	/**
	 * A turn left the pool for good (`TurnEnd`): done — its fork summarised,
	 * the router's turn over or failed, ended with its router once it took
	 * the words —, dropped stale before it started, or dropped by the
	 * person (or the reviewer). The one place what it carried is consumed:
	 * the rows of the ledger its events say, the person's answer, a
	 * request, a plan review. Told while it is still carried (`carrying`),
	 * so no reading in between finds them neither carried nor consumed.
	 * Never told for one put back (a restart of the orchestrator, no
	 * session, every profile exhausted), ended with its router before its
	 * words were taken, or let go with its orchestrator (`release`): what
	 * it carried is due again, and said as it stands then.
	 */
	readonly over?: (
		events: readonly OrchestratorEvent[],
		how: TurnEnd,
		/**
		 * The agent that carried it — its fork, or the router — and, for a
		 * fork's turn read over, its last words ("" — none): a rung it took
		 * records them (`RungTold`). Absent: carried by no agent (stale,
		 * dropped before it started).
		 */
		by?: RungTaker,
	) => void;
	/**
	 * Waiting deliveries let go with their orchestrator (`release`): nothing
	 * of them is consumed — logged as dropped, and said again to the next.
	 */
	readonly letGo?: (events: readonly OrchestratorEvent[]) => void;
	/** Close the fork's row (its turn is over and its summary taken). */
	readonly close: (forkId: string) => void;
	/**
	 * Whether a leader turn's last words hold anything for the master
	 * (`readWords`, `leaderWords.ts`): read before its fork is closed, and
	 * when they do, the fork is told so once (`wordsNote`) and its turn goes
	 * on. Rejected: it closes as it would have, and the words go to
	 * `unread`. Absent: not read.
	 */
	readonly readWords?: (text: string) => Promise<WordsVerdict>;
	/**
	 * A fork's last words that could not be checked (the step failed, or
	 * the note to it was not taken): raised as a trouble
	 * (`unreadWordsReport`).
	 */
	readonly unread?: (unread: UnreadWords, taskId: number) => void;
	/**
	 * What the fork is doing now, in a few words — the tool it is running,
	 * or the last line it wrote. Absent: not said.
	 */
	readonly activity?: (forkId: string) => Promise<string | undefined>;
	/**
	 * Queue `text` for the router itself, as today's delivery does, with the
	 * person's pictures as its image blocks.
	 */
	readonly deliver: (
		agentId: string,
		text: string,
		pictures?: readonly string[],
		/** Absent: `event`. */
		origin?: RouterOrigin,
	) => RouterSend;
	/**
	 * The agents as they stand now, read when a send's receipt comes back
	 * between two `observe`s. Absent: as `observe` last saw them.
	 */
	readonly agents?: () => readonly ForkAgentNow[];
	/** The router assigned now: a turn carried by another one is over. Absent: the one it was sent to. */
	readonly router?: () => string | undefined;
	/**
	 * A turn the router carried failed (`#watchRouter`): its words never
	 * taken (`router_turn_lost`), or the router silent on them for
	 * `SILENT_TURN_MS` (`router_turn_unseen`) — a DevHub bug, raised by the
	 * caller. Not told when the router went: that is logged.
	 */
	readonly routerFailed?: (
		kind: "router_turn_lost" | "router_turn_unseen",
		events: readonly OrchestratorEvent[],
		what: string,
	) => void;
	readonly now?: () => number;
	readonly log?: (line: string) => void;
	readonly setTimer?: (ms: number, run: () => void) => { cancel(): void };
	readonly changed?: () => void;
}

/**
 * How a turn left the pool (`ForkPorts.over`): `done` — it ran (its rows
 * said); `stale` — dropped before it ran, its subject no longer so or
 * handled meanwhile (its rows not said: they no longer stand); `dropped` —
 * by the person or the reviewer (its rows said: they chose); `failed` — a
 * router turn it never took or never acted on (`router_turn_lost`,
 * `router_turn_unseen`): its rows said (the DevHub bug says them), but
 * what the person gave — an answer, a request — and the plan review stay
 * due, as when the router goes with words not taken.
 */
export type TurnEnd = "done" | "stale" | "dropped" | "failed";

/**
 * `start`'s refusal when the router has no session yet (a launch: the CLI
 * names its session only once it is sent something) or its session is gone:
 * there is nothing to fork. Not a failure of the delivery: it waits for
 * the router's `init` to make one.
 */
export class NoRouterSession extends Error {
	override readonly name = "NoRouterSession";
}

/**
 * `start`'s refusal when no profile of the delivery's purpose, nor of the
 * purposes it falls back to, is usable now (every provider at its limit, not
 * installed): the delivery is held, not failed, until `until` (the
 * earliest known reset) or `EXHAUSTED_RETRY_MS`.
 */
export class PurposesExhausted extends Error {
	override readonly name = "PurposesExhausted";
	constructor(
		message: string,
		readonly until: number | undefined,
		/** Each profile skipped, with its provider, why and until when. */
		readonly skipped: readonly {
			readonly profile: string;
			readonly provider: string;
			readonly why: string;
			readonly until?: number;
		}[] = [],
	) {
		super(message);
	}
}

/** How long a delivery is held when no reset time is known. */
export const EXHAUSTED_RETRY_MS = 5 * 60_000;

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
	/** A message to it waits to be sent, or is in flight (its first, while it starts). */
	readonly sending?: boolean;
	/** Being stopped. */
	readonly stopping?: boolean;
	/** Its conversation's `written`, read with the status (`AgentInjection.written`). */
	readonly written?: number;
	/** Since when DevHub's words have waited for it, untaken and silent. */
	readonly silentSince?: number;
	/**
	 * When a response of its conversation last wrote or read its prompt
	 * cache (`LiveAgent.cacheWrittenAt`); absent while none has.
	 */
	readonly cacheWrittenAt?: number;
	/** Its profile's CLI (`LiveAgent.kind`): whether it reports cache facts (`reportsPromptCache`). */
	readonly kind?: string;
}

/** Whether an agent's status is a turn at it: at work, or asking the person. */
function atTurn(status: string): boolean {
	return (
		status === "working" || status === "background" || status === "waiting"
	);
}

/**
 * One send of a turn the router carries: on its way, taken by its CLI at a
 * receipt (`written`; none for a terminal's), or never (`why`).
 */
interface RouterReceipt {
	/** When it was handed to the router. */
	readonly at: number;
	taken?: boolean;
	written?: number;
	why?: string;
}

/**
 * A fork's turn on its delivery, as its conversation says it: not over
 * (nothing ended since its last message — it has not run it yet, or is at
 * it), or over, with its last words after that message (undefined: none).
 */
export interface ForkTurn {
	readonly over: boolean;
	/** Its last words after its message so far (undefined: none). */
	readonly text: string | undefined;
	/** What it did after its message so far (`accountAfter`; undefined: nothing). */
	readonly did?: string;
	/** The message its turn is on: its entry's id (undefined: none yet). */
	readonly asked?: string;
}

/**
 * The fork's turn from its transcript (`ForkTurn`): over once a turn ended
 * after its last top-level message (words, or a command line such as
 * `/make-progress …`) — the delivery, or what was added to it — and its words are the assistant's text after that message only, never
 * the router's conversation it was forked from.
 */
export function forkTurnOf(entries: readonly TranscriptEntry[]): ForkTurn {
	// Its message: words, or — `/make-progress …` — the command line the
	// CLI records it as. A session's past carries no turn's end (those are
	// the live stream's), so one after it is this fork's own.
	const asked = entries.findLastIndex(
		(entry) =>
			(entry.kind === "user" || entry.kind === "command") &&
			entry.parent === null,
	);
	if (asked < 0) return { over: false, text: undefined };
	const { over, text } = turnWordsAfter(entries, asked);
	const did = accountAfter(entries, asked);
	return {
		over,
		text,
		asked: entries[asked]!.id,
		...(did === undefined ? {} : { did }),
	};
}

/**
 * How long a fork may sit idle with nothing queued and no turn over in its
 * conversation (`ForkTurn`) before it is taken as broken: its delivery is
 * held for the person, then goes to the router, and it is a DevHub bug.
 */
export const FORK_TURN_WAIT_MS = 5 * 60_000;
/** The most often an idle fork's conversation is read for its turn's end. */
export const FORK_TURN_EVERY_MS = 2_000;

/** How long a fork that broke holds its delivery for the person before the router gets it. */
export const FAILED_HOLD_MS = 5 * 60_000;
/** How many finished forks the screen keeps showing. */
export const RECENT_FORKS = 10;
/** The most often a running fork's activity is read. */
export const ACTIVITY_EVERY_MS = 2_000;

interface Waiting {
	/** The screen's handle for it: `fork-N`, in the order deliveries came. */
	readonly key: string;
	delivery: ForkDelivery;
	readonly orchestratorId: string;
	readonly subjects: ReadonlySet<string>;
	/** What its summary line names: `!12`. */
	readonly subject: string;
	readonly label: string;
	/** When DevHub took the delivery. */
	readonly queuedAt: number;
	/** The person's words (or act): ahead of the rest in the queue. */
	readonly person: boolean;
	/** The purpose it runs on (`deliveryPurpose`). */
	readonly purpose?: string;
	/** Who carries it: a fork (or the gate checker), or the router itself. */
	readonly carrier: "fork" | "router";
	/**
	 * Refused for want of the router's session (`#awaitSession`): it waits
	 * while an init turn of its router waits or runs (`#initTurn`).
	 */
	readonly sessionless?: true;
}

interface Running extends Waiting {
	/** Its agent's id, once started. */
	id: string | undefined;
	readonly startedAt: number;
	/** Seen at work: an idle after this is its turn over. */
	worked: boolean;
	/**
	 * A response of its own has written its conversation's prompt cache
	 * (`cacheWrittenAt` since it started): forks of the same conversation
	 * may start (`#warming`).
	 */
	cached?: true;
	/** Its summary is being read. */
	reading: boolean;
	/**
	 * Idle with nothing queued, its conversation read and no turn over
	 * since its message (`ForkTurn`): since when, and when last read.
	 */
	idle?: { readonly since: number; readAt: number };
	activity: string | undefined;
	activityAt: number | undefined;
	/**
	 * Its last words were read for the master (`readWords`): what it said
	 * first, and — told they did not reach the master (`wordsNote`) — the
	 * message that turn was on, and whether the note was not taken.
	 */
	words?: {
		readonly first: string | undefined;
		readonly noted?: string;
		lost?: true;
	};
	/** Added to its delivery while it was starting: sent once it has. */
	later?: string[];
	/** Put back by a restart of the orchestrator (`requeueRunning`): its start, if it comes, is closed. */
	requeued?: true;
	/** Carried by the router: its sends. */
	sends?: RouterReceipt[];
	/** Carried by the router: the router was listed during it. */
	listed?: boolean;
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
	/** The purpose it runs on (`deliveryPurpose`). */
	readonly model?: string;
	/** Queued: why it does not start now (the pump's own reason). */
	readonly held?: string;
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
	 * Per router, the forks refused for want of a session after an init
	 * turn of it was over (`#awaitSession`): each asks for another init, up
	 * to `SESSION_INIT_TRIES`. A fork that starts clears it.
	 */
	readonly #initTries = new Map<string, number>();
	readonly #running: Running[] = [];
	/** The forks that ended, newest last, at most `RECENT_FORKS` (a failed one held stays). */
	readonly #ended: Ended[] = [];
	/** DevHub is quitting (`dispose`): a fork's ending is DevHub going, not a failure. */
	#disposed = false;
	#seq = 0;

	/** The agents as `observe` last saw them. */
	#seen: ReadonlyMap<string, ForkAgentNow> = new Map();

	/** Every purpose exhausted: nothing starts before this (`#holdExhausted`). */
	#heldUntil: number | undefined;
	/**
	 * What held it (`#holdExhausted`): said (`held`) until a fork gets past
	 * the profiles again (it starts, or fails for another reason), nothing
	 * waits, or the hold is lifted to try again (`retryHeld`) — said again
	 * once that try is held. DevHub's own failure for it is an アプリ内通知 with
	 * 再試行 (`retryHeld`), up while it is held.
	 */
	#heldBy: PurposesExhausted | undefined;

	constructor(private readonly ports: ForkPorts) {}

	#now(): number {
		return (this.ports.now ?? Date.now)();
	}

	/** Whether `agentId` is one of the forks (starting ones included once known). */
	isFork(agentId: string): boolean {
		return this.#running.some((one) => one.id === agentId);
	}

	/** A running handler's context: its delivery's (`deliveryContext`). */
	contextOf(agentId: string): SessionContext | undefined {
		const running = this.#running.find((one) => one.id === agentId);
		return running === undefined
			? undefined
			: deliveryContext(running.key, running.delivery.events);
	}

	/** Every fork in the order its delivery came: waiting, running, and failed ones not yet routed or dropped. */
	list(): readonly ForkView[] {
		const holds = this.#holds();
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
					...(one.carrier === "router"
						? { agentId: one.orchestratorId }
						: one.id === undefined
							? {}
							: { agentId: one.id }),
					state:
						one.id === undefined && one.carrier === "fork"
							? ("starting" as const)
							: ("working" as const),
					startedAt: one.startedAt,
					...(one.activity === undefined ? {} : { activity: one.activity }),
				},
			})),
			...this.#queue.map((one) => ({
				seq: seqOf(one.key),
				view: {
					...baseView(one),
					state: "queued" as const,
					held: holds.get(one.key) ?? "starting",
				},
			})),
		];
		return views.sort((a, b) => a.seq - b.seq).map((one) => one.view);
	}

	/**
	 * Who `offer` would have carry `delivery` now: a fork, or — one that
	 * cannot be forked (`#cannot`) — the router itself. Asked before the
	 * delivery is made, when what it says depends on who reads it
	 * (`answered_next`, for the main leader only).
	 */
	carrier(orchestratorId: string, delivery: ForkDelivery): "fork" | "router" {
		return this.#cannot(orchestratorId, delivery) === undefined
			? "fork"
			: "router";
	}

	/**
	 * Take `delivery` as a turn of orchestrator `orchestratorId`'s (started,
	 * or waiting for a free slot or its subject): carried by a fork, or —
	 * one that cannot be forked (`#cannot`) — by the router itself. Who
	 * carries it.
	 */
	offer(orchestratorId: string, delivery: ForkDelivery): "fork" | "router" {
		const why = this.#cannot(orchestratorId, delivery);
		const carrier = this.carrier(orchestratorId, delivery);
		if (why !== undefined)
			this.ports.log?.(
				`[devhub] orchestrator delivery not forked: ${why}: the main leader carries it`,
			);
		if (isInit(delivery.events)) {
			this.#offerInit(orchestratorId, delivery);
			return "router";
		}
		// The same delivery already waiting for its turn is that fork's: it
		// handles the event once, and a second copy would handle it again.
		const text = JSON.stringify(delivery.texts);
		if (
			this.#queue.some(
				(one) =>
					one.orchestratorId === orchestratorId &&
					JSON.stringify(one.delivery.texts) === text,
			)
		) {
			this.ports.log?.(
				"[devhub] orchestrator delivery not queued again: the same one is waiting",
			);
			return carrier;
		}
		// A newer line of a state still waiting (its subject held, or behind
		// another leader turn) takes the older one's place: the state is said
		// once, as it stands when its leader turn starts.
		const state = stateKey(delivery.events);
		const older =
			state === undefined
				? -1
				: this.#queue.findIndex(
						(one) =>
							one.orchestratorId === orchestratorId &&
							stateKey(one.delivery.events) === state,
					);
		if (older >= 0) {
			const was = this.#queue[older]!;
			this.#queue[older] = { ...was, delivery, queuedAt: this.#now(), carrier };
			this.ports.log?.(
				`[devhub] orchestrator delivery ${was.key} (${was.label}) waiting: its state's newer line takes its place`,
			);
			this.ports.changed?.();
			return carrier;
		}
		const { key, label } = forkSubject(delivery.events);
		this.#seq += 1;
		const person = delivery.events.some(isPersonInput);
		const purpose = this.ports.purposeFor?.(delivery.events);
		const waiting: Waiting = {
			...(purpose === undefined ? {} : { purpose }),
			key: `fork-${String(this.#seq)}`,
			delivery,
			orchestratorId,
			subjects: forkSubjects(delivery.events),
			subject: key,
			label,
			queuedAt: this.#now(),
			person,
			carrier,
		};
		// The person's words go ahead of what waits that is not theirs (a
		// router's init still first).
		const at = person
			? this.#queue.findIndex(
					(one) => !one.person && !isInit(one.delivery.events),
				)
			: -1;
		if (at < 0) this.#queue.push(waiting);
		else this.#queue.splice(at, 0, waiting);
		this.pump();
		this.ports.changed?.();
		return carrier;
	}

	/**
	 * The router's init, a turn of its own ahead of everything waiting: one
	 * for it at most. One running already makes the session: not queued
	 * again. One waiting takes the newer words (`--prompt`, the upgrade).
	 */
	#offerInit(orchestratorId: string, delivery: ForkDelivery): void {
		const mine = (one: Waiting) =>
			one.orchestratorId === orchestratorId && isInit(one.delivery.events);
		if (this.#running.some(mine)) {
			this.ports.log?.(
				"[devhub] orchestrator init not queued again: its init turn is running",
			);
			this.ports.over?.(delivery.events, "stale");
			return;
		}
		const at = this.#queue.findIndex(mine);
		if (at >= 0) {
			const was = this.#queue[at]!;
			this.ports.log?.(
				`[devhub] orchestrator init ${was.key} waiting: the newer init takes its place`,
			);
			this.ports.over?.(was.delivery.events, "stale");
			this.#queue.splice(at, 1);
		}
		this.#seq += 1;
		this.#queue.unshift({
			key: `fork-${String(this.#seq)}`,
			delivery,
			orchestratorId,
			// Its router's own: another router's init (one that went) holds
			// nothing of it.
			subjects: new Set([`init ${orchestratorId}`]),
			subject: forkSubject(delivery.events).key,
			label: forkSubject(delivery.events).label,
			queuedAt: this.#now(),
			person: false,
			carrier: "router",
		});
		this.pump();
		this.ports.changed?.();
	}

	/** Whether an init turn for router `orchestratorId` waits or runs: its session is on its way. */
	#initTurn(orchestratorId: string): boolean {
		const mine = (one: Waiting) =>
			one.orchestratorId === orchestratorId && isInit(one.delivery.events);
		return this.#queue.some(mine) || this.#running.some(mine);
	}

	#cannot(orchestratorId: string, delivery: ForkDelivery): string | undefined {
		if (!this.ports.enabled()) return "[orchestrator] fork_deliveries is off";
		// The router's own start: there is no conversation to fork yet.
		if (isInit(delivery.events)) return "init goes to the orchestrator itself";
		if (delivery.texts.length === 0) return "nothing to deliver";
		return this.ports.problem(orchestratorId);
	}

	/**
	 * Start what may start now: up to the cap (`FORK_CAP`; saving's lower
	 * one, `cap`), oldest first, each whose subjects no running fork (nor an
	 * older waiting delivery) is on. A pinned task's go first, past the cap
	 * (and count toward it); one held by anything but the cap — its subject,
	 * the mode, no session — holds no place, so it never keeps the
	 * rest from a free leader turn. The router in a turn holds nothing back: a
	 * fork reads its conversation as far as it is recorded.
	 */
	pump(): void {
		this.#pumpPass(true);
		this.#pumpPass(false);
	}

	/** One pass of `pump`: the pinned deliveries alone, or every one. */
	#pumpPass(pinnedOnly: boolean): void {
		const blocked: ReadonlySet<string>[] = this.#running.map(
			(one) => one.subjects,
		);
		for (let at = 0; at < this.#queue.length; ) {
			const next = this.#queue[at]!;
			if (
				(pinnedOnly && !this.#pinned(next)) ||
				this.#holdOf(next, blocked) !== undefined
			) {
				// Held: nothing after it about the same subject may pass it.
				blocked.push(next.subjects);
				at += 1;
				continue;
			}
			if (this.ports.stale?.(next.delivery.events, next.queuedAt) === true) {
				// Consumed while still carried, then out of the queue.
				this.ports.over?.(next.delivery.events, "stale");
				this.#queue.splice(at, 1);
				this.ports.log?.(
					`[devhub] orchestrator delivery dropped before its fork started: ${next.label} is no longer so`,
				);
				this.ports.changed?.();
				continue;
			}
			this.#queue.splice(at, 1);
			blocked.push(next.subjects);
			if (next.carrier === "router") this.#startRouter(next);
			else this.#start(next);
		}
	}

	#pinned(one: Waiting): boolean {
		return this.ports.pinned?.(one.delivery.events) === true;
	}

	/**
	 * Why waiting delivery `next` does not start now, in words (the board
	 * shows it on the queued leader turn); undefined: it may. `blocked`: the
	 * subjects of what runs and of the older waiting ones. The one test the
	 * pump and the list read.
	 */
	#holdOf(
		next: Waiting,
		blocked: readonly ReadonlySet<string>[],
	): string | undefined {
		const now = this.#now();
		const fork = next.carrier === "fork";
		if (fork && this.#heldUntil !== undefined && now < this.#heldUntil)
			return `no profile can run a leader until ${new Date(this.#heldUntil).toISOString()}`;
		if (this.ports.offHeld?.(next.delivery.events) === true)
			return "the mode is off: it goes once the mode is on";
		if (fork && !this.#pinned(next)) {
			// The router's own turns take no slot: it is not a fork.
			const running = this.#running.filter(
				(one) => one.carrier === "fork",
			).length;
			const cap = this.ports.cap?.(next.delivery.events) ?? FORK_CAP;
			if (running >= cap)
				return `every leader slot is taken (${String(running)}/${String(cap)})`;
		}
		if (blocked.some((subjects) => overlaps(subjects, next.subjects)))
			return "a delivery about the same subject is ahead of it";
		if (fork && this.#warming(next))
			return "the first leader of the same conversation is writing its prompt cache: it starts once that leader's first response is in";
		// A gate check or a screening forks nothing: it waits for no router session.
		if (
			fork &&
			next.sessionless === true &&
			this.#initTurn(next.orchestratorId)
		)
			return "the main leader's init turn is on its way: its session is forked once that turn is over";
		return undefined;
	}

	/**
	 * Whether the conversation `next` forks — its router's, on the same
	 * purpose (the same model) — has forks running and none of them has had
	 * a first response of its own yet: `next` would write the same prompt
	 * cache again, in parallel. Once one has, the cache is there and every
	 * fork that waited goes. A fresh session forks nothing. A fork whose CLI
	 * reports no cache facts (`reportsPromptCache`: not Claude Code) holds
	 * nothing: no fact would ever let the others go, and they would run one
	 * after another for no saving. Until its CLI is known, it holds.
	 */
	#warming(next: Waiting): boolean {
		if (isFreshSession(next.purpose)) return false;
		const same = this.#running.filter(
			(one) =>
				one.carrier === "fork" &&
				one.orchestratorId === next.orchestratorId &&
				one.purpose === next.purpose &&
				this.#mayReportCache(one),
		);
		return (
			same.some((one) => one.cached !== true) &&
			!same.some((one) => one.cached === true)
		);
	}

	/**
	 * Whether a running fork's response may say it wrote the cache: its
	 * agent's CLI reports cache facts, or its CLI is not known yet (not
	 * started, not seen).
	 */
	#mayReportCache(one: Running): boolean {
		const kind =
			one.id === undefined ? undefined : this.#seen.get(one.id)?.kind;
		return kind === undefined || reportsPromptCache(kind);
	}

	/** Why each waiting delivery waits, by key, as the pump reads them now. */
	#holds(): ReadonlyMap<string, string> {
		const blocked: ReadonlySet<string>[] = this.#running.map(
			(one) => one.subjects,
		);
		const out = new Map<string, string>();
		for (const one of this.#queue) {
			out.set(one.key, this.#holdOf(one, blocked) ?? "starting");
			blocked.push(one.subjects);
		}
		return out;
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
		const text = isGateCheck(waiting.purpose)
			? gateCheckMessage(waiting.delivery)
			: forkMessage(waiting.delivery, waiting.orchestratorId);
		this.ports
			.start({
				orchestratorId: waiting.orchestratorId,
				label: waiting.label,
				text,
				pictures: isGateCheck(waiting.purpose)
					? []
					: picturesOf(waiting.delivery.events),
				...(waiting.purpose === undefined ? {} : { purpose: waiting.purpose }),
				context: deliveryContext(waiting.key, waiting.delivery.events),
			})
			.then(
				(id) => {
					if (running.requeued === true) {
						// Put back while it was starting: its delivery waits again.
						this.ports.close(id);
						return;
					}
					running.id = id;
					this.#heldBy = undefined;
					for (const text of running.later ?? []) this.ports.deliver(id, text);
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
					if (running.requeued === true) return;
					if (isNoRouterSession(failure) && this.#awaitSession(running)) return;
					if (failure instanceof PurposesExhausted) {
						this.#holdExhausted(running, failure);
						return;
					}
					// Nothing ran: the router has it at once, as before forks.
					this.#heldBy = undefined;
					this.#fail(running, `it could not start: ${words(failure)}`, true);
				},
			);
	}

	/**
	 * A turn the router carries itself (`carrier: "router"`): in the pool
	 * before anything is sent, so no pass in between reads its subjects free;
	 * then each of its messages, the person's pictures with the first.
	 */
	#startRouter(waiting: Waiting): void {
		const running = this.#openRouter(waiting);
		const pictures = picturesOf(waiting.delivery.events);
		for (const [index, text] of waiting.delivery.texts.entries())
			this.#sendRouter(
				running,
				text,
				index === 0 ? pictures : [],
				index < (waiting.delivery.words ?? 0) ? "person-words" : "event",
			);
		this.ports.log?.(
			`[devhub] the main leader itself carries ${waiting.key} (${waiting.label})`,
		);
		this.ports.changed?.();
	}

	#openRouter(waiting: Waiting): Running {
		const running: Running = {
			...waiting,
			carrier: "router",
			id: undefined,
			startedAt: this.#now(),
			worked: false,
			reading: false,
			activity: undefined,
			activityAt: undefined,
			sends: [],
			listed: this.#seen.has(waiting.orchestratorId),
		};
		this.#running.push(running);
		return running;
	}

	/** `text` written to the router for its turn `running`: a receipt to wait for. */
	#sendRouter(
		running: Running,
		text: string,
		pictures: readonly string[] = [],
		origin: RouterOrigin = "event",
	): void {
		const receipt: RouterReceipt = { at: this.#now() };
		running.sends?.push(receipt);
		// `event` is the port's own default: given only when it is another.
		const sent =
			origin === "event"
				? this.ports.deliver(running.orchestratorId, text, pictures)
				: this.ports.deliver(running.orchestratorId, text, pictures, origin);
		if (!(sent instanceof Promise)) {
			receipt.taken = true;
			if (sent.written !== undefined) receipt.written = sent.written;
			return;
		}
		// The receipt came: the turn read again on the agents now, so words
		// never taken are said when they are known.
		const settled = () => {
			if (!this.#running.includes(running)) return;
			const agents = this.ports.agents?.();
			this.#watchRouter(
				running,
				agents === undefined
					? this.#seen
					: new Map(agents.map((one) => [one.id, one])),
				this.#now(),
			);
		};
		sent.then(
			(taken) => {
				if (taken === false) {
					receipt.taken = false;
					receipt.why = "its CLI never took them";
				} else {
					receipt.taken = true;
					if (taken.written !== undefined) receipt.written = taken.written;
				}
				settled();
			},
			(error: unknown) => {
				receipt.taken = false;
				receipt.why = words(error);
				settled();
			},
		);
	}

	/**
	 * A turn the router carries, read off the router as it stands (`agents`):
	 * over when the router it went to is not the router now, or went
	 * (listed during it, and not now, or stopping) — logged; when words of
	 * it were never taken (`router_turn_lost`); when every send was taken,
	 * the router's facts reached the last receipt and it is neither at a
	 * turn nor still sending (done); when DevHub's words have waited for it
	 * silent `SILENT_TURN_MS` — or, never listed, since the turn began
	 * (`router_turn_unseen`). The two failures are watched only while the
	 * mode is on (`onSince`).
	 */
	#watchRouter(
		running: Running,
		agents: ReadonlyMap<string, ForkAgentNow>,
		now: number,
	): void {
		const router = running.orchestratorId;
		const agent = agents.get(router);
		if (agent !== undefined) running.listed = true;
		const sends = running.sends ?? [];
		const lost = sends.find((one) => one.taken === false);
		// Not listed: gone once it was during the turn, or its words came
		// back untaken — not while it is still launching.
		const gone =
			(this.ports.router !== undefined && this.ports.router() !== router) ||
			(agent === undefined &&
				(running.listed === true || lost !== undefined)) ||
			agent?.stopping === true;
		if (gone) {
			// Its words taken, the turn ran: over, its rows said. Not all
			// taken: nobody read them — put back uncounted, said again as they
			// stand then (as after a restart).
			const taken = sends.every((one) => one.taken === true);
			this.ports.log?.(
				`[devhub] the main leader's turn on ${running.key} (${running.label}) closed: its session is gone${taken ? "" : ", with words not taken: not counted, said again"}`,
			);
			this.#endRouter(running, taken ? "done" : undefined);
			return;
		}
		const receipt = Math.max(0, ...sends.map((one) => one.written ?? 0));
		if (
			agent !== undefined &&
			sends.every((one) => one.taken === true) &&
			(agent.written ?? 0) >= receipt &&
			!atTurn(agent.status) &&
			agent.sending !== true
		) {
			this.#endRouter(running, "done");
			return;
		}
		// The watch runs only while the mode is on: off, the router's
		// silence is nobody's failure.
		const onSince =
			this.ports.onSince === undefined
				? Number.NEGATIVE_INFINITY
				: this.ports.onSince();
		if (onSince === undefined) return;
		if (lost !== undefined) {
			this.#endRouter(running, "failed");
			this.ports.routerFailed?.(
				"router_turn_lost",
				running.delivery.events,
				`メインリーダーに渡した語が届かなかった (${lost.why ?? "?"})`,
			);
			return;
		}
		// Words not taken (their receipt not back, or the router's facts not
		// at it) `SILENT_TURN_MS` after they were handed over, whatever the
		// router's status (`error` and `unknown` included: its silence is not
		// read then); or a router listed and silent on them as long.
		const untaken = sends
			.filter(
				(one) =>
					one.taken !== true || (agent?.written ?? 0) < (one.written ?? 0),
			)
			.map((one) => one.at);
		const since = Math.max(
			onSince,
			Math.min(
				...untaken,
				...(agent === undefined
					? [running.startedAt]
					: agent.silentSince === undefined
						? []
						: [agent.silentSince]),
			),
		);
		if (Number.isFinite(since) && now - since >= SILENT_TURN_MS) {
			this.#endRouter(running, "failed");
			this.ports.routerFailed?.(
				"router_turn_unseen",
				running.delivery.events,
				`メインリーダーが ${String(Math.round((now - since) / 60_000))} 分のあいだ、渡した語に手を付けていない`,
			);
		}
	}

	/**
	 * A turn the router carried, over, told as `how` (`over`): `done`, its
	 * rows said; `failed`, the router never took it up; undefined, not
	 * told (words nobody took, the router gone) — then it goes.
	 */
	#endRouter(running: Running, how: TurnEnd | undefined): void {
		if (how !== undefined)
			this.ports.over?.(running.delivery.events, how, {
				agentId: running.orchestratorId,
			});
		this.#drop(running);
		this.pump();
		this.ports.changed?.();
	}

	/**
	 * The events of the turns router `orchestratorId` carries now: what it
	 * raises is raised in them, and its session's context is theirs.
	 */
	routerEvents(orchestratorId: string): readonly OrchestratorEvent[] {
		return this.#running.flatMap((one) =>
			one.carrier === "router" && one.orchestratorId === orchestratorId
				? one.delivery.events
				: [],
		);
	}

	/**
	 * The key of a turn router `orchestratorId` is in now (`#madeIn`): one it
	 * carries, or — at something of its own, the person's talk with it — a
	 * turn opened for that, with nothing sent, over once it is not at work.
	 */
	routerTurnKey(orchestratorId: string): string {
		const open = this.#running.find(
			(one) =>
				one.carrier === "router" && one.orchestratorId === orchestratorId,
		);
		if (open !== undefined) return open.key;
		this.#seq += 1;
		return this.#openRouter({
			key: `fork-${String(this.#seq)}`,
			delivery: { texts: [], events: [] },
			orchestratorId,
			subjects: new Set(),
			subject: "router",
			label: "メインリーダー自身のターン",
			queuedAt: this.#now(),
			person: false,
			carrier: "router",
		}).key;
	}

	/**
	 * A fork refused for want of a router session: back to the head of the
	 * queue, held while an init turn of the router waits or runs
	 * (`#initTurn`) — none: the router is asked for one (`needsSession`,
	 * which offers it here). False: inits were asked `SESSION_INIT_TRIES`
	 * times in a row and none made a session — it fails as any fork that
	 * could not start, and the router has it.
	 */
	#awaitSession(running: Running): boolean {
		this.#drop(running);
		const id = running.orchestratorId;
		if (this.#initTurn(id))
			this.ports.log?.(
				`[devhub] the orchestrator has no session to fork yet: its init turn is on its way, and ${running.label} waits for it`,
			);
		else {
			const tries = (this.#initTries.get(id) ?? 0) + 1;
			if (tries > SESSION_INIT_TRIES || this.ports.needsSession === undefined)
				return false;
			this.#initTries.set(id, tries);
			this.ports.log?.(
				`[devhub] the orchestrator has no session to fork yet: init goes to it first, and ${running.label} waits for it`,
			);
		}
		this.#putBack(running, true);
		if (!this.#initTurn(id)) this.ports.needsSession?.(id);
		this.ports.changed?.();
		return true;
	}

	/** A delivery that was running, back in its place in the queue. */
	/**
	 * No profile of the delivery's purpose (nor its fallbacks) is usable now
	 * (`PurposesExhausted`): the delivery goes back to the head of the queue and
	 * nothing starts until the earliest reset, or `EXHAUSTED_RETRY_MS`.
	 */
	#holdExhausted(running: Running, failure: PurposesExhausted): void {
		this.#drop(running);
		this.#putBack(running);
		const now = this.#now();
		const until = Math.max(
			now + 1_000,
			failure.until ?? now + EXHAUSTED_RETRY_MS,
		);
		this.#heldUntil = until;
		this.#heldBy = failure;
		this.ports.exhausted?.(running.delivery.events, failure);
		this.ports.log?.(
			`[devhub] orchestrator delivery held: ${failure.message}; ${running.label} waits until ${new Date(until).toISOString()}`,
		);
		this.ports.setTimer?.(until - now, () => {
			if (this.#heldUntil !== until) return;
			this.retryHeld();
		});
		this.ports.changed?.();
	}

	/**
	 * Why nothing starts now, every purpose exhausted (`#holdExhausted`);
	 * undefined: nothing holds the pool.
	 */
	held(): PurposesExhausted | undefined {
		if (this.#queue.length === 0 && this.#running.length === 0)
			return undefined;
		return this.#heldBy;
	}

	/**
	 * The hold lifted now: what waits tries to start again — held again,
	 * and said so (`held`), once a start finds every purpose still
	 * exhausted; not said as held meanwhile, so 「再試行」 on DevHub's
	 * `no_profile` notice is not met by a new one before the try has told.
	 */
	retryHeld(): void {
		this.#heldUntil = undefined;
		this.#heldBy = undefined;
		this.pump();
		this.ports.changed?.();
	}

	#putBack(running: Running, sessionless = false): void {
		this.#queue.unshift({
			...(sessionless ? { sessionless: true as const } : {}),
			key: running.key,
			delivery: running.delivery,
			orchestratorId: running.orchestratorId,
			subjects: running.subjects,
			subject: running.subject,
			label: running.label,
			queuedAt: running.queuedAt,
			person: running.person,
			carrier: running.carrier,
			...(running.purpose === undefined ? {} : { purpose: running.purpose }),
		});
		// Back in its place: a router's init first, the person's words
		// next, then as they came.
		this.#queue.sort(
			(a, b) =>
				Number(isInit(b.delivery.events)) - Number(isInit(a.delivery.events)) ||
				Number(b.person) - Number(a.person) ||
				seqOf(a.key) - seqOf(b.key),
		);
	}

	/**
	 * The orchestrator is restarted (再起動 or クリーン再起動): every leader turn
	 * at work is closed and its delivery goes back to its place in the queue,
	 * as one refused for want of a session is (`#awaitSession`) — not a
	 * failure, nothing sent to the
	 * router — to be handled again from the restarted orchestrator. One whose
	 * summary is being read has finished, and is left to. How many went back.
	 */
	requeueRunning(): number {
		const back = this.#running.filter((one) => !one.reading);
		for (const running of back) {
			this.#drop(running);
			running.requeued = true;
			if (running.id !== undefined) this.ports.close(running.id);
			this.#putBack(running);
			this.ports.log?.(
				`[devhub] orchestrator fork${running.id === undefined ? "" : ` ${running.id}`} (${running.label}) stopped for the orchestrator's restart: its delivery waits again`,
			);
		}
		if (back.length > 0) this.ports.changed?.();
		return back.length;
	}

	/**
	 * A clean restart's new orchestrator (`release({ keep: true })` before
	 * it): what waits is its now.
	 */
	retarget(orchestratorId: string): void {
		for (const [at, one] of this.#queue.entries())
			this.#queue[at] = { ...one, orchestratorId };
		// Not tried yet: its init is offered first (`assign`), then the pump.
		this.ports.changed?.();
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
		// The person's 取り消し is the turn's end: what it carried is consumed.
		this.ports.over?.(target.delivery.events, "dropped");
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
		this.ports.changed?.();
		this.pump();
		return "dropped";
	}

	/**
	 * `text` more for the leader turn of the answer to escalation `escalationId`:
	 * added to its delivery while that waits, else sent into its session.
	 * False: no leader turn has it any more, so the caller sends it elsewhere.
	 */
	followUp(escalationId: number, text: string): boolean {
		const about = (one: Waiting) =>
			one.delivery.events.some(
				(event) =>
					event.type === "person.answered" &&
					event.escalationId === escalationId,
			);
		const added = (one: Waiting): ForkDelivery => ({
			...one.delivery,
			texts: [...one.delivery.texts, text],
		});
		const at = this.#queue.findIndex(about);
		if (at >= 0) {
			const waiting = this.#queue[at]!;
			this.#queue[at] = { ...waiting, delivery: added(waiting) };
			return true;
		}
		const running = this.#running.find(
			(one) => about(one) && !one.reading && one.requeued !== true,
		);
		if (running === undefined) return false;
		// Kept on the delivery too: put back or routed, it goes with it.
		running.delivery = added(running);
		if (running.carrier === "router") this.#sendRouter(running, text);
		else if (running.id === undefined) (running.later ??= []).push(text);
		else this.ports.deliver(running.id, text);
		return true;
	}

	/**
	 * The delivery fork agent `forkId` is handling, while it runs: its key
	 * (`fork-12`), its events, and whether it is in its follow-up.
	 */
	deliveryOf(forkId: string):
		| {
				readonly key: string;
				readonly events: readonly OrchestratorEvent[];
		  }
		| undefined {
		const running = this.#running.find((one) => one.id === forkId);
		return running === undefined
			? undefined
			: {
					key: running.key,
					events: running.delivery.events,
				};
	}

	/**
	 * The deliveries a leader turn is on now (`running`) and those waiting, in
	 * the order they start: what makes a task 確認中 (a leader turn on it or not).
	 */
	deliveries(): {
		readonly running: readonly (readonly OrchestratorEvent[])[];
		readonly waiting: readonly (readonly OrchestratorEvent[])[];
		/** A handler's that failed, held for the person before the router gets it. */
		readonly held: readonly (readonly OrchestratorEvent[])[];
	} {
		return {
			running: this.#running.map((one) => one.delivery.events),
			waiting: this.#queue.map((one) => one.delivery.events),
			held: this.#ended.flatMap((one) =>
				one.outcome.kind === "failed" &&
				!one.outcome.routed &&
				one.outcome.dropped !== true
					? [one.delivery.events]
					: [],
			),
		};
	}

	/** Whether the handler of delivery `key` (`fork-3`) is still at it: starting or running. */
	handling(key: string): boolean {
		return this.#running.some((one) => one.key === key);
	}

	/**
	 * Whether a turn in the pool carries `row`'s condition (one of its
	 * events says it, `conditionsOf`): waiting, carried now, or failed and
	 * held for the person. Such a row is not due: it is said, and counted,
	 * when that turn is over (`over`).
	 */
	carries(row: Pick<Condition, "subject" | "kind" | "marks">): boolean {
		return this.carrying((event) =>
			conditionsOf(event).some((each) => sameCondition(each, row)),
		);
	}

	/**
	 * Whether a turn in the pool carries an event `test` picks: waiting,
	 * carried now, or failed and held for the person. What it carries is
	 * not due: it is consumed when that turn is over (`over`) — the
	 * person's answer, a request, a plan review, as a row of the ledger.
	 */
	carrying(test: (event: OrchestratorEvent) => boolean): boolean {
		const says = (one: Waiting) => one.delivery.events.some(test);
		return (
			this.#queue.some(says) ||
			this.#running.some(says) ||
			this.#ended.some(
				(one) =>
					one.outcome.kind === "failed" &&
					!one.outcome.routed &&
					one.outcome.dropped !== true &&
					says(one),
			)
		);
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
		const now = this.#now();
		this.#seen = byId;
		for (const running of [...this.#running]) {
			if (running.carrier === "router") {
				this.#watchRouter(running, byId, now);
				continue;
			}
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
			// Its first response wrote the cache: the forks of its conversation
			// waiting for it start (the pump below). The fork's copy of the
			// router's past was written before it started.
			if (
				running.cached !== true &&
				agent.cacheWrittenAt !== undefined &&
				agent.cacheWrittenAt >= running.startedAt
			) {
				running.cached = true;
				this.ports.changed?.();
			}
			if (
				agent.status === "working" ||
				agent.status === "background" ||
				agent.status === "waiting"
			) {
				running.worked = true;
				delete running.idle;
				this.#readActivity(running);
				continue;
			}
			// Idle after its turn (seen at work), or with nothing left to send
			// it: its conversation says whether its turn on the delivery ended
			// (`#finish`). Idle and not sending alone is not it: right after
			// its message is typed the CLI is still idle before it starts — a
			// fork closed there summarised nothing (「(要約なし)」), and a
			// screening was sent again for ever. A turn too short to be seen
			// working is still over by its conversation.
			if (
				agent.status === "idle" &&
				(running.worked || agent.sending !== true) &&
				(running.idle === undefined ||
					now - running.idle.readAt >= FORK_TURN_EVERY_MS)
			)
				this.#finish(running);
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

	/** Its turn read (`ForkTurn`): closed once over — or now, `force`d (`endStalled`). */
	#finish(running: Running, force = false): void {
		const id = running.id!;
		running.reading = true;
		this.ports.finished(id).then(
			(turn) => {
				// Told its words did not reach the master: its conversation
				// still ends on the turn before the note until the note is in it.
				const before =
					running.words?.noted !== undefined &&
					running.words.lost !== true &&
					turn.asked !== undefined &&
					turn.asked === running.words.noted;
				if ((!turn.over || before) && !force) {
					running.reading = false;
					const now = this.#now();
					running.idle ??= { since: now, readAt: now };
					running.idle.readAt = now;
					if (now - running.idle.since >= FORK_TURN_WAIT_MS)
						this.#fail(
							running,
							`idle for ${String(Math.round(FORK_TURN_WAIT_MS / 60_000))} min with nothing queued, and no turn on its delivery ended in its conversation`,
							false,
						);
					return;
				}
				if (!force && this.#readWords(running, turn)) return;
				this.#close(running, turn);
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
	 * A leader turn's last words, read for the master before its fork is
	 * closed (`leaderWords.ts`): once per turn, a gate check's never. True
	 * while the reading runs; its fork is then told, or closed.
	 */
	#readWords(running: Running, turn: ForkTurn): boolean {
		const read = this.ports.readWords;
		const text = turn.text?.trim() ?? "";
		if (
			read === undefined ||
			running.words !== undefined ||
			running.purpose !== undefined ||
			text === ""
		)
			return false;
		running.words = { first: turn.text };
		const id = running.id!;
		const closeNow = (): void => {
			if (this.#running.includes(running)) this.#close(running, turn);
		};
		// About one task: its trouble names it.
		const tasks = [...running.subjects].flatMap((one) => {
			const task = /^task (\d+)$/u.exec(one);
			return task === null ? [] : [Number(task[1])];
		});
		const unread = (failure: WordsUnread): void => {
			this.ports.log?.(
				`[devhub] orchestrator fork ${id} (${running.label}): its last words could not be checked for the master (${failure.message}): raised as a trouble`,
			);
			this.ports.unread?.(
				{
					failure,
					who: `リーダーのフォーク ${running.key} (${running.label})`,
					text,
				},
				tasks.length === 1 ? tasks[0]! : 0,
			);
		};
		read(text).then(
			(verdict) => {
				if (!this.#running.includes(running) || this.#disposed) return;
				if (verdict === "record") {
					closeNow();
					return;
				}
				running.words = {
					first: turn.text,
					...(turn.asked === undefined ? {} : { noted: turn.asked }),
				};
				running.worked = false;
				running.reading = false;
				delete running.idle;
				this.ports.log?.(
					`[devhub] orchestrator fork ${id} (${running.label}) ended its turn with words for the master, which the master does not read: told to raise them as an escalation (${oneLine(text)})`,
				);
				const kept = running.words;
				void Promise.resolve(
					this.ports.deliver(id, wordsNote(text), [], "event"),
				).then((taken) => {
					if (taken !== false) return;
					kept.lost = true;
					unread(NOTE_NOT_TAKEN);
				});
				this.ports.changed?.();
			},
			(failure: unknown) => {
				if (!this.#disposed) unread(wordsUnreadOf(failure));
				closeNow();
			},
		);
		return true;
	}

	/** Its turn `turn` over (or forced): closed, and its summary kept. */
	#close(running: Running, turn: ForkTurn): void {
		const id = running.id!;
		// Told its words did not reach the master: the first words and the
		// reply to the note are both its turn's.
		const first =
			running.words?.noted === undefined || running.words.lost === true
				? undefined
				: running.words.first;
		const text =
			first === undefined
				? turn.text
				: [first, `(システムの指摘への返事) ${turn.text ?? ""}`].join("\n");
		this.ports.over?.(running.delivery.events, "done", {
			agentId: id,
			...(turn.over ? { said: text ?? "" } : {}),
			// Its account is kept whether or not its turn ended (forced):
			// its conversation closes here either way.
			...(turn.did === undefined ? {} : { did: turn.did }),
		});
		this.#drop(running);
		this.ports.close(id);
		const line = summaryLine(running.subject, text);
		this.ports.log?.(`[devhub] orchestrator fork ${id} done: ${line}`);
		this.#remember({
			...running,
			endedAt: this.#now(),
			outcome: { kind: "done", summary: line },
		});
		// The router is not told what its forks did: its context grows
		// by the master's answers alone (`#tellAnswered`).
		this.pump();
		this.ports.changed?.();
	}

	/**
	 * A fork that did not get to summarise. One that never started: the
	 * router has the delivery at once. One that ran: it is held, shown with
	 * why, for the person to hand to the router (`routeFailed`) — and goes
	 * there by itself after `FAILED_HOLD_MS`, so nothing waits on them.
	 */
	#fail(running: Running, reason: string, now: boolean): void {
		this.#drop(running);
		// Quitting ends every fork's start and turn (its agent's engine
		// fails what it holds): nothing failed, nothing to route or hold.
		if (this.#disposed) return;
		this.ports.log?.(
			`[devhub] orchestrator fork${running.id === undefined ? "" : ` ${running.id}`} (${running.label}) did not finish: ${reason}`,
		);
		const ended: Ended = {
			...running,
			endedAt: this.#now(),
			outcome: { kind: "failed", reason, routed: false, hold: undefined },
		};
		this.#remember(ended);
		this.ports.failed?.({
			label: running.label,
			reason,
			events: running.delivery.events,
			...(running.id === undefined ? {} : { agentId: running.id }),
			started: running.id !== undefined,
			startedAt: running.startedAt,
		});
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
		// Gone stale while it was held (its escalation withdrawn, its notice
		// no longer standing): the router is not sent it, as a waiting one
		// is not started — consumed while still held, then routed nowhere.
		const stale =
			this.ports.stale?.(ended.delivery.events, Number.POSITIVE_INFINITY) ===
			true;
		if (stale) this.ports.over?.(ended.delivery.events, "stale");
		outcome.routed = true;
		if (stale) {
			this.ports.log?.(
				`[devhub] fork ${ended.key} (${ended.label}) held: no longer needs attention, not sent to the orchestrator`,
			);
			this.ports.changed?.();
			return;
		}
		this.ports.log?.(
			`[devhub] the orchestrator itself is sent what fork ${ended.key} (${ended.label}) did not finish`,
		);
		this.#startRouter({
			key: ended.key,
			delivery: ended.delivery,
			orchestratorId: ended.orchestratorId,
			subjects: ended.subjects,
			subject: ended.subject,
			label: ended.label,
			queuedAt: ended.queuedAt,
			person: ended.person,
			carrier: "router",
		});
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

	/** The agents of the handlers running now (their turn not yet read). */
	leaderTurnIds(): readonly string[] {
		return this.#running.flatMap((one) =>
			one.id === undefined || one.reading ? [] : [one.id],
		);
	}

	/**
	 * DevHub ends a leader turn's pass that sat waiting on its own background
	 * work (`backgroundWait.ts`): as if its turn had ended — its last message
	 * is its summary, its row closed, its slot freed. Whether one was running.
	 */
	endStalled(agentId: string): boolean {
		const running = this.#running.find((one) => one.id === agentId);
		if (running === undefined || running.reading) return false;
		this.ports.log?.(
			`[devhub] orchestrator fork ${agentId} (${running.label}) waited on its background work after DevHub's nudge: its pass is ended`,
		);
		this.#finish(running, true);
		return true;
	}

	/**
	 * The reviewer's `orchestrator forks stop`: a running fork closed now, its delivery gone nowhere (what it did stands
	 * until reverted). Whether one was running.
	 */
	stop(key: string): boolean {
		const running = this.#running.find((one) => one.key === key);
		if (running === undefined) return false;
		this.ports.over?.(running.delivery.events, "dropped");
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

	/**
	 * The orchestrator went (released, or another assigned): what waits goes
	 * nowhere, each logged and told (`letGo`) — nothing it carried is
	 * consumed, so the store keeps it due (the person's answers and
	 * requests, the rows of the ledger) and the next orchestrator is told it
	 * as it stands then — and running forks finish on their own. `keep`: a
	 * clean restart, whose new orchestrator takes what waits (`retarget`).
	 */
	release(options: { readonly keep?: boolean } = {}): void {
		if (options.keep === true) return;
		const gone = this.#queue.splice(0);
		for (const one of gone)
			this.ports.log?.(
				`[devhub] orchestrator delivery ${one.key} (${one.label}) let go with its orchestrator: what it carried stays due`,
			);
		if (gone.length > 0) {
			this.ports.letGo?.(gone.flatMap((one) => one.delivery.events));
			this.ports.changed?.();
		}
	}

	dispose(): void {
		this.#disposed = true;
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
	readonly model?: string;
} {
	return {
		key: one.key,
		label: one.label,
		tasks: tasksOf(one.subjects),
		queuedAt: one.queuedAt,
		...(one.person ? { person: true } : {}),
		...(one.purpose === undefined ? {} : { model: one.purpose }),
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

function words(failure: unknown): string {
	return describeFailure(failure);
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

/**
 * Whether a line queued at `queuedAt` was handled by a leader turn while it
 * waited, so starting it would do the work twice: the loop's ask for a
 * task's member (`task.notice`) after a leader turn acted on that task (nudged
 * its agent, replanned it), or the person's answer after a leader turn
 * answered, withdrew or edited that escalation. `handledAt` is when a
 * leader turn last acted on a subject (`task 7`, `escalation 5`).
 */
export function handledWhileQueued(
	event: OrchestratorEvent,
	queuedAt: number,
	handledAt: (key: string) => number | undefined,
): boolean {
	const since = (key: string) =>
		(handledAt(key) ?? Number.NEGATIVE_INFINITY) > queuedAt;
	if (event.type === "person.answered")
		return since(`escalation ${String(event.escalationId)}`);
	if (event.type === "task.notice")
		return since(`task ${String(event.task.id)}`);
	return false;
}
