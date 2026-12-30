/**
 * How long a caller waits for a deferred operation before it is told the
 * operation did not finish.
 *
 * The bound is for an operation nothing will ever complete. The clock does not
 * run while the operation waits on the person (an Agent's launch held by the
 * trust question its folder asks): timed out, `devhub --tell agent new` would
 * be told that the start failed while the launch went on, and its retry would
 * make a second Agent. Each time it runs out it asks again, so a whole new
 * period starts once the answer is in.
 */

import { SYSTEM_CLOCK } from "../../model/clock.js";

export interface RunningDeadline {
	cancel(): void;
}

export function operationDeadline(
	ms: number,
	waitingOnPerson: () => boolean,
	expire: () => void,
): RunningDeadline {
	let disarm: () => void;
	const arm = () => {
		disarm = SYSTEM_CLOCK.after(ms, () => {
			if (waitingOnPerson()) arm();
			else expire();
		});
	};
	arm();
	return { cancel: () => disarm() };
}
