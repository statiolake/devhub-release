/**
 * How long a caller waits for a deferred operation before it is told the
 * operation did not finish (`AppController.awaitOutcome`).
 *
 * The bound is for an operation nothing will ever complete. An operation
 * that is waiting on the person — an Agent's launch held by the trust
 * question its folder asks (`agent/folderTrust.ts`) — is not that: it ends
 * when they answer, however long they take. Timing it out told the caller
 * (`devhub --tell agent new`) that the start failed while the launch went
 * on, and the Agent appeared once the person answered; the caller's retry
 * then made a second one. So the clock does not run while the operation
 * waits on the person: each time it runs out it asks again, and a whole
 * new period starts once the answer is in.
 */

export interface Deadline {
	/** The operation ended: no expiry follows. */
	cancel(): void;
}

export function operationDeadline(
	ms: number,
	/** Whether the operation is waiting on the person now. */
	waitingOnPerson: () => boolean,
	expire: () => void,
): Deadline {
	let timer: ReturnType<typeof setTimeout>;
	const arm = () => {
		timer = setTimeout(() => {
			if (waitingOnPerson()) arm();
			else expire();
		}, ms);
		// A caller's wait must never be the reason the process stays alive.
		(timer as unknown as { unref?: () => void }).unref?.();
	};
	arm();
	return { cancel: () => clearTimeout(timer) };
}
