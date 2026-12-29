import type { OrchestratorLoop } from "./orchestratorLoop.js";
import {
	usageOver,
	type CliLimits,
	type UsageOver,
} from "../../model/usageClis.js";
import { offFor } from "../../model/taskMoment.js";
import type { Task } from "../../model/tasks.js";
import { NetworkWatch } from "./networkWatch.js";
import { clockAt } from "./eventWords.js";
import type { OrchestratorMode } from "../../model/orchestratorModes.js";
import { autoOffDue, nextAutoOffAt } from "../../model/autoOff.js";
import { OrchestratorModeControl, type ModeChange } from "./mode.js";
import type { EventFate, EventLogEntry } from "./eventDispatcher.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import type { OrchestratorBoardWire } from "../../ipc/orchestratorBoard.js";

/** One event in the log, as `orchestrator events` shows it. */
export interface EventLogView
	extends Pick<EventLogEntry, "seq" | "at" | "reason"> {
	readonly type: string;
	/** `noted`: a line of DevHub's own, no event. */
	readonly fate: EventFate | "noted";
	readonly line: string;
	readonly event: Record<string, unknown>;
}

/** How many of DevHub's own lines are kept. */
const NOTES_MAX = 20;

export interface ModeSwitchPorts
	extends Pick<OrchestratorLoop, "now" | "publish" | "observe"> {
	/** What the service was handed. */
	readonly host: Pick<OrchestratorServicePorts, "log" | "settings">;
	readonly mode: OrchestratorModeControl;
	readonly network: NetworkWatch;
	/** What each change of the mode sets off. */
	readonly apply: (changes: readonly ModeChange[]) => void;
}

/**
 * The mode (`mode.ts`) as the person, the usage readout and the nightly switch
 * move it: what a change does is the service's (`apply`).
 */
export class ModeSwitch {
	constructor(private readonly ports: ModeSwitchPorts) {}

	/** The usage readout as last seen, for the automatic switch. */
	#usage: readonly CliLimits[] = [];

	/** The hour whose switch was made (or was current at launch): once each. */
	#autoOffSlot: number | undefined;

	/** When the nightly switch last turned it off, until the person chooses. */
	#autoOffAt: number | undefined;

	/** The nightly switches, for `orchestrator events` (never delivered). */
	readonly notes: EventLogView[] = [];

	/** A line of DevHub's own for `orchestrator events` (a Workspace auto-closed). */
	noteLine(type: string, line: string, event: Record<string, unknown>): void {
		this.note({ type, line, event });
		this.ports.host.log(line);
		this.ports.publish();
	}

	/** A line of DevHub's own in `orchestrator events`, beside the events. */
	note(note: Pick<EventLogView, "type" | "line" | "event">): void {
		this.notes.push({
			seq: 0,
			at: this.ports.now(),
			type: note.type,
			fate: "noted",
			line: note.line,
			event: note.event,
		});
		if (this.notes.length > NOTES_MAX) this.notes.shift();
	}

	get mode(): OrchestratorMode {
		return this.ports.mode.mode;
	}

	/** Why saving is in force, when the usage readout switched it on. */
	get autoSaving(): UsageOver | undefined {
		return this.ports.mode.auto;
	}

	/**
	 * The person chose `mode` (the board, the command line, `orchestrator mode`).
	 * Nothing was held while off: the pass the change runs says what stands.
	 */
	setMode(mode: OrchestratorMode): void {
		this.#autoOffAt = undefined;
		const changes = this.ports.mode.choose(mode, this.#over());
		this.ports.apply(changes);
		// The note goes with the person's choice, whatever it changed.
		if (changes.length === 0) this.ports.publish();
	}

	/**
	 * The machine woke: a nightly switch whose hour passed in its sleep is
	 * made now, if the window still holds; what the sleep cut off is tried
	 * again.
	 */
	wake(): void {
		this.look();
		this.ports.network.woke();
	}

	/**
	 * The clock moved: the nightly switch, and saving over with the window
	 * that made it. Level: read at each of the service's times (`moments` is
	 * one of them), a time missed in a sleep at the next.
	 */
	look(): void {
		this.#checkAutoOff();
		this.#observeMode();
	}

	/** When the clock alone may move the mode (`DuePart`). */
	moments(now: number): readonly (number | undefined)[] {
		return [
			nextAutoOffAt(this.ports.host.settings().auto_off, now),
			// The readers will say so too; this is for when they are slow.
			this.ports.mode.auto?.resetsAt,
		];
	}

	/** When the nightly switch turned it off (still off), and the next. */
	get autoOff(): NonNullable<OrchestratorBoardWire["autoOff"]> {
		const next =
			this.ports.mode.mode === "off"
				? undefined
				: nextAutoOffAt(this.ports.host.settings().auto_off, this.ports.now());
		return {
			...(this.#autoOffAt === undefined || this.ports.mode.mode !== "off"
				? {}
				: { at: this.#autoOffAt }),
			...(next === undefined ? {} : { nextAt: next }),
		};
	}

	/**
	 * The nightly switch (`[orchestrator.auto_off]`): at an hour on the hour
	 * in the window, a mode that is not off goes off, by the same path as
	 * the person choosing off. Each hour once: turned on again after it, it
	 * stays on until the next hour. Never on.
	 */
	#checkAutoOff(): void {
		const now = this.ports.now();
		const slot = autoOffDue(this.ports.host.settings().auto_off, now);
		if (slot !== undefined && slot !== this.#autoOffSlot) {
			this.#autoOffSlot = slot;
			const change = this.ports.mode.switchOff(slot);
			if (change !== undefined) {
				this.#autoOffAt = slot;
				const from = change.from;
				this.ports.apply([change]);
				const window = this.ports.host.settings().auto_off;
				this.note({
					type: "mode.auto_off",
					line: `[mode.auto_off] ${clockAt(slot, now)} に夜間の自動 Off (auto_off ${window.from}–${window.until}): ${from} → off。次に入れるのは人`,
					event: { type: "mode.auto_off", from, at: slot },
				});
			}
		}
	}

	/** The usage readout moved: the automatic switch follows it. */
	observeUsage(limits: readonly CliLimits[]): void {
		this.#usage = limits;
		this.#observeMode();
	}

	#over(): UsageOver | undefined {
		return usageOver(
			this.#usage,
			this.ports.host.settings().saving_threshold,
			this.ports.now(),
		);
	}

	#observeMode(): void {
		const change = this.ports.mode.observe(this.#over());
		this.ports.apply(change === undefined ? [] : [change]);
	}

	/**
	 * Whether the mode holds what DevHub does for task `task`: off, and it
	 * not pinned. The one gate on acting: off pauses what DevHub does for a
	 * task, never what it reads of it (GitHub is read in every mode), so
	 * what a reading would have it do stands as a condition, done on the
	 * turn-on.
	 */
	holds(task: Task): boolean {
		return offFor(task, this.ports.mode.mode === "off");
	}

	/** The settings moved: what is read and delivered follows them now. */
	settingsChanged(): void {
		// `saving_threshold` may have moved.
		this.#observeMode();
		// And the nightly window: its next hour, not the one it is in now.
		this.#passThisHour();
		this.ports.observe();
	}

	/**
	 * The hour it launches in counts as switched: a launch is off anyway, and
	 * turning it on at 21:30 is the person's until 22:00.
	 */
	start(): void {
		this.#passThisHour();
	}

	/** The auto-off hour it is in now, if any, counts as switched. */
	#passThisHour(): void {
		this.#autoOffSlot = autoOffDue(
			this.ports.host.settings().auto_off,
			this.ports.now(),
		);
	}

	/** The usage readout as last seen. */
	get usage(): readonly CliLimits[] {
		return this.#usage;
	}
}
