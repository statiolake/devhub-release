/**
 * Keep awake: the title bar's switch that keeps the Mac from idle sleep.
 *
 * Agents run for a long time without anyone touching the keyboard, and a Mac
 * that idles into sleep stops them mid-task. The switch is DevHub's own
 * `caffeinate -i`: the display still dims and sleeps as configured; only the
 * machine stays up.
 */

import { electron } from "../electron.js";

export interface PowerBlocker {
	start(): number;
	stop(id: number): void;
	isStarted(id: number): boolean;
}

export class KeepAwake {
	private blockerId: number | undefined;

	constructor(private readonly blocker: PowerBlocker) {}

	/**
	 * Told every time the model moves (`AppModel.keepAwake`); it acts only on a
	 * change.
	 */
	observe(wanted: boolean): void {
		if (wanted === (this.blockerId !== undefined)) return;
		if (wanted) {
			const id = this.blocker.start();
			// A switch drawn on while the Mac would still sleep is a lie, so a blocker
			// that did not take is a failure.
			if (!this.blocker.isStarted(id)) {
				throw new Error("Keep awake: the power save blocker did not start");
			}
			this.blockerId = id;
		} else {
			const id = this.blockerId;
			if (id === undefined) throw new Error("Keep awake: no blocker to stop");
			this.blocker.stop(id);
			this.blockerId = undefined;
		}
	}
}

export function platformPowerBlocker(): PowerBlocker {
	const blocker = electron.powerSaveBlocker;
	return {
		start: () => blocker.start("prevent-app-suspension"),
		stop: (id) => blocker.stop(id),
		isStarted: (id) => blocker.isStarted(id),
	};
}
