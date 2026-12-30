import type { DebuggerMux } from "./debuggerMux.js";

type Debugged = ConstructorParameters<typeof DebuggerMux>[0];

/**
 * A page whose debugger answers with `answer`. `says`: what Chromium tells of
 * it; `letGo`: Chromium ends the attachment by itself. `attached`: whether one
 * is there from the start.
 */
export function debuggedPage(
	answer: (
		method: string,
		params: Record<string, unknown>,
		session: string,
	) => unknown,
	attached = true,
): {
	readonly page: Debugged;
	says(method: string, params?: object, session?: string): void;
	letGo(): void;
} {
	let hear: (...told: unknown[]) => void = () => undefined;
	return {
		page: {
			debugger: {
				attach: () => {
					attached = true;
				},
				detach: () => {
					attached = false;
				},
				isAttached: () => attached,
				sendCommand: async (method: string, params?: object, session = "") =>
					answer(method, (params ?? {}) as Record<string, unknown>, session),
				on: (event: string, listener: unknown) => {
					if (event === "message") hear = listener as typeof hear;
				},
			},
			isDestroyed: () => false,
		},
		says: (method, params = {}, session = "") => {
			hear(undefined, method, params, session);
		},
		letGo: () => {
			attached = false;
		},
	};
}
