/**
 * The same promise, with "it never answered" as one of its answers.
 *
 * The timer is cleared on either outcome and never keeps the process alive, so
 * an open that succeeds costs one timer and nothing else.
 */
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
		const timer = setTimeout(() => {
			const failure = late();
			abandoned.abort(failure);
			reject(failure);
		}, timeoutMs);
		(timer as unknown as { unref?: () => void }).unref?.();
		work(abandoned.signal).then(
			(value) => {
				clearTimeout(timer);
				resolve(value);
			},
			(error: unknown) => {
				clearTimeout(timer);
				reject(asError(error));
			},
		);
	});
}
