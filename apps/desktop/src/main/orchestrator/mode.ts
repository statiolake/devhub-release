/**
 * The Orchestrator's mode: **full**, **saving** or **off**
 * (`docs/orchestrator.md`, "Modes: full, saving, off").
 *
 * Nothing the orchestrator is sent comes on a clock of DevHub's own: every
 * line is an edge — something happened, or a subject started needing action
 * (`events.ts`) — or a time somebody set (a timer).
 * So the modes differ only in how bursts are coalesced and in what goes
 * while off:
 *
 * - **full** delivers a batch at most once per `delivery_interval`: the
 *   lines that came up since the last, one per subject.
 * - **saving** coalesces harder: a batch at most once per
 *   `SAVING_INTERVAL_FACTOR` × `delivery_interval`, so a flood of edges (a
 *   CI run failing on every pull request, every agent stopping at once) is
 *   one turn rather than several. Nothing is held beyond that, and no class
 *   of line is told apart: with nothing periodic left there is no nudge to
 *   throttle.
 * - **off** holds everything else, and GitHub is not polled but for the
 *   items the open tasks link, every `OFF_LINKED_INTERVAL` (`githubItems.ts`).
 *   Two classes go through (`goesWhileOff`): **what the person did** in the
 *   window (`by_person`: their answers, their direct words to an agent,
 *   their requests, an agent handed over or taken back) at once, as in
 *   full — the person is right there, and acted; and **a task seen to be no
 *   longer needed** (`obsolete`: its linked Issue closed, its pull request
 *   merged or closed, seen happen) at once, alone — closing it costs
 *   nothing and leaving it open costs every later turn. The timers are off:
 *   a timer (`[[orchestrator.timers]]`, `timer set`) that comes due while
 *   off is dropped, not sent when the mode turns on (`events.ts`:
 *   `offDrops`). A time gate is the plan's, not a timer: it is met when its
 *   time comes in every mode, and what it frees waits as state does.
 *
 * **Off at every launch.** Nothing of the mode is written anywhere: a DevHub
 * that starts is off until the person turns it on (or starts an
 * orchestrator, which asks for it to run).
 *
 * **The automatic switch** (`observe`). While the mode is full and a plan
 * window of the usage readout (Claude's 5-hour or weekly, Codex's when it is
 * read) stands at `[orchestrator] saving_threshold` or more in its current
 * period, the mode becomes saving, and remembers why (`auto`). Once no window
 * does — each has reset, or reads below — a saving entered that way goes back
 * to full. A saving the person chose stays saving; off is never left
 * automatically.
 *
 * **The person's choice is kept.** Choosing full while saving was in force
 * and a window is still over (leaving saving by hand) holds full until every
 * window is back under: the automatic switch does not undo what the person
 * just did. Choosing full from off while a window is over is not that: the
 * switch happens at once, with its reason, as it would have had the mode
 * been full when the window crossed.
 *
 * Pure: the readout and the time come in, the decision goes out.
 */

import type { UsageLimitsWire } from "../../ipc/contract.js";
import type { OrchestratorEvent } from "./events.js";

export type OrchestratorMode = "full" | "saving" | "off";

export const ORCHESTRATOR_MODES: readonly OrchestratorMode[] = [
	"full",
	"saving",
	"off",
];

export function isOrchestratorMode(value: unknown): value is OrchestratorMode {
	return value === "full" || value === "saving" || value === "off";
}

/** The mode every launch starts in: nothing of it is persisted. */
export const LAUNCH_MODE: OrchestratorMode = "off";

/**
 * While off, how often the items the open tasks link are read (and nothing
 * else of GitHub): often enough that a closed Issue or a merged pull request
 * reaches the orchestrator (`task.obsolete`) within the half hour, rarely
 * enough to cost nothing — one request (`MAX_LINKED_ITEMS` a request) every
 * 20 minutes, about a hundredth of what full polls.
 */
export const OFF_LINKED_INTERVAL_MS = 20 * 60_000;

/**
 * Saving's interval, as a multiple of `delivery_interval`: 5m becomes 15m.
 * Each batch is one forked turn that reads the orchestrator's whole context,
 * so when edges come in a burst, the longer window makes them one turn. Three
 * times still says what happened to the work within a quarter of an hour at
 * the default 5m, so an agent that stopped is not left waiting long.
 */
export const SAVING_INTERVAL_FACTOR = 3;

/**
 * How a line goes (`docs/orchestrator.md`, "Modes: full, saving, off"):
 *
 * - `by_person` — caused by the person's own act in the window: their
 *   answer, their words to an agent directly, their request, an agent they
 *   handed over or took back. Sent at once, as a message of its own, in
 *   **every** mode — never batched, held or dropped (with no orchestrator,
 *   it waits for one: `waitsForOrchestrator`);
 * - `obsolete` — a task seen to be no longer needed (`task.obsolete`: what
 *   it links closed or merged while DevHub watched). With the next batch in
 *   full and saving, at once and alone while off. One that was closed
 *   already when DevHub first read it (`firstRead`) is `batched`: it says
 *   nothing new, and is not worth a turn of its own while off;
 * - `on_time` — an explicit timer (the person's `[[orchestrator.timers]]`,
 *   the orchestrator's `orchestrator timer set`): sent at its time, alone, like the person's
 *   words — in full and saving alike, never batched (`onTime`). Off drops
 *   it instead: the timers are off with the mode;
 * - `batched` — everything else: with the next batch, at the mode's
 *   interval; held while off.
 */
export type DeliveryClass = "by_person" | "obsolete" | "on_time" | "batched";

/**
 * Every kind of line the dispatcher handles, finer than the event's type
 * where the class depends on it (`deliveryKindOf`).
 */
export type DeliveryKind =
	| "init"
	| "triage"
	| "escalation_answered"
	| "task.human_direct"
	| "request"
	| "agent_managed"
	| "agent_unmanaged"
	| "escalation_withdrawn"
	| "needs_action"
	| "task.runnable"
	| "task.integration"
	| "task.obsolete"
	| "task.obsolete first read"
	| "timer.elapsed timer set"
	| "timer.elapsed settings"
	| "usage.threshold"
	| "custom.*";

/**
 * The classification, explicitly, for every kind: the doc's table is this.
 *
 * - `needs_action`: a subject that has just started breaking the invariant,
 *   whose clause changed, or — once, after `needs_action_reminder` — that
 *   still does (`events.ts`, "edges").
 * - `task.runnable`: a task waiting in the plan became runnable (its last
 *   predecessor satisfied); `task.integration`: DevHub planned the
 *   integration of a reported merge conflict.
 * - `task.obsolete`: an item an open task links closed or merged, seen
 *   happen; `task.obsolete first read`: closed already when DevHub first
 *   read it (a new link, its first reading).
 * - `escalation_answered`, `escalation_withdrawn` (their "yes" on a moved
 *   premise), `task.human_direct`, `request`, `agent_managed`,
 *   `agent_unmanaged`: the person's own acts (`by_person`).
 * - `timer.elapsed timer set`, `timer.elapsed settings`: a timer the
 *   orchestrator set itself, or one of the person's `[[orchestrator.timers]]`
 *   — on time.
 * - `init`, `triage` (the review), `usage.threshold`, `custom.*`: batched.
 */
export const DELIVERY_CLASSES: Readonly<Record<DeliveryKind, DeliveryClass>> = {
	init: "batched",
	triage: "batched",
	escalation_answered: "by_person",
	escalation_withdrawn: "by_person",
	"task.human_direct": "by_person",
	request: "by_person",
	agent_managed: "by_person",
	agent_unmanaged: "by_person",
	"task.obsolete": "obsolete",
	"task.obsolete first read": "batched",
	needs_action: "batched",
	"task.runnable": "batched",
	"task.integration": "batched",
	"timer.elapsed timer set": "on_time",
	"timer.elapsed settings": "on_time",
	"usage.threshold": "batched",
	"custom.*": "batched",
};

/** A line's kind. */
export function deliveryKindOf(event: OrchestratorEvent): DeliveryKind {
	switch (event.type) {
		case "init":
		case "triage":
		case "escalation_answered":
		case "escalation_withdrawn":
		case "task.runnable":
		case "task.integration":
		case "task.human_direct":
		case "request":
		case "agent_managed":
		case "agent_unmanaged":
		case "usage.threshold":
		case "needs_action":
			return event.type;
		case "task.obsolete":
			return event.firstRead === true
				? "task.obsolete first read"
				: "task.obsolete";
		case "timer.elapsed":
			return event.source === "session"
				? "timer.elapsed timer set"
				: "timer.elapsed settings";
		default:
			return "custom.*";
	}
}

export function deliveryClassOf(event: OrchestratorEvent): DeliveryClass {
	return DELIVERY_CLASSES[deliveryKindOf(event)];
}

/**
 * A wake-up the orchestrator set itself: sent on time.
 */
export function onTime(event: OrchestratorEvent): boolean {
	return deliveryClassOf(event) === "on_time";
}

/** Caused by the person's own act: at once, in every mode (`by_person`). */
export function byPerson(event: OrchestratorEvent): boolean {
	return deliveryClassOf(event) === "by_person";
}

/**
 * What goes while off, and how: `at_once` — the person's acts and a task
 * seen to be no longer needed, each as a message of its own; `dropped` —
 * the timers, which are off with the mode; `held` — everything else, until
 * the mode turns on.
 */
export function goesWhileOff(
	event: OrchestratorEvent,
): "at_once" | "held" | "dropped" {
	const kind = deliveryClassOf(event);
	if (kind === "by_person" || kind === "obsolete") return "at_once";
	if (kind === "on_time") return "dropped";
	return "held";
}

/** A window at or over the threshold: why saving was entered automatically. */
export interface UsageOver {
	readonly cli: string;
	readonly window: string;
	readonly usedPercent: number;
	readonly threshold: number;
	readonly resetsAt?: number;
}

/**
 * The window most over `threshold` now, if any: the highest use, in its
 * current period (one whose reset has passed is the last period's, and says
 * nothing).
 */
export function usageOver(
	limits: UsageLimitsWire,
	threshold: number,
	now: number,
): UsageOver | undefined {
	let best: UsageOver | undefined;
	for (const one of limits.clis)
		for (const window of one.windows ?? []) {
			const used = window.usedPercent;
			if (used === undefined || used < threshold) continue;
			if (window.resetsAt !== undefined && window.resetsAt <= now) continue;
			if (best !== undefined && best.usedPercent >= used) continue;
			best = {
				cli: one.cli,
				window: window.window,
				usedPercent: used,
				threshold,
				...(window.resetsAt === undefined ? {} : { resetsAt: window.resetsAt }),
			};
		}
	return best;
}

/** What moved the mode, for the notice and the log. */
export type ModeChange =
	| {
			readonly by: "person";
			readonly from: OrchestratorMode;
			readonly to: OrchestratorMode;
	  }
	| {
			readonly by: "usage";
			readonly from: OrchestratorMode;
			readonly to: OrchestratorMode;
			/** Into saving: the window over. Back to full: absent. */
			readonly over?: UsageOver;
	  };

export class OrchestratorModeControl {
	#mode: OrchestratorMode;
	/** Saving entered automatically, and the window that did it. */
	#auto: UsageOver | undefined;
	/** The person left saving for full while over: not undone until under. */
	#heldFull = false;

	constructor(initial: OrchestratorMode = LAUNCH_MODE) {
		this.#mode = initial;
	}

	get mode(): OrchestratorMode {
		return this.#mode;
	}

	/** Why saving is in force, when it was entered automatically. */
	get auto(): UsageOver | undefined {
		return this.#auto;
	}

	/**
	 * The person chose `mode`, with `over` the readout's window over the
	 * threshold now (if any). Every change it makes, in order: the choice,
	 * then — full chosen from off while a window is over — saving.
	 */
	choose(
		mode: OrchestratorMode,
		over: UsageOver | undefined,
	): readonly ModeChange[] {
		const from = this.#mode;
		this.#auto = undefined;
		this.#heldFull = mode === "full" && from === "saving" && over !== undefined;
		const changes: ModeChange[] = [];
		if (from !== mode) {
			this.#mode = mode;
			changes.push({ by: "person", from, to: mode });
		}
		const auto = this.observe(over);
		if (auto !== undefined) changes.push(auto);
		return changes;
	}

	/**
	 * The readout moved (or the threshold, or a reset passed): `over` is the
	 * window over the threshold now, if any. The change it makes, if one.
	 */
	observe(over: UsageOver | undefined): ModeChange | undefined {
		if (over === undefined) {
			this.#heldFull = false;
			if (this.#mode !== "saving" || this.#auto === undefined) return undefined;
			this.#auto = undefined;
			this.#mode = "full";
			return { by: "usage", from: "saving", to: "full" };
		}
		if (this.#mode === "saving" && this.#auto !== undefined) {
			this.#auto = over;
			return undefined;
		}
		if (this.#mode !== "full" || this.#heldFull) return undefined;
		this.#mode = "saving";
		this.#auto = over;
		return { by: "usage", from: "full", to: "saving", over };
	}
}

/** A window's name as a notice says it: `Claude's 5-hour window`. */
export function windowWords(over: Pick<UsageOver, "cli" | "window">): string {
	const cli =
		over.cli === "claude"
			? "Claude"
			: over.cli === "codex"
				? "Codex"
				: over.cli;
	return `${cli}'s ${over.window} window`;
}

/**
 * The notice an automatic switch into saving puts up, saying why and what
 * comes next; undefined for any other change (nothing to explain).
 */
export function savingNotice(change: ModeChange): string | undefined {
	if (change.by !== "usage" || change.over === undefined) return undefined;
	const over = change.over;
	return `Orchestrator switched to saving: ${windowWords(over)} is at ${String(Math.round(over.usedPercent))}% (saving_threshold ${String(over.threshold)}%). Deliveries are coalesced over a longer window (3 × delivery_interval); nothing is dropped. It goes back to full when the window resets.`;
}
