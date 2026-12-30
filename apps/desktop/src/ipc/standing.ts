import { HeardState } from "./heardState.js";

/** A state (`calls.ts`, `state`) that stays `value`, heard as a page hears one. */
export function standing<T>(
	value: T,
): (listener: (value: T) => void) => () => void {
	const state = new HeardState<T>();
	state.told(value);
	return (listener) => state.listen(listener);
}
