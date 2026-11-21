/**
 * Keep awake: the title bar's switch that keeps the Mac from idle sleep.
 *
 * Agents run for a long time without anyone touching the keyboard, and a Mac
 * that idles into sleep stops them mid-task. The switch is DevHub's own
 * `caffeinate -i`: while it is on, the system does not sleep for idleness.
 * The display still dims and sleeps as configured; only the machine stays up,
 * which is all a running Agent needs.
 *
 * The switch is model state (`AppModel.keepAwake`), so the title bar draws
 * what the model says and main follows the same projection. Like
 * `WindowAttention`, this is a state rather than a pair of events: told the
 * wanted answer every time the projection moves, it compares and acts only
 * on a change.
 */

import { electron } from "../electron.js";
import type { AppSnapshotWire } from "../../ipc/appShell.js";

/** As much of `powerSaveBlocker` as this needs, so a test can be the other half. */
export interface PowerBlocker {
	start(): number;
	stop(id: number): void;
	isStarted(id: number): boolean;
}

export class KeepAwake {
	private blockerId: number | undefined;

	constructor(private readonly blocker: PowerBlocker) {}

	/** The projection moved: the switch may have been flipped. */
	observe(snapshot: AppSnapshotWire): void {
		const wanted = snapshot.keepAwake === true;
		if (wanted === (this.blockerId !== undefined)) return;
		if (wanted) {
			const id = this.blocker.start();
			// A switch drawn on while the Mac would still sleep is the lie this
			// whole feature exists to avoid, so a blocker that did not take is a
			// failure, not a state.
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

/** Electron's blocker, against idle system sleep (not display sleep). */
export function platformPowerBlocker(): PowerBlocker {
	const blocker = electron.powerSaveBlocker;
	return {
		start: () => blocker.start("prevent-app-suspension"),
		stop: (id) => blocker.stop(id),
		isStarted: (id) => blocker.isStarted(id),
	};
}
