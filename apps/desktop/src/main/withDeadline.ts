import { SYSTEM_CLOCK } from "../model/clock.js";
import { asError } from "../model/failure.js";
export function withDeadline<T>(
	work: Promise<T>,
	timeoutMs: number,
	message: string,
): Promise<T> {
	return withinDeadline(
		() => work,
		timeoutMs,
		() => new Error(message),
	);
}

/**
 * `work`, failing with `late` when it is not settled within `timeoutMs`; its
 * signal is aborted then, so that what it has not started yet never is.
 */
export function withinDeadline<T>(
	work: (signal: AbortSignal) => Promise<T>,
	timeoutMs: number,
	late: () => Error,
): Promise<T> {
	const abandoned = new AbortController();
	return new Promise<T>((resolve, reject) => {
		const stop = SYSTEM_CLOCK.after(timeoutMs, () => {
			const failure = late();
			abandoned.abort(failure);
			reject(failure);
		});
		work(abandoned.signal).then(
			(value) => {
				stop();
				resolve(value);
			},
			(error: unknown) => {
				stop();
				reject(asError(error));
			},
		);
	});
}
