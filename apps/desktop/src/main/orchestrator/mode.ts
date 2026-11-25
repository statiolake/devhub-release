/**
 * The Orchestrator's mode: **full**, **saving** or **off**
 * (`docs/orchestrator.md`, "Modes: full, saving, off").
 *
 * The orchestrator is sent **events** — one-off facts: the person's acts,
 * `devhub.init`, a timer, `custom.*` — once each, and **states** — conditions that
 * hold about a subject (`STATE_TYPES`) — once, on their onset, and again
 * only on a real change (`events.ts`, `InvariantWatch`).
 * So the modes differ only in how much runs at once, how much is said
 * again, and in what goes while off:
 *
 * - **full** delivers each line the moment it comes up — **each to a fork
 *   of its own** (`events.ts`, `#send`): one event, one forked turn that
 *   knows nothing else.
 * - **saving** delivers exactly as full does, and is cheaper: fewer
 *   handlers and tasks at once, and less said again (`SAVING_FORK_CAP`
 *   below).
 * - **off** holds everything else, and GitHub is not polled but for the
 *   items the open tasks link, every `OFF_LINKED_INTERVAL` (`githubItems.ts`).
 *   One class goes through (`goesWhileOff`): **what the person did** in the
 *   window (`by_person`: their answers, their direct words to an agent,
 *   their requests, an agent handed over or taken back) at once, as in
 *   full — the person is right there, and acted. A state is held, and goes
 *   once on turning on however many re-sends fell due. The timers are off:
 *   a timer (`[[orchestrator.timers]]`) that comes due while
 *   off is dropped, not sent when the mode turns on (`events.ts`:
 *   `offDrops`). A time gate is the plan's, not a timer: it is met when its
 *   time comes in every mode, and what it frees waits as state does.
 *
 * **A pinned task** (`Task.pinned`) goes as in full whatever the mode:
 * past off's hold, saving's interval and every cap, counted toward the
 * caps (`docs/orchestrator.md`, "Pinned tasks").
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
import type { StateType, OrchestratorEvent } from "./events.js";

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
 * Saving delivers as full does — each line at once, to a handler of its
 * own — and saves by doing less at once and saying less again:
 *
 * - **At most `SAVING_FORK_CAP` handlers at once** (full: `FORK_CAP`, 3).
 *   Two, as `SAVING_MAX_RUNNING`: one long handler does not make the
 *   person's words wait behind it, and a burst costs at most two turns at
 *   a time.
 * - **No ladder retry**: a state nobody acted on goes straight to the
 *   rule-based escalation, not to a second handler first.
 * - **The plan review every `SAVING_PLAN_REVIEW_EVERY_MS`** (2 hours; full:
 *   30 minutes), and **`gate.check` every `SAVING_GATE_CHECK_EVERY_MS`**
 *   (2 hours; full: 30 minutes).
 */
export const SAVING_FORK_CAP = 2;
/** The plan review's interval in saving. */
export const SAVING_PLAN_REVIEW_EVERY_MS = 2 * 60 * 60_000;
/** The interval of the checks of gates DevHub cannot check, in saving. */
export const SAVING_GATE_CHECK_EVERY_MS = 2 * 60 * 60_000;

/**
 * How a line goes (`docs/orchestrator.md`, "Modes: full, saving, off"):
 *
 * - `by_person` — an event: the person's own act in the window (their
 *   answer, their request, an agent they handed over or took back). Sent
 *   at once, as a message of its own, in **every** mode — never batched,
 *   held or dropped (with no orchestrator, it waits for one:
 *   `waitsForOrchestrator`);
 * - `on_time` — an event: one of the person's `[[orchestrator.timers]]`
 *   (`timer.elapsed`): sent at its time, alone — in full and saving alike
 *   (`onTime`). Off drops it: the timers are off with the mode;
 * - `batched` — an event that is neither (`devhub.init`, `custom.*`,
 *   `timer.review_plan`): with the next delivery, at the mode's interval;
 *   held while off;
 * - `state` — a state (`STATE_TYPES`): with the next delivery on its onset
 *   or a real change of it, never re-sent (`gate.check` keeps its slots);
 *   held while off;
 * - `both` — a state whose onset carries its causes (`BOTH_TYPES`):
 *   `task.needs_handling`.
 */
export type DeliveryClass =
	| "by_person"
	| "on_time"
	| "batched"
	| "state"
	| "both";

/**
 * Every kind of line the dispatcher handles, finer than the event's type
 * where the class depends on it (`deliveryKindOf`).
 */
export type DeliveryKind =
	| "devhub.init"
	| "human.answered"
	| "human.new_request"
	| "human.manage_agent"
	| "human.unmanage_agent"
	| "timer.elapsed"
	| "custom.*"
	| "timer.review_plan"
	| StateType;

/** The classification, explicitly, for every kind: the doc's table is this. */
export const DELIVERY_CLASSES: Readonly<Record<DeliveryKind, DeliveryClass>> = {
	"human.answered": "by_person",
	"human.new_request": "by_person",
	"human.manage_agent": "by_person",
	"human.unmanage_agent": "by_person",
	"timer.elapsed": "on_time",
	"devhub.init": "batched",
	"custom.*": "batched",
	"timer.review_plan": "batched",
	"gate.check": "state",
	"agent.untasked": "state",
	"item.unowned": "state",
	"task.needs_handling": "both",
};

/** A line's kind. */
export function deliveryKindOf(event: OrchestratorEvent): DeliveryKind {
	switch (event.type) {
		case "timer.elapsed":
		case "devhub.init":
		case "human.answered":
		case "human.new_request":
		case "human.manage_agent":
		case "human.unmanage_agent":
		case "task.needs_handling":
		case "gate.check":
		case "agent.untasked":
		case "item.unowned":
		case "timer.review_plan":
			return event.type;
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
 * What goes while off, and how: `at_once` — the person's acts, each as a
 * message of its own; `dropped` —
 * the timers, which are off with the mode; `held` — everything else, until
 * the mode turns on.
 */
export function goesWhileOff(
	event: OrchestratorEvent,
): "at_once" | "held" | "dropped" {
	const kind = deliveryClassOf(event);
	if (kind === "by_person") return "at_once";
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
	  }
	| {
			/** The nightly switch (`[orchestrator.auto_off]`): to off, at `at`. */
			readonly by: "clock";
			readonly from: OrchestratorMode;
			readonly to: "off";
			readonly at: number;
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
	 * The nightly switch's hour (`at`): off, as the person choosing it, when
	 * it is not off already. It never switches anything on.
	 */
	switchOff(at: number): ModeChange | undefined {
		const from = this.#mode;
		if (from === "off") return undefined;
		this.#mode = "off";
		this.#auto = undefined;
		this.#heldFull = false;
		return { by: "clock", from, to: "off", at };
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
	return `Orchestrator switched to saving: ${windowWords(over)} is at ${String(Math.round(over.usedPercent))}% (saving_threshold ${String(over.threshold)}%). Deliveries wait in a queue by the plan order, one every saving_interval; nothing is dropped. It goes back to full when the window resets.`;
}
