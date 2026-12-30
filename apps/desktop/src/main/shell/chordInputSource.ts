/**
 * An ASCII-capable input source as soon as a chord arms, for the chord's next
 * key would otherwise go to the input method, and DevHub never see it
 * (`docs/window-and-pages.md`, which has why nothing is put back and why the
 * time the switch takes is accepted).
 *
 * The first failure is said once, and after it nothing more is asked of the
 * port: a helper that is missing will be missing for every chord.
 */

import type { Key } from "../../model/vimKeys.js";

export interface InputSourcePort {
	/**
	 * Select an ASCII-capable source, unless the current one is one already.
	 * Rejects when it could not be done at all.
	 */
	selectAscii(): Promise<void>;
}

export interface ArmingListener {
	/** A sequence is armed, and stays so until it is completed or cancelled: said with each of its keys, `keys` all so far, and the `digits` that typed next select the row of the Sidebar they number. */
	armed(keys: readonly Key[], digits: readonly number[]): void;
	disarmed(): void;
}

export class ChordInputSource {
	private failed = false;

	constructor(
		private readonly port: InputSourcePort,
		/** Called at most once. */
		private readonly report: (failure: unknown) => void,
	) {}

	armed(): void {
		if (this.failed) return;
		this.port.selectAscii().catch((failure: unknown) => {
			if (this.failed) return;
			this.failed = true;
			this.report(failure);
		});
	}
}
