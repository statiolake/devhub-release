/**
 * A state (`calls.ts`, `state`) that stays `value`: who listens is told it
 * once it has begun, as a preload tells it, unless it has stopped by then.
 */
export function standing<T>(
	value: T,
): (listener: (value: T) => void) => () => void {
	return (listener) => {
		let listening = true;
		queueMicrotask(() => {
			if (listening) listener(value);
		});
		return () => {
			listening = false;
		};
	};
}
