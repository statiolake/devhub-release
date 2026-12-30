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

export interface EventLogView
	extends Pick<EventLogEntry, "seq" | "at" | "reason"> {
	readonly type: string;
	/** `noted`: a line of DevHub's own, no event. */
	readonly fate: EventFate | "noted";
	readonly line: string;
	readonly event: Record<string, unknown>;
}

const NOTES_MAX = 20;

export interface ModeSwitchPorts
	extends Pick<OrchestratorLoop, "now" | "publish" | "observe"> {
	readonly host: Pick<OrchestratorServicePorts, "log" | "settings">;
	readonly mode: OrchestratorModeControl;
	readonly network: NetworkWatch;
	/** What each change of the mode sets off. */
	readonly apply: (changes: readonly ModeChange[]) => void;
}

/**
 * The mode (`mode.ts`) as the person, the usage readout and the nightly switch
 * move it.
 */
export class ModeSwitch {
	constructor(private readonly ports: ModeSwitchPorts) {}

	#usage: readonly CliLimits[] = [];

	/** The hour whose switch was made (or was current at launch): once each. */
	#autoOffSlot: number | undefined;

	/** Until the person chooses. */
	#autoOffAt: number | undefined;

	/** Never delivered. */
	readonly notes: EventLogView[] = [];

	noteLine(type: string, line: string, event: Record<string, unknown>): void {
		this.note({ type, line, event });
		this.ports.host.log(line);
		this.ports.publish();
	}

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

	get autoSaving(): UsageOver | undefined {
		return this.ports.mode.auto;
	}

	/** Nothing was held while off: the pass the change runs says what stands. */
	setMode(mode: OrchestratorMode): void {
		this.#autoOffAt = undefined;
		const changes = this.ports.mode.choose(mode, this.#over());
		this.ports.apply(changes);
		// The note goes with the person's choice, whatever it changed.
		if (changes.length === 0) this.ports.publish();
	}

	/** What the sleep cut off is tried again too. */
	wake(): void {
		this.look();
		this.ports.network.woke();
	}

	/**
	 * Level: read at each of the service's times (`moments` is one of them), a
	 * time missed in a sleep at the next.
	 */
	look(): void {
		this.#checkAutoOff();
		this.#observeMode();
	}

	moments(now: number): readonly (number | undefined)[] {
		return [
			nextAutoOffAt(this.ports.host.settings().auto_off, now),
			// The readers will say so too; this is for when they are slow.
			this.ports.mode.auto?.resetsAt,
		];
	}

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

	/** docs/orchestrator.md, "Off by itself at night". */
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
	 * The one gate on acting: off pauses what DevHub does for a task, never what
	 * it reads of it (GitHub is read in every mode), so what a reading would have
	 * it do stands as a condition, done on the turn-on.
	 */
	holds(task: Task): boolean {
		return offFor(task, this.ports.mode.mode === "off");
	}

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

	#passThisHour(): void {
		this.#autoOffSlot = autoOffDue(
			this.ports.host.settings().auto_off,
			this.ports.now(),
		);
	}

	get usage(): readonly CliLimits[] {
		return this.#usage;
	}
}
